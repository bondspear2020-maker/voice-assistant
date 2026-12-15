'use strict';
// Спорт на YouTube (модуль YouTube): выбираете виды спорта — получаете дайджест свежих видео карточками
// (как «Что посмотреть?») и напоминание, когда по выбранному виду спорта выходит новое популярное видео.
// Без ключа API: страница поиска YouTube с фильтром «загружено сегодня / за неделю, по просмотрам» (как предложения).
const fs = require('fs');
const { parseSearch, LANG } = require('./suggest');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
// sp: сортировка по просмотрам (CAM) + дата загрузки (2 — сегодня, 3 — неделя) + только видео
const SP = { day: 'CAMSBAgCEAE=', week: 'CAMSBAgDEAE=' };
const POLL_MS = 60 * 60 * 1000; // проверка новых видео раз в час
const FIRST_POLL_MS = 3 * 60 * 1000;
const KEEP_SEEN = 400;
const DAILY_PER_SPORT = 3; // не больше трёх напоминаний в день по одному виду спорта
const DIGEST_PER_SPORT = 8;

// Виды спорта и поисковые запросы на каждом языке (обзоры и лучшие моменты)
const SPORTS = [
  { id: 'football', label: 'Футбол', emoji: '⚽', q: { ru: 'футбол обзор матча', uk: 'футбол огляд матчу', en: 'football highlights' } },
  { id: 'boxing', label: 'Бокс', emoji: '🥊', q: { ru: 'бокс бой', uk: 'бокс бій', en: 'boxing fight highlights' } },
  { id: 'mma', label: 'ММА / UFC', emoji: '🤼', q: { ru: 'UFC бой', uk: 'UFC бій', en: 'UFC highlights' } },
  { id: 'tennis', label: 'Теннис', emoji: '🎾', q: { ru: 'теннис обзор матча', uk: 'теніс огляд', en: 'tennis highlights' } },
  { id: 'f1', label: 'Формула-1', emoji: '🏎', q: { ru: 'Формула 1 гонка обзор', uk: 'Формула 1 огляд гонки', en: 'F1 race highlights' } },
  { id: 'basketball', label: 'Баскетбол', emoji: '🏀', q: { ru: 'NBA обзор матча', uk: 'NBA огляд', en: 'NBA highlights' } },
  { id: 'hockey', label: 'Хоккей', emoji: '🏒', q: { ru: 'хоккей обзор матча', uk: 'хокей огляд', en: 'NHL highlights' } },
  { id: 'biathlon', label: 'Биатлон', emoji: '🎿', q: { ru: 'биатлон гонка обзор', uk: 'біатлон огляд', en: 'biathlon highlights' } },
  { id: 'volleyball', label: 'Волейбол', emoji: '🏐', q: { ru: 'волейбол обзор матча', uk: 'волейбол огляд', en: 'volleyball highlights' } },
  { id: 'esports', label: 'Киберспорт', emoji: '🎮', q: { ru: 'киберспорт CS2 матч', uk: 'кіберспорт CS2', en: 'CS2 highlights' } },
  { id: 'chess', label: 'Шахматы', emoji: '♟', q: { ru: 'шахматы партия разбор', uk: 'шахи партія', en: 'chess game analysis' } }
];
const SPORT_LANGS = ['ru', 'uk', 'en'];
const MIN_VIEWS = [1000, 5000, 20000, 100000];

function normSport(c = {}) {
  const ids = new Set(SPORTS.map((s) => s.id));
  const mv = Number(c.minViews);
  return {
    sports: [...new Set(Array.isArray(c.sports) ? c.sports : [])].filter((s) => ids.has(s)),
    lang: SPORT_LANGS.includes(c.lang) ? c.lang : 'ru',
    notify: c.notify !== false,
    minViews: MIN_VIEWS.includes(mv) ? mv : 5000
  };
}

const sportById = (id) => SPORTS.find((s) => s.id === id);

// «что нового по футболу» → 'football'; «спорт» → null (все выбранные)
const WORDS = [
  ['football', /футбол|футбик|апл|ла лиг|лиг[аи] чемпион|champions/],
  ['boxing', /бокс|усик|ломаченко/],
  ['mma', /\bmma\b|мма|ufc|юфс|бо[иё] без правил/],
  ['tennis', /теннис|теніс/],
  ['f1', /формул|\bf1\b|ф1/],
  ['basketball', /баскетбол|\bnba\b|нба/],
  ['hockey', /хокке|хокей|\bnhl\b|нхл/],
  ['biathlon', /биатлон|біатлон/],
  ['volleyball', /волейбол/],
  ['esports', /киберспорт|кіберспорт|\bcs2?\b|дота|dota/],
  ['chess', /шахмат|шахи/]
];
function sportFromText(text) {
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е');
  for (const [id, re] of WORDS) if (re.test(t)) return id;
  return null;
}

