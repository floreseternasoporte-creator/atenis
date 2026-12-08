'use strict';
const { readFileSync }=require('node:fs');
const { join }=require('node:path');
const { createContext,runInContext }=require('node:vm');
const assert=require('node:assert/strict');
const test=require('node:test');
const src=readFileSync(join(__dirname,'..','app.html'),'utf8');
function fn(name){const m=new RegExp('^    function '+name+'\\([^\\n]*\\n[\\s\\S]*?^    }','m').exec(src);assert.ok(m,name);return m[0];}
function harness(){
 const classes=new Set();
 const label={textContent:''};
 const overlay={classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)}};
 let pending=new Map(),key=0;
 const listeners=new Map(), removed=[];
 const vid={currentTime:0,duration:10,readyState:4,seeking:false,src:'',load(){this.currentTime=0;this.readyState=0;},play(){return Promise.resolve();},pause(){},addEventListener(e,f){listeners.set(e,f);},removeEventListener(e,f){removed.push(f);if(listeners.get(e)===f)listeners.delete(e);}};
 const c=createContext({navigator:{onLine:true},_miniRecovery:null,_bindMiniPlayback(){},_setMiniSpinner(){},_showMiniControls(){},_wifiGateBlocks:()=>false,document:{getElementById:id=>({miniErrorOverlay:overlay,miniErrorReason:label,miniPlayerVideo:vid})[id]},getMediaPlaybackUrls:()=>['first','second'],setTimeout:f=>{pending.set(++key,f);return key;},clearTimeout:k=>pending.delete(k)});
 runInContext(['_disposeMiniPlayback','_miniRememberPosition','_miniReady','_miniWait','_miniLoadFailed','_miniLoadSource','_startMiniPlayback','retryMiniPlayback'].map(fn).join('\n'),c);
 function metadata(){vid.readyState=4;const f=listeners.get('loadedmetadata');listeners.delete('loadedmetadata');f?.();}
 return {c,vid,metadata,pending,classes,label,removed,listeners};
}
test('el respaldo conserva el punto pedido, aunque la primera fuente nunca cargue',()=>{
 const {c,vid,metadata}=harness();c._startMiniPlayback(vid,'first',4);assert.equal(vid.src,'first');
 c._miniLoadFailed(vid,c._miniRecovery,'source');assert.equal(vid.src,'second');metadata();
 assert.equal(vid.currentTime,4);assert.equal(c._miniRecovery.loading,false);
});
test('Reintentar restaura el segundo real y no repite la carga mientras ya está en curso',()=>{
 const {c,vid,metadata,classes,label}=harness();c._startMiniPlayback(vid,'first',0);metadata();
 vid.currentTime=6;c._miniLoadFailed(vid,c._miniRecovery,'source');c._miniLoadFailed(vid,c._miniRecovery,'source');
 assert.equal(c._miniRecovery.position,6);assert(classes.has('visible'));assert.match(label.textContent,/fuente/);
 c.retryMiniPlayback();const count=c._miniRecovery.attempt;c.retryMiniPlayback();
 assert.equal(count,c._miniRecovery.attempt); metadata();assert.equal(vid.currentTime,6);
});
test('sin conexión muestra el motivo correcto y no agota las fuentes innecesariamente',()=>{
 const {c,vid,label}=harness();c._startMiniPlayback(vid,'first',0);c.navigator.onLine=false;
 c._miniLoadFailed(vid,c._miniRecovery,'source');assert.equal(vid.src,'first');assert.match(label.textContent,/sin conexión/);
});
test('cerrar el reproductor cancela la carga y no reanuda una sesión distinta',()=>{
 const {c,vid,removed,listeners,pending}=harness();c._startMiniPlayback(vid,'first',4);
 const callback=listeners.get('loadedmetadata'), timer=[...pending.values()][0];
 c._disposeMiniPlayback(vid);assert.equal(c._miniRecovery,null);assert.equal(pending.size,0);assert(removed.includes(callback));
 callback();timer();assert.equal(vid.currentTime,0);
});
