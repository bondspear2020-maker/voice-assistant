'use strict';
// «Что посмотреть?»: подборка фильмов и сериалов по фильтрам (категория, жанры, годы) и список «Что смотрю».
// Без ключей, регистрации и платных сервисов:
//  • IMDb — открытый поиск, через который работает сам сайт imdb.com (api.graphql.imdb.com): подборка по фильтрам,
//    рейтинг, постеры, ссылки на страницы фильмов;
//  • Википедия/Wikidata — русские названия и поиск по русскому названию («Молодой Морс» → IMDb tt2701582).
// Что пользователь уже смотрит, в подборку не попадает; показанное раньше — тоже (если не выключено), чтобы выдача менялась.
const fs = require('fs');

const IMDB_API = ['https://api.graphql.imdb.com/', 'https://caching.graphql.imdb.com/']; // второй — запасной
const WD_API = 'https://www.wikidata.org/w/api.php';
const WD_SPARQL = 'https://query.wikidata.org/sparql';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 VoiceAssistant';
const KEEP_SHOWN = 600; // на каждый тип
const PAGE = 50; // результатов IMDb за запрос
const MAX_PAGES = 6; // страниц за одну подборку

const TYPE_NAME = { movie: 'Фильмы', tv: 'Сериалы' };
const TITLE_TYPES = { movie: ['movie'], tv: ['tvSeries', 'tvMiniSeries'] };
const CATEGORIES = { popular: 'Популярное', top: 'Высокий рейтинг', new: 'Новинки' };
const COUNTS = [5, 10, 15, 20];

// Жанры фильтра → жанры IMDb (одинаковые у фильмов и сериалов).
const GENRES = [
  ['action', 'Боевик', ['Action']],
  ['adventure', 'Приключения', ['Adventure']],
  ['comedy', 'Комедия', ['Comedy']],
  ['drama', 'Драма', ['Drama']],
  ['crime', 'Криминал', ['Crime']],
  ['detective', 'Детектив', ['Mystery']],
  ['thriller', 'Триллер', ['Thriller']],
  ['horror', 'Ужасы', ['Horror']],
  ['scifi', 'Фантастика', ['Sci-Fi']],
  ['fantasy', 'Фэнтези', ['Fantasy']],
  ['romance', 'Мелодрама', ['Romance']],
  ['animation', 'Мультфильм', ['Animation']],
  ['family', 'Семейный', ['Family']],
  ['documentary', 'Документальный', ['Documentary']],
  ['biography', 'Биография', ['Biography']],
  ['history', 'Исторический', ['History']],
  ['war', 'Военный', ['War']],
  ['western', 'Вестерн', ['Western']],
  ['music', 'Музыка', ['Music', 'Musical']],
  ['sport', 'Спорт', ['Sport']],
  ['reality', 'Реалити-шоу', ['Reality-TV']]
].map(([id, label, imdb]) => ({ id, label, imdb }));
const GENRE = Object.fromEntries(GENRES.map((g) => [g.id, g]));
// Сериалы этих жанров (реалити, ток-шоу, новости, игровые шоу) не предлагаем, если их не выбрали явно.
const TV_SKIP = ['Reality-TV', 'Talk-Show', 'News', 'Game-Show'];

// Жанры IMDb по-русски — для подписи под обложкой.
const RU_GENRE = {
  'Action': 'боевик', 'Adventure': 'приключения', 'Animation': 'мультфильм', 'Biography': 'биография', 'Comedy': 'комедия', 'Crime': 'криминал',
  'Documentary': 'документальный', 'Drama': 'драма', 'Family': 'семейный', 'Fantasy': 'фэнтези', 'Film-Noir': 'нуар', 'Game-Show': 'игровое шоу',
  'History': 'история', 'Horror': 'ужасы', 'Music': 'музыка', 'Musical': 'мюзикл', 'Mystery': 'детектив', 'News': 'новости', 'Reality-TV': 'реалити-шоу',
  'Romance': 'мелодрама', 'Sci-Fi': 'фантастика', 'Short': 'короткометражка', 'Sport': 'спорт', 'Talk-Show': 'ток-шоу', 'Thriller': 'триллер',
  'War': 'военный', 'Western': 'вестерн'
};

const DEFAULTS = { movies: true, tv: true, category: 'popular', genres: [], yearFrom: null, yearTo: null, count: 10, skipShown: true };

