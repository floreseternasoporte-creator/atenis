'use strict';
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');

const html = readFileSync(join(__dirname, '..', 'app.html'), 'utf8');
function fn(name) {
  const m = new RegExp('^    function '+name+'\\([^\\n]*(?:\\n[\\s\\S]*?^    })?', 'm').exec(html);
  assert.ok(m, name);
  if (m[0].split('\n')[0].trim().endsWith('}')) return m[0].split('\n')[0];
  return m[0];
}

const catalog = {
  paper: { id: 'paper', titleEs: 'La casa de papel', titleEn: 'Money Heist', type: 'tv', genre: 'Suspenso', cast: [{name:'Úrsula Corberó'}], year: '2017' },
  doc: { id: 'doc', title: 'Atracos famosos', descriptionEs: 'La casa de papel', type: 'tv', views: 5000 },
  train: { id: 'train', title: 'Tren a Busan', genres: ['Terror', 'Acción'], type: 'movie' },
  cosmos: { id: 'cosmos', title: 'Cosmos', genre: 'Ciencia ficción', type: 'mini' },
  classic: { id: 'classic', title: 'Pueblo gris', type: 'series' },
  draft: { id: 'draft', title: 'La casa de papel', publishStatus: 'draft' },
  restricted: { id: 'restricted', title: 'La casa de papel', blocked: true },
  lockedTitle: { id: 'lockedTitle', title: 'La casa de papel', isLocked: true },
  anna1: { id: 'anna1', spanishTitle: 'Annabelle', partNumber: '', type: 'movie', genre: 'Terror', year: '2014' },
  anna2: { id: 'anna2', spanishTitle: 'Annabelle', partNumber: 2, type: 'movie', genre: 'Terror', year: '2017' },
  anna3: { id: 'anna3', spanishTitle: 'Annabelle', partNumber: 3, type: 'movie', genre: 'Terror', year: '2019' },
};
function context() {
  const ctx = vm.createContext({localStorage:{getItem:()=>'es'}, seriesDatabase:catalog, _isAllowedByParental: item => !item.blocked, _searchTypeFilter:'all', isSeriesAdmin: () => false});
  const match = html.match(/    const _searchStopWords[\s\S]*?(?=    function searchGenreWords)/);
  assert.ok(match);
  vm.runInContext(match[0]+['normalizeSearchText','searchWords','_partNumberOf','_titleWithPart','_appLang','_seriesTitleWithPart','_seriesDescription','_seriesPoster','_seriesType','_seriesGenres','_seriesYear','_seriesRating','_seriesEpisodeCounts','_seriesMetaLine','_seriesStateLabel','_seriesAudioLangs','_seriesSubtitleLangs','_titleFontClass','_seriesCredits','_partRoman','searchMetadata','searchGenreWords','searchOneEdit','searchContent','searchDisplayTitle','getBrowseItems','getBrowsePopularity','_isBlockedForViewer','isPublishedTitle','_searchTypeMatches'].map(fn).join('\n'), ctx);
  return ctx;
}
const ids = (ctx, query) => Array.from(ctx.searchContent(query), item => item.id);

