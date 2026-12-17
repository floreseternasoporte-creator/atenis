import crypto from 'node:crypto';
import { S3Client, PutObjectCommand, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const BUCKET = process.env.BUCKET_NAME || '';
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'clack-koder';
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || process.env.ADMIN_EMAIL || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://floreseternasoporte-creator.github.io')
  .split(',').map((s) => s.trim()).filter(Boolean);
const MAX_SINGLE_PUT_BYTES = 5 * 1024 * 1024 * 1024;
const MAX_VIDEO_BYTES = 20 * 1024 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_BYTES = 2 * 1024 * 1024 * 1024;
const MIN_PART_BYTES = 16 * 1024 * 1024;
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const COGNITO_POOL_ID = process.env.COGNITO_POOL_ID || 'us-east-1_NbV5HFTli';
const COGNITO_CLIENT_ID = process.env.COGNITO_CLIENT_ID || '1qk1hulnrtc85ugiu0c6k3cvj4';
const COGNITO_ISS = `https://cognito-idp.us-east-1.amazonaws.com/${COGNITO_POOL_ID}`;

const s3 = new S3Client({});
let jwksCache = { keys: null, expiresAt: 0 };

const VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v']);
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const AUDIO_TYPES = new Set(['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/wav', 'audio/ogg', 'audio/opus', 'audio/flac']);

function corsHeaders(event) {
  const origin = event.headers?.origin || event.headers?.Origin || '';
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization,content-type',
    'Access-Control-Allow-Methods': 'POST,OPTIONS',
    'Content-Type': 'application/json'
  };
}

function reply(event, statusCode, body) {
  return { statusCode, headers: corsHeaders(event), body: JSON.stringify(body) };
}

function b64urlToBuffer(value) {
  return Buffer.from(String(value).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function parseJwtPart(part) {
  return JSON.parse(b64urlToBuffer(part).toString('utf8'));
}

const jwksByUrl = {};
async function getJwks(url) {
  const c = jwksByUrl[url];
  if (c && c.keys && Date.now() < c.expiresAt) return c.keys;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error('No se pudieron cargar las claves de sesión');
  const data = await resp.json();
  jwksByUrl[url] = { keys: data.keys || [], expiresAt: Date.now() + 60 * 60 * 1000 };
  return jwksByUrl[url].keys;
}

async function verifyFirebaseAdminToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('Token inválido');
  const header = parseJwtPart(parts[0]);
  const payload = parseJwtPart(parts[1]);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Token inválido');

  const isCognito = payload.iss === COGNITO_ISS;
  const keys = await getJwks(isCognito ? `${COGNITO_ISS}/.well-known/jwks.json` : JWKS_URL);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('Token inválido');
  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = b64urlToBuffer(parts[2]);
  if (!crypto.verify('RSA-SHA256', signed, publicKey, signature)) throw new Error('Token inválido');

  const now = Math.floor(Date.now() / 1000);
  if (isCognito) {
    if (payload.aud !== COGNITO_CLIENT_ID || payload.token_use !== 'id') throw new Error('Token inválido');
  } else {
    if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) throw new Error('Token inválido');
    if (payload.aud !== FIREBASE_PROJECT_ID) throw new Error('Token inválido');
  }
  if (!payload.sub || payload.exp <= now || payload.iat > now + 300) throw new Error('Sesión expirada');
  if (!payload.email || !ADMIN_EMAILS.includes(payload.email.toLowerCase())) throw new Error('Solo el administrador puede subir medios');
  // Ronda 43: la puerta es token firmado + correo admin; no se exige email_verified.
  return payload;
}

function safeFileName(name) {
  const clean = String(name || 'media').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90);
  return clean || 'media';
}

function makeKey(kind, fileName) {
  const now = new Date();
  const prefix = kind === 'video' ? 'videos' : kind === 'audio' ? 'audio' : 'images';
  return `${prefix}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}-${safeFileName(fileName)}`;
}
function validVideoKey(key) {
  return typeof key === 'string' && key.startsWith('videos/') && !key.includes('..') && key.length < 512;
}

