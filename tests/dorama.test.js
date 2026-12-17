// Дорамы: фильтр по странам и порогам IMDb, «Смотрю» → «Просмотрено», голосовые команды без Claude.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const APP = process.argv[2];
const W = require(APP + '/src/watch.js');
const { parseDorama } = require(APP + '/src/dorama-intent.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dr-'));
const T = (id, n) => ({ id, titleText: { text: 'Дорама ' + n }, originalTitleText: { text: 'Drama ' + n }, titleType: { id: 'tvSeries' }, releaseYear: { year: 2023 },
  ratingsSummary: { aggregateRating: 8.1, voteCount: 2000 }, primaryImage: { url: `https://m.media-amazon.com/images/M/D${n}@._V1_.jpg` }, titleGenres: { genres: [{ genre: { text: 'Romance' } }] }, plot: { plotText: { plainText: 'P' } } });
const bodies = [];
const fetchImpl = async (url, opts) => {
  const ok = (j) => ({ ok: true, status: 200, json: async () => j });
  if (url.startsWith('https://query.wikidata.org/')) return ok({ results: { bindings: [] } });
  if (url.includes('wbsearchentities')) return ok({ search: [] });
  const b = JSON.parse(opts.body); bodies.push(b.variables);
  if (b.variables.constraints && b.variables.constraints.titleTextConstraint) return ok({ data: { advancedTitleSearch: { edges: [{ node: { title: T('tt9000001', 1) } }], pageInfo: { hasNextPage: false } } } });
  const anime = T('tt9000099', 99); anime.titleGenres = { genres: [{ genre: { text: 'Animation' } }, { genre: { text: 'Action' } }] };
  return ok({ data: { advancedTitleSearch: { edges: [anime, ...[1, 2, 3, 4, 5].map((n) => T('tt900000' + n, n))].map((title) => ({ node: { title } })), pageInfo: { hasNextPage: false } } } });
};
(async () => {
  // фильтры по умолчанию: сериалы, пять стран
  const f = W.normDorama({});
  assert.deepStrictEqual([f.tv, f.movies, f.countries], [true, false, ['KR', 'CN', 'JP', 'TW', 'TH']]);
  assert.deepStrictEqual(W.normDorama({ countries: ['kr', 'XX'] }).countries, ['KR']);
  assert.deepStrictEqual(W.normDorama({ countries: [] }).countries, ['KR', 'CN', 'JP', 'TW', 'TH'], 'пусто — по умолчанию');
  assert.ok(W.normDorama({ tv: false, movies: false }).tv, 'хоть что-то одно');
  assert.ok(/Корея/.test(W.filtersText(W.normDorama({ countries: ['KR'] }))));

  const now = () => new Date('2026-12-17T10:00:00Z');
  const w = new W.WatchFinder(path.join(dir, 'dorama.json'), { fetchImpl, now, votes: W.DORAMA_VOTES, names: { movie: 'Фильмы', tv: 'Дорамы' }, countries: W.DORAMA_COUNTRIES.map((c) => c.id), normalize: W.normDorama });
  const r = await w.suggest({ countries: ['KR'], genres: ['romance'], count: 5 });
  const v = bodies.at(-1);
  assert.deepStrictEqual(v.constraints.originCountryConstraint, { anyPrimaryCountries: ['KR'] }, 'страна производства — в запросе IMDb');
  assert.strictEqual(v.constraints.userRatingsConstraint.ratingsCountRange.min, 800, 'пороги голосов для дорам ниже');
  assert.deepStrictEqual(v.constraints.titleTypeConstraint.anyTitleTypeIds, ['tvSeries', 'tvMiniSeries']);
  assert.strictEqual(r.sections.length, 1); assert.strictEqual(r.sections[0].title, 'Дорамы'); assert.strictEqual(r.sections[0].items.length, 5);
  // без аниме: и в запросе, и в выдаче
  assert.ok(v.constraints.genreConstraint.excludeGenreIds.includes('Animation'), 'аниме исключено в запросе');
  assert.ok(!r.sections[0].items.some((x) => x.id === 'tt9000099'), 'аниме не попало в подборку');
  // выбрали «Мультфильм» явно — аниме можно
  w.resetShown();
  const ra = await w.suggest({ genres: ['animation'], count: 10 });
  assert.ok(!(bodies.at(-1).constraints.genreConstraint.excludeGenreIds || []).includes('Animation'));
  assert.ok(ra.sections[0].items.some((x) => x.id === 'tt9000099'));
  w.resetShown();
  // поиск по названию — только азиатские страны
  await w.search('Queen of Tears');
  assert.deepStrictEqual(bodies.at(-1).constraints.originCountryConstraint.anyPrimaryCountries, W.DORAMA_COUNTRIES.map((c) => c.id));

  // смотрю → просмотрено; просмотренное не предлагается
  w.add({ id: 'tt9000002', type: 'tv', title: 'Дорама 2' });
  assert.strictEqual(w.list().length, 1);
  const fin = await w.finish('Дорама 2');
  assert.strictEqual(fin.id, 'tt9000002'); assert.strictEqual(w.list().length, 0); assert.strictEqual(w.watchedList()[0].id, 'tt9000002');
  const fin2 = await w.finish('Queen of Tears'); // не было в «Смотрю» — нашли по названию
  assert.strictEqual(fin2.id, 'tt9000001');
  w.resetShown();
  const r2 = await w.suggest({ count: 5, skipShown: false });
  const ids = r2.sections[0].items.map((x) => x.id);
  assert.ok(!ids.includes('tt9000001') && !ids.includes('tt9000002'), 'просмотренное исключено: ' + ids);
  assert.ok(w.unwatch('tt9000002')); assert.strictEqual(w.watchedList().length, 1);
  // данные переживают перезапуск
  assert.strictEqual(new W.WatchFinder(path.join(dir, 'dorama.json'), { fetchImpl, now }).watchedList().length, 1);

  // голосом
  const P = parseDorama;
  assert.deepStrictEqual(P('Посоветуй дораму'), { action: 'suggest', filters: {} });
  assert.deepStrictEqual(P('романтическая корейская дорама'), { action: 'suggest', filters: { countries: ['KR'], genres: ['romance'] } });
  assert.deepStrictEqual(P('покажи китайские дорамы новинки'), { action: 'suggest', filters: { countries: ['CN'], category: 'new' } });
  assert.deepStrictEqual(P('лучшие японские дорамы'), { action: 'suggest', filters: { countries: ['JP'], category: 'top' } });
  assert.deepStrictEqual(P('я смотрю дораму Королева слёз'), { action: 'add', query: 'Королева слёз' });
  assert.deepStrictEqual(P('Я досмотрел дораму «Королева слёз».'), { action: 'finish', query: 'Королева слёз' });
  assert.deepStrictEqual(P('какие дорамы я смотрю'), { action: 'list' });
  assert.deepStrictEqual(P('что я уже посмотрел из дорам'), { action: 'watched' });
  assert.strictEqual(P('я люблю дорамы'), null);
  assert.strictEqual(P('посоветуй фильм'), null);

  // обработчик
  const { IntentHandler } = require(APP + '/src/intents.js');
  let got = null;
  const api = { suggest: async (o) => { got = o; return { sections: [{ title: 'Дорамы', items: [1, 2] }] }; }, addByQuery: async (q) => ({ item: { title: q, year: 2024 } }), finish: async (q) => ({ title: q }), list: () => [{ title: 'A' }], watched: () => [] };
  const h = new IntentHandler({ dorama: api });
  assert.ok(/на экране/.test((await h.handle('романтические корейские дорамы')).reply)); assert.deepStrictEqual(got, { countries: ['KR'], genres: ['romance'] });
  assert.ok(/Добавил в «Смотрю»: «Королева слёз» \(2024\)/.test((await h.handle('я смотрю дораму Королева слёз')).reply));
  assert.ok(/Просмотрено/.test((await h.handle('я досмотрел дораму Королева слёз')).reply));
  assert.ok((await h.handle('посоветуй дораму', { only: 'reminder' })).dorama, 'и при выключенном обработчике');
  assert.strictEqual(await new IntentHandler({ dorama: api, doramaOff: () => true }).handle('посоветуй дораму', { only: 'reminder' }), null);
  console.log('dorama: ок');
})().catch((e) => { console.error(e); process.exit(1); });
