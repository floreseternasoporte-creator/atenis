import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, DeleteCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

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
      const keys = Object.keys(data || {});
      const deltaKey = keys.length === 1 && ['viewsDelta', 'searchDelta', 'watchDelta'].includes(keys[0]) ? keys[0] : null;
      const deltaVal = deltaKey ? Number(data[deltaKey]) : 0;
      if (deltaKey && (deltaKey === 'watchDelta' ? (deltaVal >= 1 && deltaVal <= 60) : deltaVal === 1)) {
        // Incremento atómico: dos usuarios a la vez no se pisan, y una
        // edición del admin en paralelo no revierte el contador.
        const field = deltaKey === 'viewsDelta' ? 'views' : deltaKey === 'watchDelta' ? 'watchSeconds' : 'searchCount';
        try {
          await db.send(new UpdateCommand({
            TableName: CATALOG,
            Key: { id },
            UpdateExpression: 'SET #d.#f = if_not_exists(#d.#f, :zero) + :delta, #d.lastSignalAt = :now',
            ConditionExpression: 'attribute_exists(id)',
            ExpressionAttributeNames: { '#d': 'data', '#f': field },
            ExpressionAttributeValues: { ':zero': 0, ':delta': deltaVal, ':now': Date.now() }
          }));
        } catch (err) {
          if (err && err.name === 'ConditionalCheckFailedException') return reply(404, { error: 'Título no encontrado' });
          throw err;
        }
        return reply(200, { ok: true });
      }
      if (!isAdmin(event)) {
        // Un usuario con sesión solo puede sumar contadores (arriba) o
        // actualizar la calificación agregada; el resto es del admin.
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
      // Admin: guardar la ficha nunca borra contadores ni notas, y un
      // delta que venga dentro de la ficha se suma, no se guarda crudo.
      const existing = await db.send(new GetCommand({ TableName: CATALOG, Key: { id } }));
      const prev = (existing.Item && existing.Item.data) || {};
      const merged = { ...data, id };
      for (const f of ['views', 'searchCount', 'watchSeconds', 'lastSignalAt', 'ratings']) {
        if (merged[f] === undefined && prev[f] !== undefined) merged[f] = prev[f];
      }
      for (const [dk, f] of [['viewsDelta', 'views'], ['searchDelta', 'searchCount'], ['watchDelta', 'watchSeconds']]) {
        const dv = Number(merged[dk]) || 0;
        if (dv > 0) {
          merged[f] = (Number(prev[f]) || 0) + Math.min(dv, dk === 'watchDelta' ? 60 : 1);
          merged.lastSignalAt = Date.now();
        }
        delete merged[dk];
      }
      await db.send(new PutCommand({ TableName: CATALOG, Item: { id, data: merged } }));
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
    if (parts[0] === 'liveChat') {
      const uid = claims(event).sub;
      if (!uid) return reply(401, { error: 'Sesión requerida' });
      const name = String(claims(event).name || claims(event).email || 'Usuario').split('@')[0].slice(0, 40);
      if (method === 'POST' && parts[1] === 'presence') {
        await db.send(new PutCommand({ TableName: USERS, Item: { uid: 'livePresence', kind: uid, data: { ts: Date.now(), name } } }));
        return reply(200, { ok: true });
      }
      if (method === 'GET') {
        const out = await db.send(new GetCommand({ TableName: USERS, Key: { uid: 'liveChat', kind: 'messages' } }));
        const messages = (out.Item && Array.isArray(out.Item.data)) ? out.Item.data.slice(-50) : [];
        let viewers = 0;
        try {
          const pres = await db.send(new ScanCommand({
            TableName: USERS,
            FilterExpression: 'uid = :u',
            ExpressionAttributeValues: { ':u': 'livePresence' }
          }));
          viewers = (pres.Items || []).filter((i) => i.data && Date.now() - i.data.ts < 40000).length;
        } catch (e) {}
        return reply(200, { messages, viewers });
      }
      if (method === 'POST') {
        const body = JSON.parse(event.body || '{}');
        const text = String(body.text || '').trim().slice(0, 200);
        if (!text) return reply(400, { error: 'Comentario vacío' });
        const out = await db.send(new GetCommand({ TableName: USERS, Key: { uid: 'liveChat', kind: 'messages' } }));
        const messages = (out.Item && Array.isArray(out.Item.data)) ? out.Item.data : [];
        const lastMine = [...messages].reverse().find((m) => m.uid === uid);
        if (lastMine && Date.now() - lastMine.ts < 1500) return reply(429, { error: 'Espera un momento' });
        const msg = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), uid, name, text, ts: Date.now() };
        messages.push(msg);
        await db.send(new PutCommand({ TableName: USERS, Item: { uid: 'liveChat', kind: 'messages', data: messages.slice(-100) } }));
        return reply(200, msg);
      }
    }
    return reply(404, { error: 'Ruta no encontrada' });
  } catch (err) {
    return reply(500, { error: String(err && err.message || err) });
  }
}
