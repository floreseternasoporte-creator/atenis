import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, DeleteCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const CATALOG = process.env.CATALOG_TABLE;
const USERS = process.env.USERS_TABLE;
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const KINDS = new Set(['myList', 'profiles', 'settings', 'subscription', 'history', 'notify']);

function reply(statusCode, body) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}
function claims(event) {
  return event.requestContext?.authorizer?.jwt?.claims || {};
}
function isAdmin(event) {
  const email = String(claims(event).email || '').toLowerCase();
  return !!email && ADMIN_EMAILS.includes(email);
}

export async function handler(event) {
  const method = event.requestContext?.http?.method || 'GET';
  const path = event.requestContext?.http?.path || event.rawPath || '';
  const parts = path.split('/').filter(Boolean);
  try {
    if (method === 'GET' && parts[0] === 'catalog' && parts.length === 1) {
      const out = await db.send(new ScanCommand({ TableName: CATALOG }));
      const map = {};
      for (const item of out.Items || []) map[item.id] = item.data;
      return reply(200, map);
    }
    if (parts[0] === 'catalog' && parts[1] && (method === 'PUT' || method === 'DELETE')) {
      const id = decodeURIComponent(parts[1]);
      if (method === 'DELETE') {
        if (!isAdmin(event)) return reply(403, { error: 'Solo el administrador puede cambiar el catálogo' });
        await db.send(new DeleteCommand({ TableName: CATALOG, Key: { id } }));
        return reply(200, { ok: true });
      }
      const data = JSON.parse(event.body || '{}');
      if (!isAdmin(event)) {
        // Un usuario con sesión solo puede actualizar la calificación
        // agregada (campo ratings); el resto del catálogo es del admin.
        const keys = Object.keys(data || {});
        const r = data && data.ratings;
        const sum = Number(r && r.sum);
        const count = Number(r && r.count);
        const valid = keys.length === 1 && keys[0] === 'ratings' && Number.isFinite(sum) && Number.isFinite(count) && sum >= 0 && count >= 0 && count <= 1000000;
        if (!valid) return reply(403, { error: 'Solo el administrador puede cambiar el catálogo' });
        const existing = await db.send(new GetCommand({ TableName: CATALOG, Key: { id } }));
        if (!existing.Item) return reply(404, { error: 'Título no encontrado' });
        const merged = { ...(existing.Item.data || {}), ratings: { sum, count: Math.floor(count), updatedAt: Date.now() }, id };
        await db.send(new PutCommand({ TableName: CATALOG, Item: { id, data: merged } }));
        return reply(200, { ok: true });
      }
      data.id = id;
      await db.send(new PutCommand({ TableName: CATALOG, Item: { id, data } }));
      return reply(200, { ok: true });
    }
    if (parts[0] === 'me' && parts[1] && KINDS.has(parts[1])) {
      const uid = claims(event).sub;
      if (!uid) return reply(401, { error: 'Sesión requerida' });
      const kind = parts[1];
      if (method === 'GET') {
        const out = await db.send(new GetCommand({ TableName: USERS, Key: { uid, kind } }));
        return reply(200, out.Item ? out.Item.data : null);
      }
      if (method === 'PUT') {
        const data = JSON.parse(event.body || 'null');
        await db.send(new PutCommand({ TableName: USERS, Item: { uid, kind, data } }));
        return reply(200, { ok: true });
      }
    }
    return reply(404, { error: 'Ruta no encontrada' });
  } catch (err) {
    return reply(500, { error: String(err && err.message || err) });
  }
}