// ---------- Дорамы: те же данные IMDb, отбор по стране производства ----------
const DORAMA_COUNTRIES = [
  ['KR', 'Корея'], ['CN', 'Китай'], ['JP', 'Япония'], ['TW', 'Тайвань'], ['TH', 'Таиланд'], ['HK', 'Гонконг'], ['PH', 'Филиппины'], ['VN', 'Вьетнам']
].map(([id, label]) => ({ id, label }));
const DORAMA_DEFAULTS = { movies: false, tv: true, category: 'popular', genres: [], yearFrom: null, yearTo: null, count: 10, skipShown: true, countries: ['KR', 'CN', 'JP', 'TW', 'TH'] };
// У дорам на IMDb меньше голосов, чем у западных сериалов, — пороги ниже
const DORAMA_VOTES = { popular: { movie: 1000, tv: 800 }, top: { movie: 8000, tv: 4000 }, new: { movie: 50, tv: 50 } };
function normDorama(f = {}, now = new Date()) {
  const o = normFilters({ ...DORAMA_DEFAULTS, ...f }, now);
  const ok = new Set(DORAMA_COUNTRIES.map((c) => c.id));
  const cs = [...new Set((Array.isArray(f.countries) ? f.countries : DORAMA_DEFAULTS.countries).map((c) => String(c).toUpperCase()).filter((c) => ok.has(c)))];
  o.countries = cs.length ? cs : DORAMA_DEFAULTS.countries.slice();
  if (!o.movies && !o.tv) o.tv = true;
  return o;
}

function normFilters(f = {}, now = new Date()) {
  const maxYear = now.getFullYear() + 1;
  const year = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= 1900 && n <= maxYear ? n : null; };
  const o = {
    movies: f.movies !== undefined ? !!f.movies : DEFAULTS.movies,
    tv: f.tv !== undefined ? !!f.tv : DEFAULTS.tv,
    category: CATEGORIES[f.category] ? f.category : DEFAULTS.category,
    genres: [...new Set((Array.isArray(f.genres) ? f.genres : []).filter((g) => GENRE[g]))],
    yearFrom: year(f.yearFrom),
    yearTo: year(f.yearTo),
    count: COUNTS.includes(Number(f.count)) ? Number(f.count) : DEFAULTS.count,
    skipShown: f.skipShown !== undefined ? !!f.skipShown : DEFAULTS.skipShown
  };
  if (o.yearFrom && o.yearTo && o.yearFrom > o.yearTo) [o.yearFrom, o.yearTo] = [o.yearTo, o.yearFrom];
  return o;
}

function filtersText(f) {
  const parts = [CATEGORIES[f.category].toLowerCase()];
  if (Array.isArray(f.countries) && f.countries.length && f.countries.length < DORAMA_COUNTRIES.length) parts.push(f.countries.map((c) => (DORAMA_COUNTRIES.find((x) => x.id === c) || { label: c }).label).join(', '));
  if (f.genres.length) parts.push(f.genres.map((g) => GENRE[g].label.toLowerCase()).join(', '));
  if (f.yearFrom || f.yearTo) parts.push(f.yearFrom && f.yearTo ? (f.yearFrom === f.yearTo ? `${f.yearFrom}` : `${f.yearFrom}–${f.yearTo}`) : f.yearFrom ? `с ${f.yearFrom}` : `до ${f.yearTo}`);
  const t = parts.join(' · ');
  return t[0].toUpperCase() + t.slice(1);
}