test('prioriza el título exacto sobre descripciones y popularidad', () => {
  const ctx = context();
  assert.deepEqual(ids(ctx, 'La casa de papel'), ['paper', 'lockedTitle', 'doc']);
  assert.equal(ids(ctx, 'casa papel')[0], 'paper');
  assert.deepEqual(ids(ctx, 'money-heist'), ['paper']);
});
test('busca por reparto, año, géneros bilingües y palabras combinadas', () => {
  const ctx = context();
  assert.deepEqual(ids(ctx, 'ursula corbero 2017'), ['paper']);
  assert.deepEqual(ids(ctx, 'horror busan'), ['train']);
  assert.deepEqual(ids(ctx, 'ACCIÓN'), ['train']);
  assert.deepEqual(ids(ctx, 'sci-fi'), ['cosmos']);
});
test('admite prefijos y un error razonable sin corregir números o devolver ruido', () => {
  const ctx = context();
  assert.equal(ids(ctx, 'cas pap')[0], 'paper');
  assert.deepEqual(ids(ctx, 'trne busan'), ['train']);
  assert.deepEqual(ids(ctx, 'busam'), ['train']);
  assert.deepEqual(ids(ctx, '2018'), []);
  assert.deepEqual(ids(ctx, 'zzzz zzzz'), []);
  assert.deepEqual(ids(ctx, '?#'), []);
});
test('excluye borradores y control parental; el bloqueado se ve y se bloquea en el detalle', () => {
  const ctx = context();
  assert.deepEqual(Array.from(ctx.getBrowseItems(), item => item.id), ['paper','doc','train','cosmos','classic','lockedTitle','anna1','anna2','anna3']);
  assert.deepEqual(ids(ctx, 'la casa de papel'), ['paper','lockedTitle','doc']);
});
test('intención: tipo, año y popularidad se entienden como filtro', () => {
  const ctx = context();
  assert.deepEqual(ids(ctx, 'películas de terror').sort(), ['anna1','anna2','anna3','train']);
  assert.deepEqual(ids(ctx, 'casa papel 2017'), ['paper']);
  assert.deepEqual(ids(ctx, 'terror 2017'), ['anna2']);
  assert.ok(!ids(ctx, 'series').includes('train'));
  assert.ok(ids(ctx, 'series').includes('paper'));
});
test('el filtro Series incluye series y miniseries sin incluir películas', () => {
  const ctx = context();
  ctx._searchTypeFilter = 'tv';
  assert.deepEqual(Array.from(ctx.getBrowseItems().filter(ctx._searchTypeMatches), item => item.id), ['paper','doc','cosmos','classic','lockedTitle']);
  ctx._searchTypeFilter = 'movie';
  assert.deepEqual(Array.from(ctx.getBrowseItems().filter(ctx._searchTypeMatches), item => item.id), ['train','anna1','anna2','anna3']);
});

test('la parte se vincula al título y se busca por ella', () => {
  const ctx = context();
  assert.equal(ctx.searchDisplayTitle(catalog.anna3), 'Annabelle 3');
  assert.equal(ctx.searchDisplayTitle(catalog.anna1), 'Annabelle');
  assert.equal(ids(ctx, 'annabelle 3')[0], 'anna3');
  assert.equal(ids(ctx, 'annabelle parte 2')[0], 'anna2');
  assert.equal(ids(ctx, 'annabelle parte dos')[0], 'anna2');
  assert.equal(ids(ctx, 'annabelle iii')[0], 'anna3');
  assert.deepEqual(ids(ctx, 'parte 3'), ['anna3']);
  assert.equal(ids(ctx, 'annabelle')[0], 'anna1');
});

test('canónico: portada, meta y estado salen de un solo sitio', () => {
  const ctx = context();
  const item = { spanishTitle: 'X', titleEn: 'Y', posterEs: 'es.jpg', posterEn: 'en.jpg',
    posterOriginal: 'orig.jpg', backdrop: 'wide.jpg', genre: 'Terror, Suspenso',
    releaseDate: '2019-06-26', rating: '', clasificacion: 'R', duration: '1h 46min', type: 'movie' };
  assert.equal(ctx._seriesPoster(item), 'es.jpg');
  assert.equal(ctx._seriesPoster(item, true), 'wide.jpg');
  assert.equal(ctx._seriesYear(item), '2019');
  assert.equal(ctx._seriesRating(item), 'R');
  assert.equal(ctx._seriesMetaLine(item, { rating: true }), '2019 · Terror · 1h 46min · R');
  assert.equal(ctx._seriesStateLabel({ ...item, isLocked: true }), 'No disponible');
  assert.equal(ctx._seriesCredits({ director: 'Atenis', cast: '' }).director, '');
});
