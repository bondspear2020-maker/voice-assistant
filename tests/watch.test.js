const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { WatchFinder, normFilters, filtersText, smallPoster } = require(process.argv[2]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w-')); const file = path.join(dir, 'watch.json');
const calls = [];
let imdbDown = 0; // сколько раз «падает» основной адрес
const T = (id, type, n, extra = {}) => ({ id, titleText: { text: 'Title ' + n }, originalTitleText: { text: 'Title ' + n }, titleType: { id: type },
  releaseYear: { year: 2015 }, ratingsSummary: { aggregateRating: 7.456, voteCount: 9000 }, primaryImage: n % 9 === 0 ? null : { url: `https://m.media-amazon.com/images/M/P${n}@._V1_.jpg` },
  titleGenres: { genres: [{ genre: { text: 'Comedy' } }, { genre: { text: 'Drama' } }] }, plot: { plotText: { plainText: 'Plot ' + n } }, ...extra });
const MORSE = T('tt2701582', 'tvSeries', 777, { titleText: { text: 'Endeavour' }, originalTitleText: { text: 'Endeavour' } });
const fetchImpl = async (url, opts) => {
  calls.push({ url, opts });
  const ok = (j) => ({ ok: true, status: 200, json: async () => j });
  if (url.startsWith('https://query.wikidata.org/')) {
    const ids = [...decodeURIComponent(url).matchAll(/"(tt\d+)"/g)].map((m) => m[1]);
    return ok({ results: { bindings: ids.filter((x) => x.endsWith('0') || x === 'tt2701582').map((x) => ({ id: { value: x }, l: { value: x === 'tt2701582' ? 'Индевор' : 'Русское ' + x } })) } });
  }
  if (url.includes('wbsearchentities')) return ok({ search: decodeURIComponent(url).toLowerCase().includes('морс') ? [{ id: 'Q1' }, { id: 'Q2' }] : [] });
  if (url.includes('wbgetentities')) return ok({ entities: { Q1: { labels: { ru: { value: 'Молодой Морс' } }, claims: { P345: [{ mainsnak: { datavalue: { value: 'tt2701582' } } }] } }, Q2: { labels: { ru: { value: 'Морс (человек)' } }, claims: {} } } });
  if (url.includes('graphql.imdb.com')) {
    if (url.includes('api.graphql') && imdbDown > 0) { imdbDown--; return { ok: false, status: 503, json: async () => ({}) }; }
    const body = JSON.parse(opts.body);
    assert.strictEqual(opts.headers['x-imdb-user-language'], 'ru-RU');
    if (body.query.includes('titles(ids')) return ok({ data: { titles: body.variables.ids.map((id) => (id === 'tt2701582' ? MORSE : null)) } });
    const v = body.variables;
    if (v.constraints.titleTextConstraint) return ok({ data: { advancedTitleSearch: { edges: [{ node: { title: T('tt0000555', 'movie', 555) } }], pageInfo: { hasNextPage: false } } } });
    const type = v.constraints.titleTypeConstraint.anyTitleTypeIds[0] === 'movie' ? 'movie' : 'tvSeries';
    const page = v.after ? +v.after : 0; // курсор = номер страницы
    const base = type === 'movie' ? 1000000 : 2000000;
    const edges = page >= 3 ? [] : Array.from({ length: 50 }, (_, i) => ({ node: { title: T('tt' + (base + page * 100 + i), type, page * 100 + i) } }));
    return ok({ data: { advancedTitleSearch: { total: 150, edges, pageInfo: { hasNextPage: page < 2, endCursor: String(page + 1) } } } });
  }
  throw new Error('unexpected ' + url);
};
const lastImdb = () => JSON.parse(calls.filter((c) => c.url.includes('graphql.imdb')).at(-1).opts.body).variables;
(async () => {
  const now = () => new Date('2026-12-05T10:00:00Z');
  // старый файл 1.46.0 с TMDB — отбрасывается
  fs.writeFileSync(file, JSON.stringify({ watching: [{ id: 5, type: 'tv', title: 'old' }], shown: { movie: [1, 2], tv: [] } }));
  const w = new WatchFinder(file, { fetchImpl, now });
  assert.strictEqual(w.list().length, 0); assert.strictEqual(w.shownCount(), 0);
  assert.strictEqual(smallPoster('https://m.media-amazon.com/images/M/abc@._V1_.jpg'), 'https://m.media-amazon.com/images/M/abc@._V1_QL75_UX200_.jpg');
  assert.strictEqual(smallPoster('https://evil.com/x.jpg'), '');
  const f = normFilters({ yearFrom: '2024', yearTo: '2010', genres: ['comedy', 'zzz'], count: 7 }, now());
  assert.deepStrictEqual([f.yearFrom, f.yearTo, f.genres, f.count], [2010, 2024, ['comedy'], 10]);
  assert.strictEqual(filtersText(normFilters({ category: 'top', genres: ['comedy', 'drama'], yearFrom: 2010, yearTo: 2020 })), 'Высокий рейтинг · комедия, драма · 2010–2020');
  // поиск по-русски → Wikidata → IMDb
  const found = await w.search('Молодой Морс');
  assert.strictEqual(found.length, 1); assert.strictEqual(found[0].id, 'tt2701582'); assert.strictEqual(found[0].type, 'tv'); assert.strictEqual(found[0].title, 'Молодой Морс'); assert.strictEqual(found[0].original, 'Endeavour');
  // по-английски → поиск IMDb
  const en = await w.search('Inception'); assert.strictEqual(en[0].id, 'tt0000555'); assert.strictEqual(lastImdb().constraints.titleTextConstraint.searchTerm, 'Inception');
  const r = await w.addByQuery('молодой морс'); assert.strictEqual(r.existed, false); assert.strictEqual(r.item.url, 'https://www.imdb.com/title/tt2701582/');
  assert.strictEqual((await w.addByQuery('Молодой Морс')).existed, true);
  w.add({ id: 'tt1000003', type: 'movie', title: 'Смотрю фильм', poster: 'https://evil.com/a.jpg' });
  assert.strictEqual(w.list()[0].poster, '');
  assert.throws(() => w.add({ id: '123', type: 'movie' }), /Не понял/);
  // подборка
  const s1 = await w.suggest({ genres: ['comedy', 'music'], yearFrom: 2010, count: 10 });
  const mv = s1.sections[0], tv = s1.sections[1];
  assert.strictEqual(mv.items.length, 10); assert.strictEqual(tv.items.length, 10);
  assert.ok(!mv.items.some((x) => x.id === 'tt1000003'), '«смотрю» не предлагается');
  assert.ok(mv.items.every((x) => x.poster.includes('_V1_QL75_UX200_')), 'только с постером, уменьшенным');
  assert.strictEqual(mv.items[0].rating, 7.5); assert.strictEqual(mv.items[0].genres, 'комедия, драма'); assert.strictEqual(mv.items[0].year, 2015);
  assert.strictEqual(mv.items[0].url, 'https://www.imdb.com/title/tt1000001/', 'без постера (tt1000000) пропущен');
  assert.strictEqual(mv.items.find((x) => x.id === 'tt1000010').title, 'Русское tt1000010', 'русское название из Wikidata'); assert.strictEqual(mv.items[0].title, 'Title 1', 'нет русского — название IMDb'); assert.strictEqual(mv.items.find((x) => x.id === 'tt1000010').original, 'Title 10');
  const tvVars = lastImdb();
  assert.deepStrictEqual(tvVars.constraints.titleTypeConstraint.anyTitleTypeIds, ['tvSeries', 'tvMiniSeries']);
  assert.deepStrictEqual(tvVars.constraints.genreConstraint, { anyGenreIds: ['Comedy', 'Music', 'Musical'], excludeGenreIds: ['Reality-TV', 'Talk-Show', 'News', 'Game-Show'] });
  assert.deepStrictEqual(tvVars.constraints.releaseDateConstraint, { releaseDateRange: { start: '2010-01-01', end: '2026-12-05' } });
  assert.deepStrictEqual(tvVars.sort, { sortBy: 'POPULARITY', sortOrder: 'ASC' }); assert.strictEqual(tvVars.constraints.userRatingsConstraint.ratingsCountRange.min, 3000);
  assert.strictEqual(s1.watching.tv[0].title, 'Молодой Морс'); assert.strictEqual(s1.watching.movie[0].id, 'tt1000003');
  // высокий рейтинг
  await w.suggest({ category: 'top', tv: false, count: 5 }); assert.deepStrictEqual(lastImdb().sort, { sortBy: 'USER_RATING', sortOrder: 'DESC' });
  // повтор — новые, курсор работает
  const ids1 = new Set(mv.items.map((x) => x.id));
  const s2 = await w.suggest({ count: 20 }); assert.ok(s2.sections[0].items.every((x) => !ids1.has(x.id)));
  for (let i = 0; i < 8; i++) await w.suggest({ count: 20 });
  const s3 = await w.suggest({ count: 10, tv: false }); assert.strictEqual(s3.sections[0].items.length, 0); assert.match(s3.sections[0].note, /уже показывал/);
  w.resetShown(); assert.strictEqual((await w.suggest({ count: 5, tv: false })).sections[0].items.length, 5);
  // запасной адрес IMDb
  imdbDown = 1; const s4 = await w.suggest({ count: 5, tv: false }); assert.strictEqual(s4.sections[0].items.length, 5);
  assert.ok(calls.some((c) => c.url.startsWith('https://caching.graphql.imdb.com/')));
  // новинки вне лет
  assert.match((await w.suggest({ category: 'new', yearTo: 2015, tv: false })).sections[0].note, /Новинки/);
  await assert.rejects(w.suggest({ movies: false, tv: false }), /выключены/);
  // без «не повторять» — не падает, даёт нужное количество
  assert.strictEqual((await w.suggest({ skipShown: false, count: 10, tv: false })).sections[0].items.length, 10);
  // удаление
  assert.strictEqual(w.remove('морс').id, 'tt2701582'); assert.strictEqual(w.remove('movie:tt1000003').id, 'tt1000003'); assert.strictEqual(w.remove('нет'), null);
  // ошибка IMDb — понятный текст
  const bad = new WatchFinder(path.join(dir, 'b.json'), { fetchImpl: async () => { throw Object.assign(new Error('x'), { cause: { code: 'ENOTFOUND' } }); } });
  await assert.rejects(bad.suggest({}), /Нет связи с IMDb: ENOTFOUND/);
  const gqlErr = new WatchFinder(path.join(dir, 'c.json'), { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ errors: [{ message: 'Bad field' }] }) }) });
  await assert.rejects(gqlErr.suggest({}), /IMDb: Bad field/);
  console.log('watch.js (IMDb): все проверки прошли');
})().catch((e) => { console.error(e); process.exit(1); });