// Голосом: «что нового в спорте», «спортивный дайджест», «покажи футбол», «что по боксу на ютубе»
function parseSportCmd(text) {
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е').replace(/[?!.,]/g, ' ').trim();
  if (t.split(/\s+/).length > 8) return null;
  const id = sportFromText(t);
  const general = /(^|\s)спорт/.test(t); // \b в JS не работает с кириллицей
  if (!id && !general) return null;
  const ask = /(что нового|что по|что там|что есть|новости|дайджест|обзор|покажи|подборк|свеж|видео|ютуб|youtube)/.test(t) || /^спорт\w*\s*$/.test(t);
  if (!ask) return null;
  return { sport: id };
}

const thumb = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

class SportWatcher {
  constructor(file, { fetchImpl, getConfig = () => normSport(), notify = () => {}, now = () => Date.now() } = {}) {
    this.file = file;
    this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.getConfig = getConfig;
    this.notify = notify;
    this.now = now;
    this.timer = null;
    this.first = null;
    this.state = this._load();
  }

  _load() {
    try { const s = JSON.parse(fs.readFileSync(this.file, 'utf8')); return { seen: s.seen || {}, sent: s.sent || {}, primed: s.primed || {} }; } catch (_) { return { seen: {}, sent: {}, primed: {} }; }
  }
  _save() { try { fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2)); } catch (_) {} }

  async search(sportId, lang, period = 'day') {
    const s = sportById(sportId);
    if (!s) throw new Error('Неизвестный вид спорта: ' + sportId);
    const L = LANG[lang] || LANG.ru;
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(s.q[lang] || s.q.ru)}&sp=${encodeURIComponent(SP[period] || SP.day)}&hl=${L.hl}&gl=${L.gl}`;
    let res;
    try {
      res = await this.fetch(url, { headers: { 'user-agent': UA, 'accept-language': `${L.hl},en;q=0.6`, cookie: 'SOCS=CAI; CONSENT=YES+1' }, signal: AbortSignal.timeout(20000) });
    } catch (e) {
      throw new Error('Нет связи с YouTube: ' + (e.cause && e.cause.code ? e.cause.code : e.message));
    }
    if (!res.ok) throw new Error(`YouTube ответил ${res.status}`);
    // без Shorts и трансляций (длина 0) — только полноценные видео; одно видео на канал
    const out = [], channels = new Set();
    for (const v of parseSearch(await res.text())) {
      if (!v.id || v.length < 60 || channels.has(v.channelId || v.channel)) continue;
      channels.add(v.channelId || v.channel);
      out.push({ ...v, thumb: thumb(v.id), sport: s.id });
    }
    return out.sort((a, b) => b.views - a.views);
  }

  // Дайджест: по каждому выбранному виду спорта — самое популярное за сегодня (если мало — за неделю)
  async digest(only) {
    const cfg = this.getConfig();
    const ids = only ? [only] : cfg.sports;
    if (!ids.length) throw new Error('Виды спорта не выбраны: Модули → YouTube → «Спорт».');
    const sections = [];
    for (const id of ids) {
      const s = sportById(id);
      let items = [], note = '';
      try {
        items = await this.search(id, cfg.lang, 'day');
        if (items.length < 3) {
          const week = await this.search(id, cfg.lang, 'week');
          const have = new Set(items.map((v) => v.id));
          items = items.concat(week.filter((v) => !have.has(v.id)));
          if (items.length) note = 'За сегодня мало видео — добавлены популярные за неделю.';
        }
      } catch (e) { note = e.message; }
      sections.push({ id, title: `${s.emoji} ${s.label}`, items: items.slice(0, DIGEST_PER_SPORT), note: items.length ? note : note || 'Свежих видео не нашлось.' });
    }
    return { sections, lang: cfg.lang };
  }

  start() {
    this.stop();
    this.first = setTimeout(() => this.check().catch(() => {}), FIRST_POLL_MS);
    this.timer = setInterval(() => this.check().catch(() => {}), POLL_MS);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = this.first = null;
  }

  // Новые популярные видео за сегодня. Первая проверка вида спорта ничего не объявляет — только запоминает.
  async check() {
    const cfg = this.getConfig();
    if (!cfg.notify || !cfg.sports.length) return [];
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const found = [];
    for (const id of cfg.sports) {
      let list;
      try { list = await this.search(id, cfg.lang, 'day'); } catch (_) { continue; }
      const seen = new Set(this.state.seen[id] || []);
      const primed = this.state.primed[id];
      const sent = this.state.sent[id] && this.state.sent[id].day === day ? this.state.sent[id] : { day, n: 0 };
      const fresh = list.filter((v) => !seen.has(v.id) && v.views >= cfg.minViews);
      if (primed && fresh.length && sent.n < DAILY_PER_SPORT) {
        const v = fresh[0]; // одно, самое популярное — без лавины уведомлений
        sent.n += 1;
        found.push(v);
        this.notify({ sport: sportById(id), video: v });
      }
      for (const v of list) seen.add(v.id);
      this.state.seen[id] = [...seen].slice(-KEEP_SEEN);
      this.state.primed[id] = true;
      this.state.sent[id] = sent;
    }
    this._save();
    return found;
  }
}

module.exports = { SPORTS, SPORT_LANGS, MIN_VIEWS, normSport, sportById, sportFromText, parseSportCmd, SportWatcher, SP };
