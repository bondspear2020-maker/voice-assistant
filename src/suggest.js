// Предложения от помощника: сам находит популярное и предлагает посмотреть.
// Источники: YouTube (без ключа API: страница поиска с фильтром «за неделю, по просмотрам») и Twitch (официальный Helix API:
// нужны Client ID и Secret приложения с dev.twitch.tv — трансляции, идущие сейчас, по зрителям).
// Категорию выбирает помощник (дешёвый Claude, если есть ключ; иначе — по кругу), учитывая каналы,
// за которыми пользователь уже следит (это и есть «что мне нравится»). Важно разнообразие:
// каждый канал предлагаем только один раз (список показанных каналов хранится всегда), каналы из слежения не предлагаем.
const fs = require('fs');

const API_URL = process.env.VA_API_URL || 'https://api.anthropic.com/v1/messages';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const SP_WEEK_BY_VIEWS = 'CAMSBAgDEAE='; // сортировка по просмотрам + загружено за неделю + только видео
const KEEP_HISTORY = 100;
const MIN_VIEWS = 20000;
const DAILY_LIMIT_DEFAULT = 10;

// Частота самостоятельных предложений: случайный интервал, минуты.
const FREQ = {
  hourly: [50, 80],
  few: [140, 220], // раз в 2–3 часа
  daily: [300, 420] // пару раз в день
};

// Языки видео: можно выбрать несколько — для каждого предложения берётся один из них по очереди.
const LANG = {
  ru: { hl: 'ru', gl: 'UA', name: 'русском', label: 'Русский' },
  uk: { hl: 'uk', gl: 'UA', name: 'украинском', label: 'Українська' },
  en: { hl: 'en', gl: 'US', name: 'английском', label: 'English' },
  de: { hl: 'de', gl: 'DE', name: 'немецком', label: 'Deutsch' },
  pl: { hl: 'pl', gl: 'PL', name: 'польском', label: 'Polski' },
  fr: { hl: 'fr', gl: 'FR', name: 'французском', label: 'Français' },
  es: { hl: 'es', gl: 'ES', name: 'испанском', label: 'Español' },
  it: { hl: 'it', gl: 'IT', name: 'итальянском', label: 'Italiano' },
  pt: { hl: 'pt', gl: 'BR', name: 'португальском', label: 'Português' },
  tr: { hl: 'tr', gl: 'TR', name: 'турецком', label: 'Türkçe' },
  ja: { hl: 'ja', gl: 'JP', name: 'японском', label: '日本語' },
  ko: { hl: 'ko', gl: 'KR', name: 'корейском', label: '한국어' }
};
const normLangs = (v) => {
  const arr = (Array.isArray(v) ? v : [v]).filter((x) => LANG[x]);
  return arr.length ? [...new Set(arr)] : ['ru'];
};

// list.txt — неинтересные каналы. Строка: ссылка на канал, @handle, ID (UC…) или точное название. # — комментарий.
function parseBlocklist(text) {
  const ids = new Set(); const handles = new Set(); const names = new Set();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const id = line.match(/UC[\w-]{22}/);
    const h = line.match(/@[\w.\-]+/);
    if (id) ids.add(id[0]);
    if (h) handles.add(h[0].toLowerCase());
    if (!id && !h) names.add(line.toLowerCase());
  }
  return { ids, handles, names, size: ids.size + handles.size + names.size };
}
const isBlocked = (v, b) => !!b && (b.ids.has(v.channelId) || (v.handle && b.handles.has(v.handle.toLowerCase())) || b.names.has(String(v.channel).toLowerCase()));

