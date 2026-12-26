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

const now = Date.now();
const day = 86400000;
function context(catalog, history = []) {
  const ctx = vm.createContext({
    seriesDatabase: catalog,
    setTimeout: () => 0,
    _algoPriorCache: null,
    _tasteCache: null,
    _activeProfileId: 'main',
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    readAtenisHistory: () => history,
    getMyListItems: () => [],
    getBrowsePopularity: s => Number(s.views) || 0,
    _parseReleaseDate: d => new Date(d),
    _isAiring: () => false,
    normalizeSearchText: v => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''),
  });
  const names = ['_appLang','_seriesGenres','_seriesYear','_seriesRating','_seriesCredits','_algoRatingPrior', '_algoBayesianRating', '_algoQuality', '_algoGenres',
    '_rankSignals', '_rankScore', '_autoScore', '_tasteProfile', '_algoExploreBoost',
    '_homeScore', '_algoPairSimilarity', '_diversify', '_algoContentTokens',
    '_algoBaseTitle', '_similarScore', '_continueScore', '_partNumberOf',
    '_algoEditDistance', '_algoSameFranchise', '_algoSequelBoost',
    '_algoDurationMinutes', '_algoContextBoost'];
  vm.runInContext(names.map(fn).join('\n'), ctx);
  return ctx;
}

test('nota bayesiana: 200 votos de 4,6 valen más que un solo 5', () => {
  const ctx = context({
    one: { id: 'one', ratings: { sum: 5, count: 1 } },
    many: { id: 'many', ratings: { sum: 920, count: 200 } },
    filler: { id: 'filler', ratings: { sum: 300, count: 100 } },
  });
  assert.ok(ctx._algoBayesianRating(ctx.seriesDatabase.many).score >
    ctx._algoBayesianRating(ctx.seriesDatabase.one).score);
});

test('retención: a iguales vistas, quien retiene minutos sube', () => {
  const ctx = context({
    a: { id: 'a', views: 100, watchSeconds: 100 * 60 },
    b: { id: 'b', views: 100, watchSeconds: 100 * 60 * 45 },
  });
  assert.ok(ctx._algoQuality(ctx.seriesDatabase.b) > ctx._algoQuality(ctx.seriesDatabase.a));
  assert.ok(ctx._autoScore({ ...ctx.seriesDatabase.b, createdAt: now - 30 * day }) >
    ctx._autoScore({ ...ctx.seriesDatabase.a, createdAt: now - 30 * day }));
});

test('gustos: terminar suma y abandonar resta afinidad al género', () => {
  const catalog = {
    drama1: { id: 'drama1', genre: 'Drama', type: 'movie' },
    terror1: { id: 'terror1', genre: 'Terror', type: 'movie' },
  };
  const history = [
    { seriesId: 'drama1', progress: 100, currentTimeSec: 5400, watchedAt: new Date(now - day).toISOString() },
    { seriesId: 'terror1', progress: 10, currentTimeSec: 300, watchedAt: new Date(now - 10 * day).toISOString() },
  ];
  const ctx = context(catalog, history);
  const taste = ctx._tasteProfile();
  assert.ok(taste.genres.drama > 0);
  assert.ok(taste.genres.terror < 0);
});

test('diversidad MMR: no salen dos títulos casi iguales seguidos', () => {
  const ctx = context({});
  const items = [
    { id: 't1', genre: 'Terror', type: 'movie', year: '2024', title: 'Casa oscura' },
    { id: 't2', genre: 'Terror', type: 'movie', year: '2024', title: 'Casa negra' },
    { id: 'd1', genre: 'Drama', type: 'tv', year: '2019', title: 'Río lento' },
  ];
  const scores = { t1: 100, t2: 98, d1: 90 };
  const order = Array.from(ctx._diversify(items, s => scores[s.id], 3, 20), s => s.id);
  assert.deepEqual(order, ['t1', 'd1', 't2']);
});

test('parecido: la siguiente parte de la saga gana a un título ajeno', () => {
  const ctx = context({});
  const base = { id: 'p1', spanishTitle: 'Crepúsculo', partNumber: 1, genre: 'Romance, Fantasía', type: 'movie', year: '2008', descriptionEs: 'Una joven se enamora de un vampiro en un pueblo lluvioso' };
  const next = { id: 'p2', spanishTitle: 'Crepúsculo', partNumber: 2, genre: 'Romance, Fantasía', type: 'movie', year: '2009', descriptionEs: 'La joven y el vampiro se separan en el pueblo' };
  const other = { id: 'x', spanishTitle: 'Coches rápidos', genre: 'Acción', type: 'movie', year: '2023', descriptionEs: 'Carreras callejeras y motores' };
  assert.ok(ctx._similarScore(base, next) > ctx._similarScore(base, other));
});

test('continuar viendo: casi terminar y siguiente episodio suben', () => {
  const ctx = context({});
  const nearEnd = { item: { progress: 85, currentTimeSec: 5100, durationSec: 6000, episodeIdx: 0, watchedAt: new Date(now - 2 * day).toISOString() }, target: { epIdx: 0, startTime: 5100 } };
  const justStarted = { item: { progress: 5, currentTimeSec: 200, durationSec: 6000, episodeIdx: 0, watchedAt: new Date(now - 2 * day).toISOString() }, target: { epIdx: 0, startTime: 200 } };
  assert.ok(ctx._continueScore(nearEnd) > ctx._continueScore(justStarted));
});

test('exploración determinista y nula para lo ya visto', () => {
  const catalog = { n1: { id: 'n1', genre: 'Drama', type: 'movie' } };
  const ctx = context(catalog, []);
  const taste = ctx._tasteProfile();
  const a = ctx._algoExploreBoost(catalog.n1, taste);
  assert.equal(a, ctx._algoExploreBoost(catalog.n1, taste));
  assert.ok(a >= 0 && a <= 4.5);
  taste.watched.add('n1');
  assert.equal(ctx._algoExploreBoost(catalog.n1, taste), 0);
});

test('saga difusa y orden de partes: la 2 no va antes que la 1', () => {
  const catalog = {
    p1: { id: 'p1', spanishTitle: 'Anabelle', partNumber: '', genre: 'Terror', type: 'movie' },
    p2: { id: 'p2', spanishTitle: 'Annabelle', partNumber: 2, genre: 'Terror', type: 'movie' },
  };
  const ctx = context(catalog, []);
  assert.equal(ctx._algoSameFranchise(catalog.p1, catalog.p2), true);
  const taste = ctx._tasteProfile();
  assert.ok(ctx._algoSequelBoost(catalog.p2, taste) < 0);
  taste.watched.add('p1');
  assert.ok(ctx._algoSequelBoost(catalog.p2, taste) > 0);
});

test('duración: se entiende el texto del editor', () => {
  const ctx = context({});
  assert.equal(ctx._algoDurationMinutes({ duration: '1 h 35 min' }), 95);
  assert.equal(ctx._algoDurationMinutes({ duration: '10min' }), 10);
  assert.equal(ctx._algoDurationMinutes({ duration: '2h' }), 120);
});
