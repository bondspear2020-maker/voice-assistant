'use strict';
// Спорт на YouTube (модуль YouTube): выбираете виды спорта — получаете дайджест свежих видео карточками
// (как «Что посмотреть?») и напоминание, когда по выбранному виду спорта выходит новое популярное видео.
// Без ключа API: страница поиска YouTube с фильтром «загружено сегодня / за неделю, по просмотрам» (как предложения).
const fs = require('fs');
const { parseSearch, LANG } = require('./suggest');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
// sp: сортировка по просмотрам (CAM) + дата загрузки (2 — сегодня, 3 — неделя) + только видео + длинные (больше 20 минут)
const SP = { day: 'CAMSBggCEAEYAg==', week: 'CAMSBggDEAEYAg==' };
const POLL_MS = 60 * 60 * 1000; // проверка новых видео раз в час
const FIRST_POLL_MS = 3 * 60 * 1000;
const KEEP_SEEN = 400;
const DAILY_PER_SPORT = 3; // не больше трёх напоминаний в день по одному виду спорта
const DIGEST_PER_SPORT = 8;
// Бережно к YouTube: при множестве видов спорта частые запросы подряд он обрывает («fetch failed»).
const CONCURRENCY = 2; // не больше двух запросов одновременно
const GAP_MS = 400; // пауза между запросами одного потока
const RETRY_MS = 2500; // повтор после обрыва
const CACHE_MS = 30 * 60 * 1000; // результаты поиска помним полчаса
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Выполнить задачи пулом по n штук
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// Виды спорта: [id, группа, эмодзи, название ru, uk, en, корень для голоса (регэксп), свой запрос {ru, uk, en}]
// Запрос по умолчанию: «<название> обзор» / «<назва> огляд» / «<name> highlights».
const GROUPS = [
  { id: 'summer', label: 'Летние' },
  { id: 'winter', label: 'Зимние' },
  { id: 'all', label: 'Круглый год' }
];
const RAW = [
  // летние
  ['football', 'summer', '⚽', 'Футбол', 'Футбол', 'Football', 'футбол|футбик|\\bапл\\b|ла лиг|лиг[аи] чемпион', { ru: 'футбол обзор матча', uk: 'футбол огляд матчу', en: 'football highlights' }],
  ['basketball', 'summer', '🏀', 'Баскетбол', 'Баскетбол', 'Basketball', 'баскетбол|\\bnba\\b|нба', { ru: 'баскетбол NBA обзор', uk: 'баскетбол огляд', en: 'NBA highlights' }],
  ['volleyball', 'summer', '🏐', 'Волейбол', 'Волейбол', 'Volleyball', 'волейбол(?! пляж)'],
  ['beachvolley', 'summer', '🏖', 'Пляжный волейбол', 'Пляжний волейбол', 'Beach volleyball', 'пляжн\\S* волейбол'],
  ['tennis', 'summer', '🎾', 'Теннис', 'Теніс', 'Tennis', '(?<!настольн\\S* )теннис|(?<!настільн\\S* )теніс'],
  ['tabletennis', 'summer', '🏓', 'Настольный теннис', 'Настільний теніс', 'Table tennis', 'настольн\\S* теннис|настільн\\S* теніс|пинг.?понг'],
  ['badminton', 'summer', '🏸', 'Бадминтон', 'Бадмінтон', 'Badminton', 'бадминтон|бадмінтон'],
  ['handball', 'summer', '🤾', 'Гандбол', 'Гандбол', 'Handball', 'гандбол'],
  ['waterpolo', 'summer', '🤽', 'Водное поло', 'Водне поло', 'Water polo', 'водн\\S* поло'],
  ['baseball', 'summer', '⚾', 'Бейсбол', 'Бейсбол', 'Baseball', 'бейсбол|\\bmlb\\b'],
  ['amfootball', 'summer', '🏈', 'Американский футбол', 'Американський футбол', 'American football', 'американск\\S* футбол|американськ\\S* футбол|\\bnfl\\b|нфл', { ru: 'NFL обзор', uk: 'NFL огляд', en: 'NFL highlights' }],
  ['rugby', 'summer', '🏉', 'Регби', 'Регбі', 'Rugby', 'регби|регбі'],
  ['cricket', 'summer', '🏏', 'Крикет', 'Крикет', 'Cricket', 'крикет'],
  ['golf', 'summer', '⛳', 'Гольф', 'Гольф', 'Golf', 'гольф'],
  ['athletics', 'summer', '🏃', 'Лёгкая атлетика', 'Легка атлетика', 'Athletics', 'л[её]гк\\S* атлетик|легк\\S* атлетик'],
  ['swimming', 'summer', '🏊', 'Плавание', 'Плавання', 'Swimming', 'плавани|плавання'],
  ['diving', 'summer', '🤿', 'Прыжки в воду', 'Стрибки у воду', 'Diving', 'прыжк\\S* в воду|стрибк\\S* у воду'],
  ['gymnastics', 'summer', '🤸', 'Гимнастика', 'Гімнастика', 'Gymnastics', 'гимнастик|гімнастик'],
  ['weightlifting', 'summer', '🏋', 'Тяжёлая атлетика', 'Важка атлетика', 'Weightlifting', 'тяж[её]л\\S* атлетик|важк\\S* атлетик'],
  ['cycling', 'summer', '🚴', 'Велоспорт', 'Велоспорт', 'Cycling', 'велоспорт|велогонк|тур де франс'],
  ['rowing', 'summer', '🚣', 'Гребля', 'Веслування', 'Rowing', 'гребл|веслуван|каноэ|байдарк'],
  ['sailing', 'summer', '⛵', 'Парусный спорт', 'Вітрильний спорт', 'Sailing', 'парусн|вітрильн|регат'],
  ['surfing', 'summer', '🏄', 'Сёрфинг', 'Серфінг', 'Surfing', 'с[её]рфинг|серфінг'],
  ['skateboarding', 'summer', '🛹', 'Скейтбординг', 'Скейтбординг', 'Skateboarding', 'скейт'],
  ['climbing', 'summer', '🧗', 'Скалолазание', 'Скелелазіння', 'Climbing', 'скалолаз|скелелаз'],
  ['triathlon', 'summer', '🏊', 'Триатлон', 'Тріатлон', 'Triathlon', 'триатлон|тріатлон'],
  ['equestrian', 'summer', '🏇', 'Конный спорт', 'Кінний спорт', 'Equestrian', 'конн\\S* спорт|кінн\\S* спорт|скачк'],
  ['fencing', 'summer', '🤺', 'Фехтование', 'Фехтування', 'Fencing', 'фехтов|фехтуван'],
  ['archery', 'summer', '🏹', 'Стрельба из лука', 'Стрільба з лука', 'Archery', 'стрельб\\S* из лука|стрільб\\S* з лука'],
  ['shooting', 'summer', '🎯', 'Пулевая стрельба', 'Кульова стрільба', 'Shooting sport', 'пулев\\S* стрельб|кульов\\S* стрільб'],
  // зимние
  ['hockey', 'winter', '🏒', 'Хоккей', 'Хокей', 'Ice hockey', 'хокке|хокей|\\bnhl\\b|нхл|\\bкхл\\b', { ru: 'хоккей обзор матча', uk: 'хокей огляд матчу', en: 'NHL highlights' }],
  ['biathlon', 'winter', '🎯', 'Биатлон', 'Біатлон', 'Biathlon', 'биатлон|біатлон'],
  ['crosscountry', 'winter', '🎿', 'Лыжные гонки', 'Лижні перегони', 'Cross-country skiing', 'лыжн\\S* гонк|лижн\\S* перегон'],
  ['alpine', 'winter', '⛷', 'Горные лыжи', 'Гірські лижі', 'Alpine skiing', 'горн\\S* лыж|гірськ\\S* лиж|слалом'],
  ['skijumping', 'winter', '🎿', 'Прыжки с трамплина', 'Стрибки з трампліна', 'Ski jumping', 'трамплин|трамплін'],
  ['snowboard', 'winter', '🏂', 'Сноуборд', 'Сноуборд', 'Snowboarding', 'сноуборд'],
  ['freestyleski', 'winter', '⛷', 'Фристайл', 'Фрістайл', 'Freestyle skiing', 'фристайл|фрістайл'],
  ['figureskating', 'winter', '⛸', 'Фигурное катание', 'Фігурне катання', 'Figure skating', 'фигурн\\S* катани|фігурн\\S* катанн'],
  ['speedskating', 'winter', '⛸', 'Конькобежный спорт', 'Ковзанярський спорт', 'Speed skating', 'конькобеж|ковзаняр'],
  ['shorttrack', 'winter', '⛸', 'Шорт-трек', 'Шорт-трек', 'Short track', 'шорт.?трек'],
  ['curling', 'winter', '🥌', 'Кёрлинг', 'Керлінг', 'Curling', 'к[её]рлинг|керлінг'],
  ['bobsleigh', 'winter', '🛷', 'Бобслей и санный спорт', 'Бобслей і санний спорт', 'Bobsleigh and luge', 'бобсле|санн\\S* спорт|скелетон'],
  // круглый год
  ['boxing', 'all', '🥊', 'Бокс', 'Бокс', 'Boxing', '(?<!кик)бокс|усик|ломаченко', { ru: 'бокс бой', uk: 'бокс бій', en: 'boxing fight highlights' }],
  ['mma', 'all', '🤼', 'ММА / UFC', 'ММА / UFC', 'MMA / UFC', '\\bmma\\b|мма|ufc|юфс|бо[иё] без правил', { ru: 'UFC бой', uk: 'UFC бій', en: 'UFC highlights' }],
  ['kickboxing', 'all', '🥊', 'Кикбоксинг', 'Кікбоксинг', 'Kickboxing', 'кикбокс|кікбокс'],
  ['wrestling', 'all', '🤼', 'Борьба', 'Боротьба', 'Wrestling', 'борьб|боротьб'],
  ['judo', 'all', '🥋', 'Дзюдо и самбо', 'Дзюдо і самбо', 'Judo', 'дзюдо|самбо'],
  ['taekwondo', 'all', '🥋', 'Тхэквондо и карате', 'Тхеквондо і карате', 'Taekwondo and karate', 'тхэквондо|тхеквондо|карате'],
  ['f1', 'all', '🏎', 'Формула-1', 'Формула-1', 'Formula 1', 'формул|\\bf1\\b|ф1', { ru: 'Формула 1 гонка обзор', uk: 'Формула 1 огляд гонки', en: 'F1 race highlights' }],
  ['motogp', 'all', '🏍', 'MotoGP', 'MotoGP', 'MotoGP', 'moto.?gp|мотогп|мотогонк'],
  ['rally', 'all', '🚗', 'Ралли', 'Ралі', 'Rally', 'ралли|ралі|\\bwrc\\b'],
  ['darts', 'all', '🎯', 'Дартс', 'Дартс', 'Darts', 'дартс'],
  ['snooker', 'all', '🎱', 'Снукер и бильярд', 'Снукер і більярд', 'Snooker', 'снукер|бильярд|більярд'],
  ['esports', 'all', '🎮', 'Киберспорт: CS2', 'Кіберспорт: CS2', 'Esports: CS2', 'киберспорт|кіберспорт|\\bcs2?\\b|контр.?страйк', { ru: 'CS2 турнир матч', uk: 'CS2 турнір матч', en: 'CS2 highlights' }],
  ['dota', 'all', '🎮', 'Киберспорт: Dota 2', 'Кіберспорт: Dota 2', 'Esports: Dota 2', 'дот[аеуы]|dota', { ru: 'Dota 2 турнир', uk: 'Dota 2 турнір', en: 'Dota 2 highlights' }],
  ['chess', 'all', '♟', 'Шахматы', 'Шахи', 'Chess', 'шахмат|шахи', { ru: 'шахматы партия разбор', uk: 'шахи партія', en: 'chess game analysis' }],
  ['poker', 'all', '🃏', 'Покер', 'Покер', 'Poker', 'покер']
];
const SPORTS = RAW.map(([id, group, emoji, ru, uk, en, re, q]) => ({
  id, group, emoji, label: ru, names: { ru, uk, en }, re: new RegExp(re),
  q: q || { ru: `${ru} обзор`, uk: `${uk} огляд`, en: `${en} highlights` }
}));
const SPORT_LANGS = ['ru', 'uk', 'en'];
const MIN_VIEWS = [1000, 5000, 20000, 100000];
const MIN_LENGTH = [20, 30, 45, 60]; // минимальная длина видео, минуты: отсеивает нарезки и короткие ролики