// Встроенные категории: [id, ru, uk, en] — запасной вариант, когда Claude недоступен.
const CATEGORIES = [
  ['tech', 'технологии обзор', 'технології огляд', 'tech review'],
  ['science', 'наука', 'наука', 'science explained'],
  ['games', 'игры', 'ігри', 'gaming'],
  ['music', 'музыка клип', 'музика кліп', 'music video'],
  ['humor', 'юмор', 'гумор', 'comedy'],
  ['movies', 'фильмы обзор', 'фільми огляд', 'movie review'],
  ['cars', 'авто обзор', 'авто огляд', 'car review'],
  ['sport', 'спорт', 'спорт', 'sports highlights'],
  ['travel', 'путешествия', 'подорожі', 'travel vlog'],
  ['food', 'кулинария рецепт', 'кулінарія рецепт', 'cooking'],
  ['programming', 'программирование', 'програмування', 'programming'],
  ['ai', 'нейросети ИИ', 'штучний інтелект', 'AI news'],
  ['business', 'бизнес', 'бізнес', 'business'],
  ['history', 'история', 'історія', 'history documentary'],
  ['diy', 'своими руками', 'своїми руками', 'DIY']
];

const PICK_SYSTEM =
  'Ты выбираешь, что предложить владельцу посмотреть на YouTube. Верни ТОЛЬКО JSON {"category":"…","query":"…"} без пояснений. ' +
  'category — короткое название темы по-русски (1–3 слова). query — поисковый запрос для YouTube (2–4 слова) на нужном языке. ' +
  'Учитывай вкусы владельца по его каналам, но чередуй: примерно в половине случаев — тема рядом с его интересами, иначе — другая популярная тема. ' +
  'Не повторяй недавние темы.';

// ---------- разбор страницы поиска ----------
function extractInitialData(html) {
  const t = String(html);
  const m = t.match(/(?:var ytInitialData|window\["ytInitialData"\])\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch (_) { return null; }
}

function textOf(x) {
  if (!x) return '';
  if (typeof x.simpleText === 'string') return x.simpleText;
  if (Array.isArray(x.runs)) return x.runs.map((r) => r.text || '').join('');
  return '';
}

// «1 234 567 просмотров», «1,2 млн просмотров», «12K views» → число
function parseViews(s) {
  const t = String(s || '').toLowerCase().replace(/ | /g, ' ');
  if (!t) return 0;
  const m = t.match(/([\d][\d\s.,]*)\s*(млн|млрд|тыс|тис|k|m|b)?/);
  if (!m) return 0;
  const mult = { 'тыс': 1e3, 'тис': 1e3, k: 1e3, 'млн': 1e6, m: 1e6, 'млрд': 1e9, b: 1e9 }[m[2]] || 1;
  let num = m[1].trim();
  num = mult === 1 ? num.replace(/[\s.,]/g, '') : num.replace(/\s/g, '').replace(',', '.');
  const v = parseFloat(num);
  return Number.isFinite(v) ? Math.round(v * mult) : 0;
}

// «1:02:03» / «12:34» → секунды
function parseLength(s) {
  const p = String(s || '').trim().split(':').map(Number);
  if (!p.length || p.some((x) => !Number.isFinite(x))) return 0;
  return p.reduce((a, b) => a * 60 + b, 0);
}

function collectVideoRenderers(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const x of node) collectVideoRenderers(x, out); return out; }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'videoRenderer' && v && v.videoId) out.push(v);
    else if (v && typeof v === 'object') collectVideoRenderers(v, out);
  }
  return out;
}

