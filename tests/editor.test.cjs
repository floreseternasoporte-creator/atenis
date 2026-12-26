'use strict';
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');

const html = readFileSync(join(__dirname, '..', 'app.html'), 'utf8');
function fn(name) {
  const m = new RegExp('^    function ' + name + '\\([^\\n]*(?:\\n[\\s\\S]*?^    })?', 'm').exec(html);
  assert.ok(m, name);
  if (m[0].split('\n')[0].trim().endsWith('}')) return m[0].split('\n')[0];
  return m[0];
}
const ctx = vm.createContext({ localStorage: { getItem: () => 'es' } });
vm.runInContext([
  '_partNumberOf', '_titleWithPart', '_appLang', '_seriesTitleWithPart',
  '_seriesGenres', '_seriesYear',
  '_audioTrackKey', '_audioTrackLabelForKey', '_normalizeAudioTracks',
  '_buildDubbedAudioMap', '_audioContentType', '_validateAudioFile',
  '_isValidEditorYear', '_editorCompleteness', '_adminSeriesMissing',
  '_adminSeriesMatches', '_fileFingerprint', '_sameUploadFile', '_dedupeUploadSessions'
].map(fn).join('\n'), ctx);

test('el nombre de la pista se normaliza a clave de idioma', () => {
  assert.equal(ctx._audioTrackKey('Español'), 'es');
  assert.equal(ctx._audioTrackKey('Inglés'), 'en');
  assert.equal(ctx._audioTrackKey('Portugués'), 'pt');
  assert.equal(ctx._audioTrackKey('Português (Brasil)'), 'portugues-brasil');
  assert.equal(ctx._audioTrackKey('  Coreano '), 'ko');
});

test('pistas nuevas y legadas se unen sin duplicar idioma', () => {
  const tracks = ctx._normalizeAudioTracks(
    { audioTracks: [{ label: 'Español', url: 'https://x/es.mp3' }, { label: 'Portugués', url: 'https://x/pt.mp3' }] },
    { es: 'https://viejo/es.mp3', en: 'https://x/en.mp3' });
  assert.deepEqual(JSON.parse(JSON.stringify(tracks)), [
    { label: 'Español', url: 'https://x/es.mp3' },
    { label: 'Portugués', url: 'https://x/pt.mp3' },
    { label: 'Inglés', url: 'https://x/en.mp3' }
  ]);
});

test('el mapa legado dubbedAudio se construye por episodio', () => {
  const map = ctx._buildDubbedAudioMap([
    { audioTracks: [{ label: 'Español', url: 'a' }] },
    { audioTracks: [] },
    { audioTracks: [{ label: 'Inglés', url: 'b' }, { label: 'Portugués', url: 'c' }] }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(map)), { 0: { es: 'a' }, 2: { en: 'b', pt: 'c' } });
});

test('validación de archivos de audio', () => {
  assert.equal(ctx._validateAudioFile({ name: 'doblaje.mp3', type: '', size: 1000 }), '');
  assert.equal(ctx._validateAudioFile({ name: 'doblaje.m4a', type: 'audio/x-m4a', size: 1000 }), '');
  assert.match(ctx._validateAudioFile({ name: 'foto.png', type: 'image/png', size: 1000 }), /MP3/);
  assert.match(ctx._validateAudioFile({ name: 'x.mp3', type: 'audio/mpeg', size: 0 }), /vacío/);
});

test('año del editor y ficha completa', () => {
  assert.equal(ctx._isValidEditorYear('2013'), true);
  assert.equal(ctx._isValidEditorYear('213'), false);
  assert.equal(ctx._isValidEditorYear('abcd'), false);
  const full = ctx._editorCompleteness({
    type: 'tv', cover: 'c', titleEs: 'a', titleEn: 'b', desc: 'd',
    genre: 'Fantasía', year: '2013', logo: 'l', backdrop: 'w', trailer: 't', video: true
  });
  assert.equal(full.pct, 100);
  const empty = ctx._editorCompleteness({ type: 'tv' });
  assert.equal(empty.pct, 0);
  assert.equal(empty.items.length, 9);
});