function normSport(c = {}) {
  const ids = new Set(SPORTS.map((s) => s.id));
  const mv = Number(c.minViews);
  return {
    sports: [...new Set(Array.isArray(c.sports) ? c.sports : [])].filter((s) => ids.has(s)),
    lang: SPORT_LANGS.includes(c.lang) ? c.lang : 'ru',
    notify: c.notify !== false,
    minViews: MIN_VIEWS.includes(mv) ? mv : 5000,
    minLength: MIN_LENGTH.includes(Number(c.minLength)) ? Number(c.minLength) : 30
  };
}

const sportById = (id) => SPORTS.find((s) => s.id === id);

// «что нового по футболу» → 'football'; «спорт» → null (все выбранные).
// Составные названия проверяем первыми: «пляжный волейбол» раньше «волейбола», «американский футбол» раньше «футбола».
const BY_SPECIFIC = [...SPORTS].sort((a, b) => b.re.source.length - a.re.source.length);
function sportFromText(text) {
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е');
  const multi = BY_SPECIFIC.filter((s) => /\s/.test(s.names.ru) && s.re.test(t));
  if (multi.length) return multi[0].id;
  for (const s of SPORTS) if (s.re.test(t)) return s.id;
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
    this.gap = GAP_MS; this.retryMs = RETRY_MS;
    this.cache = new Map();
    this.state = this._load();
  }

  _load() {
    try { const s = JSON.parse(fs.readFileSync(this.file, 'utf8')); return { seen: s.seen || {}, sent: s.sent || {}, primed: s.primed || {} }; } catch (_) { return { seen: {}, sent: {}, primed: {} }; }
  }
  _save() { try { fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2)); } catch (_) {} }

  // С кэшем на полчаса и одним повтором при обрыве связи
  async search(sportId, lang, period = 'day', minLength = this.getConfig().minLength, { fresh = false } = {}) {
    const key = [sportId, lang, period, minLength].join('|');
    const hit = this.cache.get(key);
    if (!fresh && hit && this.now() - hit.at < CACHE_MS) return hit.list;
    let list;
    try { list = await this._search(sportId, lang, period, minLength); } catch (e) {
      if (!e.net) throw e;
      await sleep(this.retryMs);
      list = await this._search(sportId, lang, period, minLength);
    }
    this.cache.set(key, { at: this.now(), list });
    if (this.gap) await sleep(this.gap);
    return list;
  }

  async _search(sportId, lang, period, minLength) {
    const s = sportById(sportId);
    if (!s) throw new Error('Неизвестный вид спорта: ' + sportId);
    const L = LANG[lang] || LANG.ru;
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(s.q[lang] || s.q.ru)}&sp=${encodeURIComponent(SP[period] || SP.day)}&hl=${L.hl}&gl=${L.gl}`;
    let res;
    try {
      res = await this.fetch(url, { headers: { 'user-agent': UA, 'accept-language': `${L.hl},en;q=0.6`, cookie: 'SOCS=CAI; CONSENT=YES+1' }, signal: AbortSignal.timeout(20000) });
    } catch (e) {
      const err = new Error('Нет связи с YouTube: ' + (e.cause && e.cause.code ? e.cause.code : e.message));
      err.net = true;
      throw err;
    }
    if (!res.ok) { const err = new Error(`YouTube ответил ${res.status}`); err.net = res.status === 429 || res.status >= 500; throw err; }
    // только длинные видео (по умолчанию от 30 минут): без Shorts, нарезок и трансляций (длина 0); одно видео на канал
    const minSec = Math.max(60, (Number(minLength) || 30) * 60);
    const out = [], channels = new Set();
    for (const v of parseSearch(await res.text())) {
      if (!v.id || v.length < minSec || channels.has(v.channelId || v.channel)) continue;
      channels.add(v.channelId || v.channel);
      out.push({ ...v, thumb: thumb(v.id), sport: s.id });
    }
    return out.sort((a, b) => b.views - a.views);
  }

  // Дайджест: по каждому выбранному виду спорта — самое популярное за сегодня (если мало — за неделю).
  // Запросы — пулом по два, с паузами и повтором; не загрузившиеся виды спорта — одной строкой в failed.
  async digest(only) {
    const cfg = this.getConfig();
    const ids = only ? [only] : cfg.sports;
    if (!ids.length) throw new Error('Виды спорта не выбраны: Модули → YouTube → «Спорт».');
    const results = await pool(ids, CONCURRENCY, async (id) => {
      const s = sportById(id);
      let items = [], note = '', error = '';
      try {
        items = await this.search(id, cfg.lang, 'day');
        if (items.length < 3) {
          const week = await this.search(id, cfg.lang, 'week');
          const have = new Set(items.map((v) => v.id));
          items = items.concat(week.filter((v) => !have.has(v.id)));
          if (items.length) note = 'За сегодня мало видео — добавлены популярные за неделю.';
        }
      } catch (e) { error = e.message; }
      return { id, title: `${s.emoji} ${s.label}`, items: items.slice(0, DIGEST_PER_SPORT), note, error };
    });
    const failed = results.filter((r) => r.error && !r.items.length);
    const sections = results.filter((r) => !(r.error && !r.items.length)).map(({ error, ...r }) => ({ ...r, note: r.items.length ? r.note : r.note || 'Свежих длинных видео не нашлось.' }));
    return { sections, failed: failed.map((r) => r.title), failedWhy: failed.length ? failed[0].error : '', lang: cfg.lang };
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
    const lists = await pool(cfg.sports, CONCURRENCY, (id) => this.search(id, cfg.lang, 'day', cfg.minLength, { fresh: true }).catch(() => null));
    for (const [k, id] of cfg.sports.entries()) {
      const list = lists[k];
      if (!list) continue;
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

module.exports = { GROUPS, SPORTS, SPORT_LANGS, MIN_VIEWS, MIN_LENGTH, normSport, sportById, sportFromText, parseSportCmd, SportWatcher, SP };