export async function handler(event) {
  if (event.requestContext?.http?.method === 'OPTIONS' || event.httpMethod === 'OPTIONS') {
    return reply(event, 204, {});
  }
  try {
    if (!BUCKET || !PUBLIC_BASE_URL || !ADMIN_EMAILS.length) {
      return reply(event, 500, { error: 'AWS no está configurado todavía' });
    }
    const authHeader = event.headers?.authorization || event.headers?.Authorization || '';
    const token = authHeader.replace(/^Bearer\s+/i, '');
    await verifyFirebaseAdminToken(token);

    const body = JSON.parse(event.body || '{}');
    const action = String(body.action || 'single');
    const kind = body.kind === 'image' ? 'image' : body.kind === 'audio' ? 'audio' : 'video';
    const contentType = String(body.contentType || '').toLowerCase();
    const size = Number(body.size || 0);

    if (action === 'createMultipart') {
      if (kind !== 'video' || !VIDEO_TYPES.has(contentType)) return reply(event, 400, { error: 'Tipo de archivo no permitido' });
      if (!size || size > MAX_VIDEO_BYTES) return reply(event, 413, { error: 'El video supera 20 GB' });
      const key = makeKey(kind, body.fileName);
      const created = await s3.send(new CreateMultipartUploadCommand({ Bucket: BUCKET, Key: key, ContentType: contentType }));
      const partSize = Math.max(MIN_PART_BYTES, Math.ceil(size / 9000 / (1024 * 1024)) * 1024 * 1024);
      return reply(event, 200, { uploadId: created.UploadId, key, partSize, publicUrl: `${PUBLIC_BASE_URL}/${key}` });
    }
    if (action === 'signPart') {
      const key = String(body.key || '');
      const uploadId = String(body.uploadId || '');
      const partNumber = Math.floor(Number(body.partNumber || 0));
      if (!validVideoKey(key) || !uploadId || partNumber < 1 || partNumber > 10000) return reply(event, 400, { error: 'Parte no válida' });
      const uploadUrl = await getSignedUrl(s3, new UploadPartCommand({ Bucket: BUCKET, Key: key, UploadId: uploadId, PartNumber: partNumber }), { expiresIn: 900 });
      return reply(event, 200, { uploadUrl });
    }
    if (action === 'completeMultipart') {
      const key = String(body.key || '');
      const uploadId = String(body.uploadId || '');
      const parts = Array.isArray(body.parts) ? body.parts : [];
      if (!validVideoKey(key) || !uploadId || !parts.length || parts.length > 10000) return reply(event, 400, { error: 'Partes no válidas' });
      const mapped = parts.map((p) => ({ PartNumber: Math.floor(Number(p.partNumber)), ETag: String(p.etag || '') }))
        .filter((p) => p.PartNumber >= 1 && p.PartNumber <= 10000 && p.ETag)
        .sort((a, b) => a.PartNumber - b.PartNumber);
      if (mapped.length !== parts.length) return reply(event, 400, { error: 'Partes no válidas' });
      await s3.send(new CompleteMultipartUploadCommand({ Bucket: BUCKET, Key: key, UploadId: uploadId, MultipartUpload: { Parts: mapped } }));
      return reply(event, 200, { publicUrl: `${PUBLIC_BASE_URL}/${key}`, key });
    }
    if (action === 'abortMultipart') {
      const key = String(body.key || '');
      const uploadId = String(body.uploadId || '');
      if (validVideoKey(key) && uploadId) {
        await s3.send(new AbortMultipartUploadCommand({ Bucket: BUCKET, Key: key, UploadId: uploadId }));
      }
      return reply(event, 200, { ok: true });
    }

    const allowed = kind === 'video' ? VIDEO_TYPES : kind === 'audio' ? AUDIO_TYPES : IMAGE_TYPES;
    if (!allowed.has(contentType)) return reply(event, 400, { error: 'Tipo de archivo no permitido' });
    if (kind === 'image' && size > MAX_IMAGE_BYTES) return reply(event, 413, { error: 'La imagen supera 25 MB' });
    if (kind === 'audio' && size > MAX_AUDIO_BYTES) return reply(event, 413, { error: 'El audio supera 2 GB' });
    if (size > MAX_SINGLE_PUT_BYTES) return reply(event, 413, { error: 'El archivo supera 5 GB; usa la subida por partes' });

    const key = makeKey(kind, body.fileName);
    const command = new PutObjectCommand({ Bucket: BUCKET, Key: key, ContentType: contentType });
    const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 900 });

    return reply(event, 200, {
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      publicUrl: `${PUBLIC_BASE_URL}/${key}`,
      key
    });
  } catch (err) {
    return reply(event, 401, { error: err.message || 'No autorizado' });
  }
}