function parseSearch(html) {
  const data = extractInitialData(html);
  if (!data) return [];
  const out = [];
  for (const r of collectVideoRenderers(data)) {
    const owner = (r.ownerText && r.ownerText.runs && r.ownerText.runs[0]) || (r.longBylineText && r.longBylineText.runs && r.longBylineText.runs[0]) || {};
    const browse = owner.navigationEndpoint && owner.navigationEndpoint.browseEndpoint;
    const base = (browse && browse.canonicalBaseUrl) || '';
    const badges = JSON.stringify(r.ownerBadges || []);
    const length = parseLength(textOf(r.lengthText));
    out.push({
      id: r.videoId,
      title: textOf(r.title),
      channel: owner.text || '',
      channelId: (browse && browse.browseId) || '',
      handle: (base.match(/@[^/?#]+/) || [''])[0],
      views: parseViews(textOf(r.viewCountText)),
      length, // 0 — трансляция или нет данных
      published: textOf(r.publishedTimeText),
      verified: /VERIFIED|ARTIST/.test(badges),
      url: `https://www.youtube.com/watch?v=${r.videoId}`
    });
  }
  return out;
}

const searchUrl = (query, lang) => {
  const L = LANG[lang] || LANG.ru;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=${encodeURIComponent(SP_WEEK_BY_VIEWS)}&hl=${L.hl}&gl=${L.gl}`;
};

// Выбор из найденного: популярное, не Shorts, новые каналы. Немного случайности среди лучших — для разнообразия.
function chooseVideo(list, { skipShorts = true, excludeChannels = new Set(), excludeVideos = new Set(), blocked = null, minViews = MIN_VIEWS, rnd = Math.random } = {}) {
  const ok = list.filter((v) => v.channelId && v.title && !excludeChannels.has(v.channelId) && !excludeVideos.has(v.id) && !isBlocked(v, blocked) &&
    v.length > 0 && (!skipShorts || v.length > 61) && v.views >= minViews);
  if (!ok.length) return null;
  const score = (v) => Math.log10(v.views + 1) + (v.verified ? 0.6 : 0);
  ok.sort((a, b) => score(b) - score(a));
  const top = ok.slice(0, 5);
  return top[Math.floor(rnd() * top.length)];
}

// Выбор трансляции Twitch: из тех, что идут сейчас, новые каналы, немного случайности среди лучших по зрителям.
function chooseStream(list, { excludeChannels = new Set(), excludeVideos = new Set(), blocked = null, minViewers = 20, rnd = Math.random } = {}) {
  const ok = list.filter((v) => v.user_id && v.user_login && v.type === 'live' && v.viewer_count >= minViewers &&
    !excludeChannels.has('tw:' + v.user_id) && !excludeVideos.has('tw:' + v.id) &&
    !isBlocked({ channelId: 'tw:' + v.user_id, handle: '@' + v.user_login, channel: v.user_name }, blocked));
  if (!ok.length) return null;
  ok.sort((a, b) => b.viewer_count - a.viewer_count);
  const top = ok.slice(0, 5);
  return top[Math.floor(rnd() * top.length)];
}

class Suggester {
  // opts: file, getConfig() -> {on, freq, quietFrom, quietTo, yt, tw, lang, skipShorts}, canTalk(), apiKey(), model,
  //       twitchAuth() -> {id, secret}, tracked() -> [{id, name}] каналы из слежения, onSuggest(item), onUsage(u), log(msg), fetchImpl
  constructor(opts) {
    this.o = opts;
    this.fetch = opts.fetchImpl || ((...a) => fetch(...a));
    this.timer = null;
    this.nextAt = 0;
    this.busy = null;
    this.state = this._load();
  }

  _load() {
    try {
      const j = JSON.parse(fs.readFileSync(this.o.file, 'utf8'));
      const history = Array.isArray(j.history) ? j.history : [];
      const channels = j.channels && typeof j.channels === 'object' ? j.channels : {};
      for (const h of history) if (h.channelId && !channels[h.channelId]) channels[h.channelId] = { name: h.channel, at: h.at }; // из старых версий
      return { history, channels };
    } catch (_) { return { history: [], channels: {} }; }
  }

  _save() {
    try { fs.writeFileSync(this.o.file, JSON.stringify(this.state, null, 2)); } catch (_) {}
  }

  history() { return this.state.history.slice().reverse(); }

  // Каналы, которые уже предлагали (больше не предлагаем).
  shownCount() { return Object.keys(this.state.channels).length; }

  resetChannels() { this.state.channels = {}; this._save(); }

  // Сколько предложений уже было сегодня (и самостоятельных, и по просьбе).
  countToday(d = new Date()) {
    const day = d.toDateString();
    return this.state.history.filter((h) => new Date(h.at).toDateString() === day).length;
  }

  limit(cfg = this.o.getConfig()) {
    const n = parseInt(cfg.dailyLimit, 10);
    return Number.isFinite(n) && n > 0 ? Math.min(n, 100) : DAILY_LIMIT_DEFAULT;
  }

  start() { this.schedule(); }

  stop() { clearTimeout(this.timer); this.timer = null; this.nextAt = 0; }

  schedule(minutes) {
    clearTimeout(this.timer);
    this.timer = null; this.nextAt = 0;
    const cfg = this.o.getConfig();
    if (!cfg.on || !(cfg.yt || cfg.tw)) return;
    const [a, b] = FREQ[cfg.freq] || FREQ.few;
    const min = minutes || a + Math.random() * (b - a);
    this.nextAt = Date.now() + min * 60000;
    this.timer = setTimeout(() => this.fire(), min * 60000);
  }

  quiet(cfg, d = new Date()) {
    const toMin = (t) => { const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : null; };
    const f = toMin(cfg.quietFrom); const t = toMin(cfg.quietTo);
    if (f == null || t == null || f === t) return false;
    const n = d.getHours() * 60 + d.getMinutes();
    return f < t ? n >= f && n < t : n >= f || n < t;
  }

  async fire() {
    const cfg = this.o.getConfig();
    if (!cfg.on || !(cfg.yt || cfg.tw)) return;
    if (this.countToday() >= this.limit(cfg)) { // лимит на сегодня исчерпан — до утра молчим
      const t = new Date(); t.setDate(t.getDate() + 1); t.setHours(0, 5, 0, 0);
      this.schedule((t - Date.now()) / 60000 + Math.random() * 30);
      return;
    }
    if (this.quiet(cfg) || !this.o.canTalk()) { this.schedule(10 + Math.random() * 10); return; }
    try { await this.suggestNow(); } catch (e) { this.o.log && this.o.log('suggest: ' + e.message); }
    this.schedule();
  }

  // Кнопка / голос / таймер. Возвращает предложение или бросает ошибку с понятным текстом.
  suggestNow(only) {
    if (this.busy) return this.busy;
    this.busy = this._suggest(only).finally(() => { this.busy = null; });
    return this.busy;
  }

  // only — конкретный источник (кнопка / просьба «что на твиче»): работает, даже если галочка источника снята.
  async _suggest(only) {
    const cfg = this.o.getConfig();
    if (!only && !cfg.yt && !cfg.tw) throw new Error('Предложения выключены: включите их в Модули → YouTube или Модули → Twitch.');
    const sources = only === 'youtube' || only === 'twitch' ? [only] : [cfg.yt && 'youtube', cfg.tw && 'twitch'].filter(Boolean);
    if (sources.length > 1 && Math.random() < 0.5) sources.reverse(); // источники чередуются случайно
    let lastErr = null;
    for (const src of sources) {
      try {
        const item = await (src === 'twitch' ? this._suggestTwitch(cfg) : this._suggestYoutube(cfg));
        if (item) return item;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('Не нашёл ничего подходящего — попробую позже.');
  }

  _exclusions() {
    return {
      channels: new Set([...(this.o.tracked() || []).map((c) => c.id), ...Object.keys(this.state.channels)]),
      videos: new Set(this.state.history.map((h) => h.videoId)),
      blocked: this.o.blocked ? this.o.blocked() : null
    };
  }

  _commit(item) {
    const hist = this.state.history;
    hist.push(item);
    this.state.channels[item.channelId] = { name: item.channel, at: item.at };
    while (hist.length > KEEP_HISTORY) hist.shift();
    this._save();
    this.o.onSuggest(item);
    return item;
  }

  async _suggestYoutube(cfg) {
    const ex = this._exclusions();
    const langs = normLangs(cfg.langs || cfg.lang);
    const tried = [];
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const lang = this.nextLang(langs);
      const pick = await this.pickCategory(cfg, tried, lang);
      tried.push(pick.category);
      let list;
      try { list = await this.search(pick.query, lang); } catch (e) { lastErr = e; continue; }
      const v = chooseVideo(list, { skipShorts: cfg.skipShorts !== false, excludeChannels: ex.channels, excludeVideos: ex.videos, blocked: ex.blocked });
      if (!v) continue;
      return this._commit({
        videoId: v.id, title: v.title, url: v.url, channel: v.channel, channelId: v.channelId,
        channelUrl: `https://www.youtube.com/channel/${v.channelId}`, views: v.views, category: pick.category,
        handle: v.handle || '', lang, source: 'youtube', at: new Date().toISOString()
      });
    }
    throw lastErr || new Error('Не нашёл подходящего популярного видео — попробую позже.');
  }

  // ---------- Twitch (Helix) ----------
  async _twitchToken(force) {
    const a = (this.o.twitchAuth && this.o.twitchAuth()) || {};
    if (!a.id || !a.secret) throw new Error('Для Twitch нужны Client ID и Client Secret (приложение на dev.twitch.tv/console) — укажите их в настройках, раздел «Аккаунты».');
    if (!force && this._tw && this._tw.id === a.id && this._tw.expires > Date.now() + 60000) return { token: this._tw.token, id: a.id };
    let res;
    try {
      res = await this.fetch('https://id.twitch.tv/oauth2/token', {
        method: 'POST', signal: AbortSignal.timeout(20000),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: a.id, client_secret: a.secret, grant_type: 'client_credentials' }).toString()
      });
    } catch (e) { throw new Error('Нет связи с Twitch: ' + (e.cause && e.cause.code ? e.cause.code : e.message)); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) throw new Error('Twitch не принял Client ID / Secret' + (j.message ? ': ' + j.message : '') + '.');
    this._tw = { id: a.id, token: j.access_token, expires: Date.now() + (j.expires_in || 3600) * 1000 };
    return { token: j.access_token, id: a.id };
  }

  // Проверка Client ID / Secret: токен приложения + один запрос. Возвращает {ok, text}.
  async twitchCheck(id, secret) {
    const prev = this.o.twitchAuth;
    this.o.twitchAuth = () => ({ id, secret });
    this._tw = null;
    try {
      const g = await this.twitchGet('games/top?first=1');
      return { ok: true, text: g[0] ? `Twitch отвечает. Сейчас №1: ${g[0].name}.` : 'Twitch отвечает.' };
    } catch (e) { return { ok: false, text: e.message }; } finally { this.o.twitchAuth = prev; this._tw = null; }
  }

  async twitchGet(pathAndQuery, retry = true) {
    const { token, id } = await this._twitchToken(!retry);
    let res;
    try {
      res = await this.fetch('https://api.twitch.tv/helix/' + pathAndQuery, {
        headers: { 'client-id': id, authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(20000)
      });
    } catch (e) { throw new Error('Нет связи с Twitch: ' + (e.cause && e.cause.code ? e.cause.code : e.message)); }
    if (res.status === 401 && retry) return this.twitchGet(pathAndQuery, false);
    if (!res.ok) throw new Error(`Twitch ответил ${res.status}`);
    return (await res.json()).data || [];
  }

  async _suggestTwitch(cfg) {
    const ex = this._exclusions();
    const langs = normLangs(cfg.langs || cfg.lang);
    const recent = this.state.history.slice(-8).map((h) => h.category);
    if (!this._games || this._games.at < Date.now() - 3600000) {
      this._games = { at: Date.now(), list: (await this.twitchGet('games/top?first=40')).map((g) => ({ id: g.id, name: g.name })) };
    }
    const games = this._games.list.filter((g) => !recent.includes(g.name));
    const pool = (games.length ? games : this._games.list).slice();
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const lang = this.nextLang(langs);
      const g = pool.length ? pool.splice(Math.floor(Math.random() * pool.length), 1)[0] : null;
      let list;
      try { list = await this.twitchGet(`streams?first=30&type=live&language=${lang}` + (g ? '&game_id=' + g.id : '')); } catch (e) { lastErr = e; continue; }
      const v = chooseStream(list, { excludeChannels: ex.channels, excludeVideos: ex.videos, blocked: ex.blocked });
      if (!v) continue;
      return this._commit({
        videoId: 'tw:' + v.id, title: v.title || v.user_name, url: `https://www.twitch.tv/${v.user_login}`, channel: v.user_name,
        channelId: 'tw:' + v.user_id, channelUrl: `https://www.twitch.tv/${v.user_login}`, views: v.viewer_count,
        category: v.game_name || (g && g.name) || 'Twitch', handle: '@' + v.user_login, lang, source: 'twitch', at: new Date().toISOString()
      });
    }
    throw lastErr || new Error('Не нашёл подходящей трансляции на Twitch — попробую позже.');
  }

  // Языки по кругу, начиная со случайного — чтобы чередовались.
  nextLang(langs) {
    if (langs.length === 1) return langs[0];
    if (this._li == null) this._li = Math.floor(Math.random() * langs.length);
    this._li = (this._li + 1) % langs.length;
    return langs[this._li];
  }

  async search(query, lang) {
    let res;
    try {
      res = await this.fetch(searchUrl(query, lang), {
        headers: { 'user-agent': UA, 'accept-language': `${(LANG[lang] || LANG.ru).hl},en;q=0.6`, cookie: 'SOCS=CAI; CONSENT=YES+1' },
        signal: AbortSignal.timeout(20000)
      });
    } catch (e) {
      throw new Error('Нет связи с YouTube: ' + (e.cause && e.cause.code ? e.cause.code : e.message));
    }
    if (!res.ok) throw new Error(`YouTube ответил ${res.status}`);
    const list = parseSearch(await res.text());
    if (!list.length) throw new Error('YouTube вернул страницу без видео (возможно, изменилась вёрстка).');
    return list;
  }

  // Категорию выбирает помощник. Без ключа или при ошибке — по кругу из встроенного списка.
  async pickCategory(cfg, avoid = [], lang = 'ru') {
    if (!LANG[lang]) lang = 'ru';
    const recent = [...this.state.history.slice(-8).map((h) => h.category), ...avoid];
    const key = this.o.apiKey && this.o.apiKey();
    if (key) {
      try {
        const tracked = (this.o.tracked() || []).map((c) => c.name).filter(Boolean).slice(0, 30);
        const user =
          `Каналы, за которыми владелец следит (его вкусы): ${tracked.length ? tracked.join(', ') : 'пока нет'}.\n` +
          `Недавние темы (не повторяй): ${recent.length ? recent.join(', ') : 'нет'}.\n` +
          `Запрос — на ${LANG[lang].name} языке.`;
        const res = await this.fetch(API_URL, {
          method: 'POST',
          signal: AbortSignal.timeout(20000),
          headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: this.o.model, max_tokens: 80, temperature: 1, system: PICK_SYSTEM, messages: [{ role: 'user', content: user }] })
        });
        const j = await res.json();
        if (j.usage && this.o.onUsage) this.o.onUsage(j.usage);
        const txt = ((j.content || []).find((c) => c.type === 'text') || {}).text || '';
        const p = JSON.parse((txt.match(/\{[\s\S]*\}/) || ['{}'])[0]);
        if (p.category && p.query) return { category: String(p.category).slice(0, 40), query: String(p.query).slice(0, 80) };
      } catch (e) {
        this.o.log && this.o.log('suggest pick: ' + e.message);
      }
    }
    const col = { ru: 1, uk: 2 }[lang] || 3; // для остальных языков — английский запрос, регион и язык задают hl/gl
    const pool = CATEGORIES.filter((c) => !recent.includes(c[1]));
    const c = (pool.length ? pool : CATEGORIES)[Math.floor(Math.random() * (pool.length || CATEGORIES.length))];
    return { category: c[1], query: c[col] };
  }
}

module.exports = { chooseStream, DAILY_LIMIT_DEFAULT, LANG, normLangs, parseBlocklist, isBlocked, Suggester, parseSearch, parseViews, parseLength, chooseVideo, searchUrl, CATEGORIES, FREQ };