const isoDay = (d) => d.toISOString().slice(0, 10);
const cut = (s, n) => { s = String(s || '').trim(); return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s; };
const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const pageUrl = (id) => `https://www.imdb.com/title/${id}/`;
const isImdbId = (id) => /^tt\d{6,10}$/.test(String(id || ''));
const typeOf = (titleTypeId) => (TITLE_TYPES.movie.includes(titleTypeId) || titleTypeId === 'tvMovie' ? 'movie' : TITLE_TYPES.tv.includes(titleTypeId) ? 'tv' : null);
// Постер IMDb в маленьком размере: …@._V1_.jpg → …@._V1_QL75_UX200_.jpg (иначе картинки по 2000 px).
const smallPoster = (url) => {
  if (!/^https:\/\/m\.media-amazon\.com\//.test(String(url || ''))) return '';
  return /\._V1_.*\.(jpe?g|png)$/i.test(url) ? url.replace(/\._V1_.*\.(jpe?g|png)$/i, '._V1_QL75_UX200_.$1') : url;
};

const TITLE_FIELDS = `
  id
  titleText { text }
  originalTitleText { text }
  titleType { id }
  releaseYear { year endYear }
  ratingsSummary { aggregateRating voteCount }
  primaryImage { url }
  titleGenres { genres { genre { text } } }
  plot { plotText { plainText } }`;
const Q_SEARCH = `query VASearch($first: Int!, $after: String, $sort: AdvancedTitleSearchSort!, $constraints: AdvancedTitleSearchConstraints!) {
  advancedTitleSearch(first: $first, after: $after, sort: $sort, constraints: $constraints) {
    total
    pageInfo { hasNextPage endCursor }
    edges { node { title {${TITLE_FIELDS}
    } } }
  }
}`;
const Q_TITLES = `query VATitles($ids: [ID!]!) { titles(ids: $ids) {${TITLE_FIELDS}
} }`;

function toItem(t, ru) {
  if (!t || !isImdbId(t.id)) return null;
  const type = typeOf(t.titleType && t.titleType.id);
  if (!type) return null;
  const local = (t.titleText && t.titleText.text) || '';
  const original = (t.originalTitleText && t.originalTitleText.text) || local;
  const title = ru || local || original;
  const r = t.ratingsSummary || {};
  const genres = ((t.titleGenres && t.titleGenres.genres) || []).map((g) => g && g.genre && g.genre.text).filter(Boolean);
  return {
    id: t.id, type, title,
    original: original && norm(original) !== norm(title) ? original : '',
    year: (t.releaseYear && t.releaseYear.year) || null,
    rating: r.aggregateRating ? Math.round(r.aggregateRating * 10) / 10 : null,
    votes: r.voteCount || 0,
    genres: genres.map((g) => RU_GENRE[g] || g.toLowerCase()).slice(0, 3).join(', '),
    overview: cut(t.plot && t.plot.plotText && t.plot.plotText.plainText, 400),
    poster: smallPoster(t.primaryImage && t.primaryImage.url),
    url: pageUrl(t.id)
  };
}

class WatchFinder {
  // votes — свои пороги голосов (дорамы), names — подписи разделов, countries — искать только среди этих стран (поиск по названию)
  constructor(file, { fetchImpl, now, lang = 'ru-RU', country = 'RU', votes = null, names = null, countries = null, normalize = null } = {}) {
    this.file = file;
    this.votes = votes; this.names = names || TYPE_NAME; this.countries = countries; this.normalize = normalize || normFilters;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.now = now || (() => new Date());
    this.lang = lang; this.country = country;
    this.data = this._load();
  }

  _load() {
    let d = {};
    try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')) || {}; } catch (_) {}
    const ids = (a) => (Array.isArray(a) ? a.filter(isImdbId) : []);
    return {
      // записи из версии 1.46.0 (TMDB, числовые id) отбрасываем
      watching: Array.isArray(d.watching) ? d.watching.filter((w) => w && isImdbId(w.id) && TYPE_NAME[w.type]) : [],
      watched: Array.isArray(d.watched) ? d.watched.filter((w) => w && isImdbId(w.id) && TYPE_NAME[w.type]) : [],
      shown: { movie: ids(d.shown && d.shown.movie), tv: ids(d.shown && d.shown.tv) }
    };
  }
  _save() {
    try { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); } catch (e) { console.log('watch save: ' + e.message); }
  }

  // ---------- Сеть ----------
  async _json(url, opts, what) {
    let res;
    try { res = await this.fetch(url, { ...opts, signal: AbortSignal.timeout(15000) }); } catch (e) {
      const err = new Error(`Нет связи с ${what}: ` + (e.cause && e.cause.code ? e.cause.code : e.name === 'TimeoutError' ? 'не ответил вовремя' : e.message));
      err.net = true; throw err;
    }
    if (!res.ok) { const err = new Error(`${what} ответил ${res.status}.`); err.net = res.status >= 500 || res.status === 403 || res.status === 429; throw err; }
    return res.json();
  }

  async _imdb(query, variables) {
    let lastErr;
    for (const url of IMDB_API) {
      try {
        const j = await this._json(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json', accept: 'application/json', 'user-agent': UA,
            'x-imdb-client-name': 'imdb-web-next-localized', 'x-imdb-user-language': this.lang, 'x-imdb-user-country': this.country,
            origin: 'https://www.imdb.com', referer: 'https://www.imdb.com/'
          },
          body: JSON.stringify({ query, variables })
        }, 'IMDb');
        if (!j || !j.data) throw new Error('IMDb: ' + ((j && j.errors && j.errors[0] && j.errors[0].message) || 'пустой ответ'));
        return j.data;
      } catch (e) { lastErr = e; if (!e.net) break; }
    }
    throw lastErr;
  }

  // Русские названия по IMDb id из Wikidata (одним запросом). Ошибка — не страшно, останутся названия IMDb.
  async _ruLabels(ids) {
    const out = {};
    const list = [...new Set(ids.filter(isImdbId))];
    if (!list.length) return out;
    const q = `SELECT ?id ?l WHERE { VALUES ?id { ${list.map((x) => `"${x}"`).join(' ')} } ?i wdt:P345 ?id . ?i rdfs:label ?l . FILTER(LANG(?l) = "ru") }`;
    try {
      const j = await this._json(`${WD_SPARQL}?format=json&query=${encodeURIComponent(q)}`, { headers: { accept: 'application/sparql-results+json', 'user-agent': UA } }, 'Wikidata');
      for (const b of (j.results && j.results.bindings) || []) if (b.id && b.l && !out[b.id.value]) out[b.id.value] = b.l.value;
    } catch (e) { console.log('watch ru labels: ' + e.message); }
    return out;
  }

  async _withRu(titles) {
    const ru = await this._ruLabels(titles.map((t) => t && t.id));
    return titles.map((t) => toItem(t, t && ru[t.id])).filter(Boolean);
  }

  // Поиск по названию (для «Что смотрю»): русское — через Wikidata, иначе (и если там пусто) — поиском IMDb.
  async search(query, type) {
    const q = String(query || '').trim();
    if (!q) return [];
    let items = [];
    if (/[а-яёіїєґ]/i.test(q)) items = await this._searchWikidata(q).catch((e) => { console.log('watch wd search: ' + e.message); return []; });
    if (!items.length) items = await this._searchImdb(q);
    return items.filter((it) => !type || it.type === type).slice(0, 10);
  }
  async _searchImdb(q) {
    const d = await this._imdb(Q_SEARCH, {
      first: 15, sort: { sortBy: 'POPULARITY', sortOrder: 'ASC' },
      constraints: {
        titleTextConstraint: { searchTerm: q }, titleTypeConstraint: { anyTitleTypeIds: [...TITLE_TYPES.movie, ...TITLE_TYPES.tv, 'tvMovie'] },
        ...(this.countries ? { originCountryConstraint: { anyPrimaryCountries: this.countries } } : {})
      }
    });
    return this._withRu(((d.advancedTitleSearch && d.advancedTitleSearch.edges) || []).map((e) => e && e.node && e.node.title));
  }
  async _searchWikidata(q) {
    const s = await this._json(`${WD_API}?action=wbsearchentities&format=json&type=item&limit=15&language=ru&uselang=ru&search=${encodeURIComponent(q)}`, { headers: { 'user-agent': UA } }, 'Wikidata');
    const qids = ((s && s.search) || []).map((x) => x.id).filter(Boolean);
    if (!qids.length) return [];
    const e = await this._json(`${WD_API}?action=wbgetentities&format=json&props=claims|labels&languages=ru&ids=${qids.join('|')}`, { headers: { 'user-agent': UA } }, 'Wikidata');
    const found = []; // [imdbId, ruLabel] в порядке поиска
    for (const qid of qids) {
      const ent = e && e.entities && e.entities[qid];
      const claim = ent && ent.claims && ent.claims.P345 && ent.claims.P345.find((c) => isImdbId(c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value));
      if (claim) found.push([claim.mainsnak.datavalue.value, ent.labels && ent.labels.ru && ent.labels.ru.value]);
    }
    if (!found.length) return [];
    const d = await this._imdb(Q_TITLES, { ids: found.map((f) => f[0]) });
    const byId = Object.fromEntries(((d && d.titles) || []).filter(Boolean).map((t) => [t.id, t]));
    return found.map(([id, ru]) => toItem(byId[id], ru)).filter(Boolean);
  }

  // ---------- Что смотрю ----------
  list() { return this.data.watching.slice(); }
  watchingByType() {
    const out = { movie: [], tv: [] };
    for (const w of this.data.watching) out[w.type].push({ ...w, url: pageUrl(w.id) });
    return out;
  }
  add(it) {
    const type = it && it.type;
    const id = String(it && it.id);
    if (!TYPE_NAME[type] || !isImdbId(id)) throw new Error('Не понял, что добавить.');
    const old = this.data.watching.find((w) => w.id === id);
    if (old) return { item: old, existed: true };
    const item = { id, type, title: cut(it.title, 120) || 'Без названия', year: Number(it.year) || null, poster: smallPoster(it.poster), added: Date.now() };
    this.data.watching.unshift(item);
    this._save();
    return { item: { ...item, url: pageUrl(id) }, existed: false };
  }
  // Голосом: «я смотрю Молодой Морс» — ищем и берём лучшее совпадение.
  async addByQuery(query, type) {
    const found = await this.search(query, type);
    if (!found.length) throw new Error(`Не нашёл «${query}».`);
    const q = norm(query);
    const best = found.find((f) => norm(f.title) === q || norm(f.original) === q) || found[0];
    return this.add(best);
  }
  // ref: IMDb id («tt2701582», можно «tv:tt2701582») или часть названия
  remove(ref) {
    const s = String(ref || '').trim().replace(/^(movie|tv):/, '');
    let i = isImdbId(s) ? this.data.watching.findIndex((w) => w.id === s) : -1;
    if (i < 0 && !isImdbId(s) && s) {
      const q = norm(s);
      i = this.data.watching.findIndex((w) => norm(w.title) === q);
      if (i < 0) i = this.data.watching.findIndex((w) => norm(w.title).includes(q) || q.includes(norm(w.title)));
    }
    if (i < 0) return null;
    const [it] = this.data.watching.splice(i, 1);
    this._save();
    return it;
  }

  // ---------- Просмотрено ----------
  watchedList() { return this.data.watched.map((w) => ({ ...w, url: pageUrl(w.id) })); }
  // «Я досмотрел …»: из «Смотрю» в «Просмотрено»; если в «Смотрю» нет — ищем по названию (async)
  async finish(ref) {
    let it = this.remove(ref);
    if (!it) {
      const s = String(ref || '').trim();
      const found = s ? await this.search(s) : [];
      if (!found.length) return null;
      const q = norm(s);
      const best = found.find((f) => norm(f.title) === q || norm(f.original) === q) || found[0];
      it = { id: best.id, type: best.type, title: best.title, year: best.year, poster: smallPoster(best.poster) };
    }
    this.data.watched = [{ id: it.id, type: it.type, title: it.title, year: it.year || null, poster: it.poster || '', done: Date.now() }, ...this.data.watched.filter((w) => w.id !== it.id)];
    this._save();
    return it;
  }
  unwatch(ref) {
    const s = String(ref || '').trim().replace(/^(movie|tv):/, '');
    const i = this.data.watched.findIndex((w) => w.id === s || norm(w.title) === norm(s));
    if (i < 0) return null;
    const [it] = this.data.watched.splice(i, 1);
    this._save();
    return it;
  }

  // ---------- Показанное ----------
  shownCount() { return this.data.shown.movie.length + this.data.shown.tv.length; }
  resetShown() { this.data.shown = { movie: [], tv: [] }; this._save(); }
  _remember(type, items) {
    const ids = new Set(this.data.shown[type]);
    for (const it of items) ids.delete(it.id);
    this.data.shown[type] = [...items.map((it) => it.id), ...ids].slice(0, KEEP_SHOWN);
  }

  // ---------- Подборка ----------
  _constraints(type, f) {
    const today = this.now();
    let from = f.yearFrom ? `${f.yearFrom}-01-01` : '';
    let to = f.yearTo ? `${f.yearTo}-12-31` : '';
    if (!to || to > isoDay(today)) to = isoDay(today); // ещё не вышедшее не предлагаем
    if (f.category === 'new') {
      const recent = isoDay(new Date(today.getTime() - 180 * 864e5));
      if (!from || from < recent) from = recent;
    }
    if (from && from > to) return { empty: 'Новинки не попадают в выбранные годы.' };
    const genres = [...new Set(f.genres.flatMap((g) => GENRE[g].imdb))];
    const votes = (this.votes || { popular: { movie: 5000, tv: 3000 }, top: { movie: 50000, tv: 20000 }, new: { movie: 300, tv: 200 } })[f.category][type];
    const c = {
      titleTypeConstraint: { anyTitleTypeIds: TITLE_TYPES[type] },
      releaseDateConstraint: { releaseDateRange: from ? { start: from, end: to } : { end: to } },
      userRatingsConstraint: { ratingsCountRange: { min: votes } }
    };
    const exclude = type === 'tv' ? TV_SKIP.filter((g) => !genres.includes(g)) : [];
    // дорамы: без аниме и мультфильмов (японская анимация на IMDb — тоже «сериалы из Японии»), если жанр не выбран явно
    if (Array.isArray(f.countries) && f.countries.length && !genres.includes('Animation')) exclude.push('Animation');
    // дорамы: только эти страны производства (IMDb: originCountryConstraint.anyPrimaryCountries)
    if (Array.isArray(f.countries) && f.countries.length) c.originCountryConstraint = { anyPrimaryCountries: f.countries };
    if (genres.length || exclude.length) c.genreConstraint = { ...(genres.length ? { anyGenreIds: genres } : {}), ...(exclude.length ? { excludeGenreIds: exclude } : {}) };
    return { constraints: c, sort: f.category === 'top' ? { sortBy: 'USER_RATING', sortOrder: 'DESC' } : { sortBy: 'POPULARITY', sortOrder: 'ASC' } };
  }

  async _section(type, f) {
    const sec = { type, title: this.names[type], items: [], note: '' };
    const pr = this._constraints(type, f);
    if (pr.empty) { sec.note = pr.empty; return sec; }
    const exclude = new Set([...this.data.watching, ...this.data.watched].map((w) => w.id)); // смотрю и просмотрено — не предлагаем
    const noAnime = Array.isArray(f.countries) && f.countries.length && !f.genres.includes('animation');
    const shown = new Set(f.skipShown ? this.data.shown[type] : []);
    const picked = [];
    let after = null, skippedShown = 0, seen = 0;
    for (let n = 0; n < MAX_PAGES && picked.length < f.count; n++) {
      const d = await this._imdb(Q_SEARCH, { first: PAGE, after, sort: pr.sort, constraints: pr.constraints });
      const conn = d.advancedTitleSearch || {};
      let page = (conn.edges || []).map((e) => e && e.node && e.node.title).filter((t) => t && isImdbId(t.id));
      // без «не повторять» — каждый раз другая часть первой страницы, чтобы выдача менялась
      if (!f.skipShown && n === 0 && page.length > f.count) page = page.filter(() => Math.random() < Math.max(0.35, (f.count * 1.6) / page.length));
      for (const t of page) {
        seen++;
        // вторая проверка: аниме в дорамы не попадает, даже если IMDb не учёл исключение жанра
        if (noAnime && ((t.titleGenres && t.titleGenres.genres) || []).some((g) => g && g.genre && g.genre.text === 'Animation')) continue;
        if (!t.primaryImage || !t.primaryImage.url || exclude.has(t.id) || picked.some((x) => x.id === t.id)) continue;
        if (shown.has(t.id)) { skippedShown++; continue; }
        picked.push(t);
        if (picked.length >= f.count) break;
      }
      if (!conn.pageInfo || !conn.pageInfo.hasNextPage || !conn.pageInfo.endCursor) break;
      after = conn.pageInfo.endCursor;
    }
    sec.items = await this._withRu(picked);
    if (!sec.items.length) {
      sec.note = skippedShown ? 'Всё подходящее уже показывал — сбросьте «Показанное» в настройках или поменяйте фильтры.' : seen ? 'Ничего нового по этим фильтрам.' : 'Ничего не нашлось по этим фильтрам.';
    }
    return sec;
  }

  // filters — из настроек (можно переопределить голосом). Возвращает всё для карточки в чате.
  async suggest(filters) {
    const f = this.normalize(filters, this.now());
    const types = [f.movies && 'movie', f.tv && 'tv'].filter(Boolean);
    if (!types.length) throw new Error('В подборке выключены и фильмы, и сериалы — включите хотя бы одно.');
    const sections = [];
    for (const t of types) sections.push(await this._section(t, f));
    for (const s of sections) if (s.items.length) this._remember(s.type, s.items);
    this._save();
    return { filters: filtersText(f), watching: this.watchingByType(), sections };
  }
}

module.exports = { WatchFinder, GENRES, CATEGORIES, COUNTS, DEFAULTS, DORAMA_COUNTRIES, DORAMA_DEFAULTS, DORAMA_VOTES, normDorama, normFilters, filtersText, toItem, smallPoster };
