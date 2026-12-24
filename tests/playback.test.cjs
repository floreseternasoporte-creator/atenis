'use strict';
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const test = require('node:test');
const html = readFileSync(require('node:path').join(__dirname, '..', 'app.html'), 'utf8');
function fn(name) {
  const m = new RegExp('^    (?:async )?function '+name+'\\([^\\n]*\\n[\\s\\S]*?^    }', 'm').exec(html);
  assert.ok(m, name);
  return m[0];
}
function run(fns, values) {
  const ctx = vm.createContext(values || {});
  vm.runInContext(fns.map(fn).join('\n'), ctx);
  return ctx;
}
const fixture = { id: 'sample', episodes: [{ videoUrl: 'a' }, { videoUrl: 'b', future: true }, {}, { videoUrl: 'd' }] };
const selectors = ['isEpisodePlayable','firstPlayableEpisodeIdx','nextPlayableEpisodeIdx','_resumeTargetFor'];
const selectorsEnv = { isMovieAvailable: () => true, isEpisodeAvailable: (ep) => !ep.future };
test('reanuda un episodio corto en el segundo correcto, no lo declara completo prematuramente', () => {
  const ctx = run(selectors, selectorsEnv);
  const r = ctx._resumeTargetFor(fixture, { episodeIdx: 0, currentTimeSec: 4, durationSec: 8, progress: 50 });
  assert.equal(r.epIdx, 0);
  assert.equal(r.startTime, 4);
  assert.equal(r.hasProgress, true);
});
test('tras terminar salta los episodios no disponibles y no vuelve a empezar una película terminada', () => {
  const ctx = run(selectors, selectorsEnv);
  const done = { episodeIdx: 0, currentTimeSec: 93, durationSec: 100, progress: 93 };
  const r = ctx._resumeTargetFor(fixture, done);
  assert.equal(r.epIdx, 3);
  assert.equal(r.startTime, 0);
  assert.equal(ctx._resumeTargetFor({ episodes: [fixture.episodes[0]] }, done).hasProgress, false);
  assert.equal(ctx._resumeTargetFor(fixture, {...done, episodeIdx: -1}).hasProgress, false);
});
test('el botón del final y la reproducción automática usan el mismo siguiente episodio disponible', () => {
  const calls = [];
  const ctx = run([...selectors, 'nextMiniEpisode', '_skipToNextMiniEp'], {
    ...selectorsEnv, _miniTrailerMode: false, _miniPlayerMini: fixture, _miniPlayerEpIdx: 0,
    _playMiniEp: (i) => calls.push(i), _cancelMiniAutoplay: () => {},
  });
  ctx._skipToNextMiniEp();
  assert.deepEqual(calls, [3]);
  ctx._miniTrailerMode = true;
  ctx._skipToNextMiniEp();
  assert.deepEqual(calls, [3]);
});
test('un tráiler no guarda historial al cerrar ni al actualizar la barra de reproducción', () => {
  const played = { currentTime: 20, duration: 40, pause(){}, removeAttribute(){}, load(){} };
  let saves = 0;
  const ctx = run(['_saveMiniProgressNow','closeMiniPlayer','_updateMiniProgress'], {
    document: { getElementById: (id) => id==='miniPlayerVideo'?played:id==='miniPlayerProgressFill'?{style:{}}:null },
    _miniPlayerMini: fixture, _miniTrailerMode: true, _miniPlayerEpIdx: -1,
    _miniRecovery: null, _disposeMiniPlayback:()=>{}, _miniTapTimer: null, _miniControlsTimer: null, _miniProgressInterval: null,
    _miniLastHistorySaveAt: 0, _miniLastHistoryPct: 0, _clearMiniSubtitleOverlay:()=>{}, _resetMiniMediaTracks:()=>{}, closeMiniTracksModal:()=>{}, _miniSubtitleCuesByLang:{},
    saveToHistory: () => { saves++; }, flushWatchProgressSync:()=>{}, _resetMiniZoom:()=>{},
    _flushWatchSeconds:()=>{}, _nowPlayingId: null, _watchLastTickAt: 0,
    clearTimeout,clearInterval,setTimeout:()=>{},_cancelMiniAutoplay:()=>{},_exitMiniPip:()=>{},
    _closeMiniEpsSheet:()=>{},closeMiniInfoSheet:()=>{},showBottomNav:()=>{},buildContinueWatchingSection:()=>{},
    _updateMiniSubtitleOverlay:()=>{},
  });
  ctx._updateMiniProgress();
  ctx.closeMiniPlayer();
  assert.equal(saves, 0);
});
test('desde el principio reabre el episodio actual en cero con el reproductor habitual', () => {
  const calls = [];
  const ctx = run([...selectors,'restartDetailPlayback'], {
    ...selectorsEnv, _detailSeriesId: 'sample', seriesDatabase: { sample: fixture },
    readDetailHistory: () => [{ seriesId: 'sample', episodeIdx: 3, currentTimeSec: 60, durationSec: 180, progress: 33 }],
    showMiniPlayer: (...args) => calls.push(args),
  });
  ctx.restartDetailPlayback();
  assert.deepEqual(calls, [['sample',3,0]]);
});
test('el guardado pendiente no se escribe en la cuenta siguiente y conserva la hora de reproducción', () => {
  let uid = 'other';
  const paths = [];
  const at = '2026-12-07T22:30:00.000Z';
  const pending = { uid:'owner', seriesId:'title',episodeIdx:0,watchedAt:at };
  const ctx = run(['flushWatchProgressSync'], {
    _atenisCurrentUid: () => uid, _watchSyncAvailable: () => true, _watchSyncEpisodeId: () => 'ep',
    _watchSyncTimer: null,_watchSyncLastWriteAt:0,_watchSyncPending:pending,
    database: { ref: (path) => ({ set(payload){ paths.push([path,payload.updatedAt]); } }) },
  });
  ctx.flushWatchProgressSync();
  assert.equal(paths.length,0);
  uid='owner';
  ctx._watchSyncPending=pending;
  ctx.flushWatchProgressSync();
  assert.deepEqual(paths, [['users/owner/watchProgress/title/ep', Date.parse(at)]]);
});

test('Continuar viendo abre el reproductor sin ocultar la pantalla que queda detrás', () => {
  const calls = [];
  const ctx = run([...selectors,'resumeSeriesFromHistory'], {
    ...selectorsEnv, seriesDatabase: { sample: fixture },
    readAtenisHistory: () => [{ seriesId: 'sample', episodeIdx: 3, currentTimeSec: 60, durationSec: 180, progress: 33 }],
    _wifiGateBlocks: () => false,
    showMiniPlayer: (...args) => calls.push(args),
  });
  ctx.resumeSeriesFromHistory('sample');
  assert.deepEqual(calls, [['sample',3,60]]);
});

test('el reproductor del tráiler queda por encima de la ficha, no detrás', () => {
  const css = readFileSync(require('node:path').join(__dirname, '..', 'uber-theme.css'), 'utf8');
  const zOf = (src, sel) => {
    const m = new RegExp(sel.replace(/[.#]/g, '\\$&') + ' \\{[^}]*z-index: (\\d+)').exec(src);
    assert.ok(m, sel);
    return Number(m[1]);
  };
  const detailZ = zOf(html, '.detail-view');
  assert.ok(zOf(html, '.mini-player') > detailZ, 'app.html: mini-player sobre detail-view');
  assert.ok(zOf(css, '.mini-player') > detailZ, 'uber-theme.css: mini-player sobre detail-view');
});
