'use strict';
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createContext, runInContext } = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const src=readFileSync(join(__dirname,'..','app.html'),'utf8');
function fn(name) {
  const code=new RegExp('^    function '+name+'\\([^\\n]*\\n[\\s\\S]*?^    }','m').exec(src);
  assert.ok(code,name);
  return code[0];
}
function env(fns, args={}) {
  const c=createContext(args);
  runInContext(fns.map(fn).join('\n'),c);
  return c;
}
const selectors=['_getMiniSubtitleDefault','setMiniDefaultSubtitles','_chooseMiniTracks'];
test('el doblaje vuelve cuando el episodio siguiente lo ofrece sin sobrescribir la preferencia',()=>{
  const c=env(selectors); const prefs={preferredAudio:'es'};
  assert.equal(c._chooseMiniTracks(prefs,{en:'audio'}, {},'es').audio,'original');
  assert.equal(c._chooseMiniTracks(prefs,{es:'audio'}, {},'es').audio,'es');
  assert.equal(prefs.preferredAudio,'es');
});
test('el idioma manual vuelve después de usar otro subtítulo como respaldo',()=>{
  const c=env(selectors); const prefs={miniSubLang:'en',miniSubLangChosen:true};
  assert.equal(c._chooseMiniTracks(prefs,{}, {pt:'Português'},'es').subtitle,'pt');
  assert.equal(c._chooseMiniTracks(prefs,{}, {en:'Inglés',es:'Español'},'es').subtitle,'en');
});
test('el interruptor apaga subtítulos sin borrar el idioma preferido; al encender vuelve a seleccionarlo',()=>{
  const c=env(selectors); const prefs={miniSubLang:'en',miniSubLangChosen:true};
  c.setMiniDefaultSubtitles(prefs,false);
  assert.equal(c._chooseMiniTracks(prefs,{}, {en:'Inglés'},'es').subtitle,'off');
  assert.equal(prefs.miniSubLang,'en');
  c.setMiniDefaultSubtitles(prefs,true);
  assert.equal(c._chooseMiniTracks(prefs,{}, {es:'Español',en:'Inglés'},'es').subtitle,'en');
});
test('se puede volver a encender subtítulos tras una selección antigua de Apagado',()=>{
  const c=env(selectors);const prefs={miniSubLang:'off',miniSubLangChosen:true,defaultSubtitles:true};
  assert.equal(c._chooseMiniTracks(prefs,{}, {en:'Inglés'},'en-US').subtitle,'off');
  c.setMiniDefaultSubtitles(prefs,true);
  assert.equal(c._chooseMiniTracks(prefs,{}, {en:'Inglés',es:'Español'},'en-US').subtitle,'en');
});
test('si el doblaje falla, se restaura el audio original sin borrar preferencia ni levantar el silencio',()=>{
  const prior={preferredAudio:'es'};
  const vid={muted:true,paused:true,playbackRate:1,currentTime:0};
  const dub={muted:true,src:'',pause(){},load(){},hasAttribute(){return !!this.src;},removeAttribute(){this.src='';}};
  const c=env(['_setMiniAudioTrack'],{document:{getElementById:id=>id==='miniPlayerVideo'?vid:dub},_miniDubActive:()=>!!dub.src,
    _miniDubbedAudioUrls:{es:'doblaje'},_miniCurrentAudioLang:'original',readAtenisSettings:()=>prior,writeAtenisSettings(){},
    updateMiniMuteBtn(){},_refreshMiniTracksIfOpen(){},showSettingsMessage(){}});
  c._setMiniAudioTrack('es');
  assert.equal(c._miniCurrentAudioLang,'es');
  dub.onerror();
  assert.equal(c._miniCurrentAudioLang,'original');
  assert.equal(vid.muted,true);
  assert.equal(dub.src,'');
  assert.equal(prior.preferredAudio,'es');
});
