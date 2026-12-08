'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'app.html'),'utf8');
const adapter = fs.readFileSync(require('node:path').join(__dirname, '..', 'aws-adapter.js'),'utf8');

const old = '2026-01-01T00:00:00.000Z';
const a = {id:'a', addedAt:old};
const b = {id:'b', addedAt:old};
const delay = () => new Promise(resolve => setImmediate(resolve));
const paths = { main:'users/alice/myList', kids:'users/alice/profiles/kids/myList' };
const ids = list => Array.from(list, it => it.id);

function localList(remote = new Map(), local = new Map()) {
  const ctx = {
    Map, Date, JSON, firebaseReady:true, uid:'alice', profile:'main',
    seriesDatabase:{}, localStorage:{
      getItem:k => local.get(k) ?? null,
      setItem:(k,v) => local.set(k,v)
    },
    database:{ref(path) {
      return {
        once:async () => ({ val:() => remote.get(path) ?? null }),
        set:async value => { remote.set(path,value); }
      };
    }},
    _atenisCurrentUid:() => ctx.uid,
    _myListKey:() => [ctx.uid,ctx.profile].join(':'),
    _myListFirebasePath: uid => ctx.profile === 'main' ? 'users/'+uid+'/myList' : 'users/'+uid+'/profiles/'+ctx.profile+'/myList',
    window:{dispatchEvent(){},addEventListener(){}}, document:{addEventListener(){}}, CustomEvent:class {},
    refreshMyListViews(){}, updateMiniSaveButton(){}, updateDetailListButton(){}, _refreshMiniEndListBtn(){}
  };
  vm.createContext(ctx);
  vm.runInContext(html.split('    const _myListSyncByKey = ')[1].split('    function getMyListItems()')[0].replace(/^/, 'const _myListSyncByKey = '),ctx);
  return ctx;
}

test('la eliminación en otro dispositivo reemplaza lo que quedó en caché', async () => {
  const remote = new Map([[paths.main, [a,b]]]);
  const phone = localList(remote);
  const laptop = localList(remote);
  await phone.restoreMyListFromFirebase(true);
  await laptop.restoreMyListFromFirebase(true);
  phone.writeMyListStorage([b]);
  await delay();
  await laptop.restoreMyListFromFirebase(true);
  assert.deepEqual(ids(laptop.readMyListStorage()), ['b']);
  assert.equal(remote.get(paths.main).entries.find(e=>e.id==='a').removed,true);
});

test('el diario conserva una baja sin red y no borra títulos que llegaron de otro dispositivo', async () => {
  const remote = new Map([[paths.main,[a]]]);
  const local = new Map();
  const first = localList(remote, local);
  await first.restoreMyListFromFirebase(true);
  first.database.ref = () => ({ once: async () => { throw new Error('offline'); } });
  first.writeMyListStorage([]);
  await delay();
  remote.set(paths.main,[a,b]);
  const reopened = localList(remote,local);
  await reopened.restoreMyListFromFirebase(true);
  assert.deepEqual(ids(reopened.readMyListStorage()), ['b']);
  assert.equal(remote.get(paths.main).entries.find(e=>e.id==='a').removed,true);
});

test('si se cambia de perfil durante una lectura, solo se actualiza el cache del perfil original', async () => {
  const remote = new Map([[paths.main,[a]],[paths.kids,[b]]]);
  const phone = localList(remote);
  const mainSync = phone.restoreMyListFromFirebase(true);
  phone.profile = 'kids';
  await phone.restoreMyListFromFirebase(true);
  await mainSync;
  assert.deepEqual(ids(phone.readMyListStorage()), ['b']);
  phone.profile = 'main';
  assert.deepEqual(ids(phone.readMyListStorage()), ['a']);
});

test('una respuesta tardía no escribe datos en la siguiente cuenta', async () => {
  const remote = new Map([[paths.main,[a]]]);
  const phone = localList(remote);
  const outstanding = phone.restoreMyListFromFirebase(true);
  phone.uid = 'bob';
  await outstanding;
  assert.deepEqual(ids(phone.readMyListStorage()), []);
  phone.uid = 'alice';
  assert.deepEqual(ids(phone.readMyListStorage()), []);
});

test('en AWS el perfil adicional no importa la lista anterior y las escrituras conservan cada perfil', async () => {
  let records = new Map([['alice',[a]]]);
  const session = uid => ({
    idToken:'stub.'+Buffer.from(JSON.stringify({sub:uid, exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.stub'
  });
  let uid = 'alice';
  const ctx = { atob, Map, Date, JSON, setTimeout, clearTimeout, window:{},
    localStorage:{getItem:() => JSON.stringify(session(uid))},
    fetch:async(url,opts) => {
      const account = JSON.parse(Buffer.from(opts.headers.authorization.split('.')[1],'base64url')).sub;
      if(opts.method === 'PUT') records.set(account, JSON.parse(opts.body));
      return {ok:true,json:async() => opts.method==='PUT' ? {ok:true} : records.get(account) ?? null};
    }
  };
  vm.runInNewContext(adapter,ctx);
  const db = ctx.window.firebase.database();
  assert.deepEqual(ids((await db.ref(paths.main).once('value')).val()), ['a']);
  assert.equal((await db.ref(paths.kids).once('value')).val(),null);
  await Promise.all([db.ref(paths.kids).set({version:2,entries:[b]}), db.ref(paths.main).set({version:2,entries:[{id:'a',removed:true,updatedAt:Date.now()}]})]);
  assert.deepEqual(ids((await db.ref(paths.kids).once('value')).val().entries), ['b']);
  assert.equal((await db.ref(paths.main).once('value')).val().entries.find(e=>e.id==='a').removed,true);
  uid = 'bob';
  await assert.rejects(db.ref(paths.main).set({version:2,entries:[b]}), /Cambió la sesión/);
  assert.equal(records.has('bob'),false);
});
