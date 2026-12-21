'use strict';
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');

const adapter = readFileSync(join(__dirname, '..', 'aws-adapter.js'), 'utf8');

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

function context(catalog) {
  const requests = [];
  const store = new Map();
  const session = {
    idToken: b64url({ alg: 'none' }) + '.' + b64url({
      sub: 'user-1', email: 'user@example.com', exp: Math.floor(Date.now() / 1000) + 3600,
    }) + '.sig',
    accessToken: 'access', refreshToken: 'refresh',
  };
  store.set('atenis_cognito_session', JSON.stringify(session));
  const ctx = vm.createContext({
    console, setTimeout, Map, Promise, JSON, Object, Array, String, Number, Date, Math,
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
    },
    fetch: (url, opts = {}) => {
      const method = opts.method || 'GET';
      requests.push({ url, method, body: opts.body ? JSON.parse(opts.body) : null });
      const data = method === 'GET' && url.endsWith('/catalog') ? catalog : { ok: true };
      return Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
    },
  });
  ctx.window = ctx;
  vm.runInContext(adapter, ctx);
  return { ctx, requests };
}

const catalog = {
  t1: { id: 't1', title: 'Título', genre: 'Drama', views: 9, watchSeconds: 600, searchCount: 3, ratings: { sum: 20, count: 5 } },
};

test('el incremento de vistas viaja solo, sin mezclar la ficha', async () => {
  const { ctx, requests } = context(catalog);
  await ctx.window.firebase.database().ref('catalog/t1').update({ viewsDelta: 1 });
  const put = requests.find(r => r.method === 'PUT');
  assert.deepEqual(put.body, { viewsDelta: 1 });
});

test('el tiempo visto viaja solo', async () => {
  const { ctx, requests } = context(catalog);
  await ctx.window.firebase.database().ref('catalog/t1').update({ watchDelta: 30 });
  const put = requests.find(r => r.method === 'PUT');
  assert.deepEqual(put.body, { watchDelta: 30 });
});

test('guardar la ficha en el editor conserva los contadores', async () => {
  const { ctx, requests } = context(catalog);
  await ctx.window.firebase.database().ref('catalog/t1')
    .set({ id: 't1', title: 'Título editado', genre: 'Drama', episodes: [] });
  const put = requests.find(r => r.method === 'PUT');
  assert.equal(put.body.views, 9);
  assert.equal(put.body.watchSeconds, 600);
  assert.equal(put.body.searchCount, 3);
  assert.deepEqual(put.body.ratings, { sum: 20, count: 5 });
  assert.equal(put.body.viewsDelta, undefined);
});

test('una actualización parcial no revierte los contadores', async () => {
  const { ctx, requests } = context(catalog);
  await ctx.window.firebase.database().ref('catalog/t1').update({ genre: 'Terror' });
  const put = requests.find(r => r.method === 'PUT');
  assert.equal(put.body.genre, 'Terror');
  assert.equal(put.body.views, 9);
  assert.equal(put.body.watchSeconds, 600);
});