test('catálogo admin: buscar sin acentos y filtrar incompletas', () => {
  const mako = {
    titleEs: 'Las sirenas de Mako', titleEn: 'Mako Mermaids', genre: 'Fantasía',
    year: '2013', type: 'tv', publishStatus: 'draft', poster: 'p', episodes: []
  };
  assert.equal(ctx._adminSeriesMatches(mako, 'sirenas fantasia', 'all'), true);
  assert.equal(ctx._adminSeriesMatches(mako, 'mermaids', 'draft'), true);
  assert.equal(ctx._adminSeriesMatches(mako, '', 'published'), false);
  assert.equal(ctx._adminSeriesMatches(mako, '', 'incomplete'), true);
  assert.ok(ctx._adminSeriesMissing(mako).includes('Sin logo'));
  assert.ok(ctx._adminSeriesMissing(mako).includes('Sin video'));
  const anna3 = { spanishTitle: 'Annabelle', partNumber: 3, genre: 'Terror', year: '2019', type: 'movie' };
  assert.equal(ctx._adminSeriesMatches(anna3, 'annabelle 3', 'all'), true);
  assert.equal(ctx._adminSeriesMatches(anna3, 'parte 3', 'all'), true);
});

test('Administrar Series no se sale de la pantalla', () => {
  const css = readFileSync(join(__dirname, '..', 'uber-theme.css'), 'utf8');
  // Margen lateral propio: nada pegado ni cortado en el borde derecho.
  assert.match(css, /#settingsSubSeries \.settings-sub-body \{[^}]*padding: 14px 16px/);
  // Los filtros se acomodan en filas, ninguno queda cortado.
  assert.match(css, /\.admin-filter-row \{[^}]*flex-wrap: wrap/);
  // Editar/Reanudar van en columna, sin apretar la información.
  assert.match(css, /\.admin-row-actions \{[^}]*flex-direction: column/);
  assert.match(html, /actions\.className = 'admin-row-actions'/);
});


test('reanudar acepta el mismo video aunque el iPhone cambie nombre y fecha', () => {
  const session = { fingerprint: 'Thor.mp4|1500000000|111|video/mp4', fileName: 'Thor.mp4', size: 1500000000, type: 'video/mp4' };
  assert.equal(ctx._sameUploadFile({ name: 'IMG_0042.MOV', size: 1500000000, lastModified: 999, type: '' }, session), true);
  assert.equal(ctx._sameUploadFile({ name: 'Thor.mp4', size: 1400000000, lastModified: 111, type: 'video/mp4' }, session), false);
  assert.equal(ctx._sameUploadFile(null, session), false);
});

test('sesiones duplicadas de la misma ficha se quedan en una sola', () => {
  const active = { id: 'a', seriesId: 'thor', episodeId: 'ep1', progress: 31, parts: [1, 2], createdAt: 2 };
  const paused = { id: 'b', seriesId: 'thor', episodeId: 'ep1', progress: 31, parts: [1, 2, 3], createdAt: 1 };
  const other = { id: 'c', seriesId: 'annabelle', episodeId: 'ep1', progress: 0, parts: [], createdAt: 3 };
  const r = ctx._dedupeUploadSessions([paused, active, other], ['a']);
  assert.deepEqual(r.keep.map(x => x.id).sort(), ['a', 'c']);
  assert.deepEqual(r.drop.map(x => x.id), ['b']);
  const r2 = ctx._dedupeUploadSessions([active, paused], []);
  assert.deepEqual(r2.keep.map(x => x.id), ['b']); // sin activa manda la que más partes tiene
});

test('Reanudar sigue solo con la copia guardada y solo pide archivo si no está', () => {
  assert.match(html, /async function _resumeUpload\(sessionId\)/);
  assert.match(html, /_getStoredUploadFile\(session\)/);
  assert.match(html, /picker\.accept = '\.mp4,\.mov,\.m4v,\.webm'/);
  assert.doesNotMatch(html, /picker\.accept = 'video\/\*'/);
});

test('las pistas de audio suben por partes con reintentos, no en una sola pieza', () => {
  assert.match(html, /kind === 'audio' && file\.size > 8 \* 1024 \* 1024/);
  assert.match(html, /_uploadToAwsMultipart\(aws, user, file, onProgress, session, kind\)/);
  assert.match(html, /contentType: kind === 'audio' \? \(_audioContentType\(file\)/);
  assert.match(html, /sin avance/i);
});
