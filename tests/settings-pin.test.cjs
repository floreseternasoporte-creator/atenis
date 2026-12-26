'use strict';
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createContext, runInContext } = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const src = readFileSync(join(__dirname, '..', 'app.html'), 'utf8');
function fn(name) {
  const code = new RegExp('^    (?:async )?function '+name+'\\([^\\n]*\\n[\\s\\S]*?^    }','m').exec(src);
  assert.ok(code, name);
  return code[0];
}
function env(fns, data) {
  const c=createContext(data);
  runInContext(fns.map(fn).join('\n'),c);
  return c;
}
test('al volver de un PIN de perfil, la protección parental recupera su título y acción',()=>{
  let config;
  const c=env(['_partNumberOf','_titleWithPart','_appLang','_seriesTitleWithPart','openPinModal'],{localStorage:{getItem:()=>'es'},_pinPending:null,_pinModalSet:(...args)=>{config=args;}});
  c.openPinModal({id:'m',title:'Una película'},()=>{});
  assert.deepEqual(config,['Control parental','Introduce el PIN parental para abrir «Una película».','Desbloquear']);
  assert.equal(c._pinPending.profileMode,undefined);
});
test('en blanco no elimina el PIN; solo se permite quitarlo después de verificar el actual', async()=>{
  const saved=[], errors=[];
  const p={profile:{name:'Principal'},profileMode:'new'};
  const c=env(['_submitProfilePin'],{_pinPending:p,_saveProfilePin:async(_,v)=>saved.push(v),_pinModalError:x=>errors.push(x),closePinModal(){},showSettingsMessage(){}});
  await c._submitProfilePin('',false);
  await c._submitProfilePin('',true);
  assert.equal(errors.length,2);
  assert.deepEqual(saved,[]);
  p.allowRemove=true;
  await c._submitProfilePin('',true);
  assert.deepEqual(saved,[null]);
});
test('si falla guardar el PIN del perfil, no modifica el PIN anterior',async()=>{
  const old={salt:'previous',hash:'previous'};
  const main={id:'main'};
  const c=env(['_saveProfilePin'],{_mainProfilePin:old,_atenisCurrentUid:()=> 'test',_makePinSalt:()=> 'salt',_pinHash:()=> 'hash',_extraProfiles:[],database:{ref:()=>({set:async()=>{throw Error('no conexión');}})}});
  await assert.rejects(c._saveProfilePin(main,'0000'),/conexión/);
  assert.equal(c._mainProfilePin,old);
});
test('si falla la cuenta pero el almacenamiento local funciona, el resultado distingue un guardado local',async()=>{
  const writes=[];
  const c=env(['saveParentalPinRecord'],{_parentalPinCache:null,_atenisCurrentUid:()=> 'test',_parentalPinLocalKey:()=> 'test:pin',_makePinSalt:()=> 'salt',_pinHash:()=> 'hash',firebaseReady:true,localStorage:{setItem:(...x)=>writes.push(x)},database:{ref:()=>({set:async()=>{throw Error('sin red');}})}});
  const result=await c.saveParentalPinRecord('1234');
  assert.equal(result.synced,false);
  assert.equal(writes.length,1);
  assert.equal(c._parentalPinCache.hash,'hash');
});
test('no se anuncia un guardado cuando fallan tanto la cuenta como el almacenamiento local',async()=>{
  const c=env(['saveParentalPinRecord'],{_parentalPinCache:null,_atenisCurrentUid:()=> 'test',_parentalPinLocalKey:()=> 'test:pin',_makePinSalt:()=> 'salt',_pinHash:()=> 'hash',firebaseReady:true,localStorage:{setItem:()=>{throw Error('almacenamiento no disponible');}},database:{ref:()=>({set:async()=>{throw Error('sin red');}})}});
  await assert.rejects(c.saveParentalPinRecord('1234'),/almacenamiento/);
  assert.equal(c._parentalPinCache,null);
});
