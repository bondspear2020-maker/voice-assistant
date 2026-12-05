// YouTube: слежение за новыми видео на каналах — без ключа API, через публичную RSS-ленту канала:
//   https://www.youtube.com/feeds/videos.xml?channel_id=UC…  (последние ~15 видео канала)
// Канал добавляется по любой ссылке: /channel/UC…, /@handle, /c/…, /user/…, ссылка на видео (watch?v=, youtu.be, shorts).
// Для ссылок без channel_id открываем страницу и берём из неё channel_id.
// При добавлении все текущие видео считаются уже просмотренными — сообщаем только о вышедших после.
const fs = require('fs');

const POLL_MS = 15 * 60 * 1000;
const FIRST_POLL_MS = 20 * 1000;
const KEEP_SEEN = 60;
const MAX_ANNOUNCE = 3; // если после выключения компьютера вышло много видео — называем не больше трёх
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const HEADERS = { 'user-agent': UA, 'accept-language': 'ru,en;q=0.8', cookie: 'SOCS=CAI; CONSENT=YES+1' }; // без страницы согласия cookies в ЕС

class YtError extends Error {}

const decode = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&').trim();

const CHANNEL_ID = /^UC[\w-]{22}$/;

// Разбор RSS-ленты канала.
function parseFeed(xml) {
  const head = String(xml).split('<entry')[0];
  const title = decode((head.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
  const author = decode((head.match(/<author>\s*<name>([\s\S]*?)<\/name>/) || [])[1]);
  const videos = [];
  for (const m of String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const id = (e.match(/<yt:videoId>([\w-]{6,})<\/yt:videoId>/) || e.match(/<id>yt:video:([\w-]{6,})<\/id>/) || [])[1];
    if (!id) continue;
    const link = (e.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/) || [])[1] || `https://www.youtube.com/watch?v=${id}`;
    videos.push({
      id,
      title: decode((e.match(/<title>([\s\S]*?)<\/title>/) || [])[1]) || id,
      url: decode(link),
      published: (e.match(/<published>([^<]+)<\/published>/) || [])[1] || ''
    });
  }
  return { title: title || author, videos };
}

// Разбор страницы канала: название и видео из ytInitialData.
function parseChannelPage(html, channelId) {
  const t = String(html);
  let title = decode((t.match(/<meta property="og:title" content="([^"]*)"/) || [])[1]) ||
    decode((t.match(/"channelMetadataRenderer":\{"title":"((?:[^"\\]|\\.)*)"/) || [])[1]);
  const videos = [];
  const seen = new Set();
  const re = /"videoRenderer":\{"videoId":"([\w-]{11})"[\s\S]{0,1500}?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/g;
  for (const m of t.matchAll(re)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    let vt = m[2];
    try { vt = JSON.parse('"' + vt + '"'); } catch (_) {}
    videos.push({ id: m[1], title: vt, url: `https://www.youtube.com/watch?v=${m[1]}`, published: '' });
    if (videos.length >= 15) break;
  }
  return { title: title || channelId, videos };
}

// Из введённого текста: channel_id сразу, либо адрес страницы, по которой его можно узнать.
function parseInput(input) {
  let s = String(input || '').trim();
  if (!s) throw new YtError('Укажите ссылку на канал или видео YouTube.');
  if (CHANNEL_ID.test(s)) return { channelId: s };
  if (/^@[\p{L}\p{N}_.\-]{2,}$/u.test(s)) return { page: `https://www.youtube.com/${encodeURI(s)}` };
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch (_) { throw new YtError('Это не похоже на ссылку YouTube.'); }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  if (host === 'youtu.be') return { page: `https://www.youtube.com/watch?v=${u.pathname.slice(1)}`, video: true };
  if (host !== 'youtube.com') throw new YtError('Нужна ссылка на youtube.com.');
  const p = u.pathname;
  const ch = p.match(/^\/channel\/(UC[\w-]{22})/);
  if (ch) return { channelId: ch[1] };
  const fid = u.searchParams.get('channel_id');
  if (fid && CHANNEL_ID.test(fid)) return { channelId: fid };
  if (p === '/watch' && u.searchParams.get('v')) return { page: `https://www.youtube.com/watch?v=${u.searchParams.get('v')}`, video: true };
  const sh = p.match(/^\/(shorts|live)\/([\w-]+)/);
  if (sh) return { page: `https://www.youtube.com/watch?v=${sh[2]}`, video: true };
  const named = p.match(/^\/(@[^/]+|c\/[^/]+|user\/[^/]+)/);
  if (named) return { page: `https://www.youtube.com/${named[1]}` };
  throw new YtError('Не понял ссылку. Подойдёт адрес канала (youtube.com/@имя) или любого его видео.');
}

// channel_id со страницы канала или видео.
function channelIdFromHtml(html, isVideo) {
  const t = String(html);
  const pats = isVideo
    ? [/"videoDetails":\{[^{}]*?"channelId":"(UC[\w-]{22})"/, /<meta itemprop="channelId" content="(UC[\w-]{22})"/, /"channelId":"(UC[\w-]{22})"/]
    : [/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/, /"externalId":"(UC[\w-]{22})"/,
      /<meta itemprop="(?:identifier|channelId)" content="(UC[\w-]{22})"/, /"browseId":"(UC[\w-]{22})"/, /"channelId":"(UC[\w-]{22})"/];
  for (const re of pats) {
    const m = t.match(re);
    if (m) return m[1];
  }
  return null;
}

class YouTubeWatcher {
  // file — youtube.json; notify(event, data): 'new' ({channel, videos, more}), 'error'
  constructor(file, { notify = () => {}, skipShorts = () => true, fetchImpl } = {}) {
    this.file = file;
    this.notify = notify;
    this.skipShorts = skipShorts;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.channels = this._load();
    this.timer = null;
    this.checking = null;
  }

  _load() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(j.channels) ? j.channels : [];
    } catch (_) { return []; }
  }

  _save() {
    try { fs.writeFileSync(this.file, JSON.stringify({ channels: this.channels }, null, 2)); } catch (_) {}
  }

  async _get(url, opts = {}) {
    let res;
    try {
      res = await this.fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20000), ...opts });
    } catch (e) {
      throw new YtError('Нет связи с YouTube: ' + (e.cause && e.cause.code ? e.cause.code : e.message));
    }
    return res;
  }

  // Лента канала. RSS YouTube периодически отвечает 404 даже для живых каналов, поэтому по очереди:
  // 1) лента канала, 2) лента плейлиста загрузок (UU…), 3) страница /videos канала (разбор ytInitialData).
  async fetchFeed(channelId) {
    const errors = [];
    const urls = [
      `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`,
      `https://www.youtube.com/feeds/videos.xml?playlist_id=UU${channelId.slice(2)}`
    ];
    for (const url of urls) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await this._get(url);
          if (res.ok) {
            const feed = parseFeed(await res.text());
            if (feed.videos.length || feed.title) return feed;
            errors.push('пустая лента');
            break;
          }
          errors.push(`RSS ${res.status}`);
          if (res.status !== 404 && res.status < 500) break;
        } catch (e) {
          errors.push(e.message);
        }
        await new Promise((r) => setTimeout(r, 700));
      }
    }
    try {
      return await this.fetchChannelPage(channelId);
    } catch (e) {
      errors.push(e.message);
    }
    throw new YtError('YouTube не отдал список видео канала (' + [...new Set(errors)].join('; ') + '). Попробуйте позже.');
  }

  // Запасной путь: страница «Видео» канала.
  async fetchChannelPage(channelId) {
    const res = await this._get(`https://www.youtube.com/channel/${channelId}/videos`);
    if (res.status === 404) throw new YtError('Канал не найден.');
    if (!res.ok) throw new YtError(`страница канала ${res.status}`);
    const feed = parseChannelPage(await res.text(), channelId);
    if (!feed.title && !feed.videos.length) throw new YtError('не удалось разобрать страницу канала');
    return feed;
  }

  async resolve(input) {
    const p = parseInput(input);
    if (p.channelId) return p.channelId;
    const res = await this._get(p.page);
    if (res.status === 404) throw new YtError('Такой страницы на YouTube нет.');
    if (!res.ok) throw new YtError(`YouTube ответил ошибкой ${res.status}.`);
    const id = channelIdFromHtml(await res.text(), p.video);
    if (!id) throw new YtError('Не удалось определить канал по ссылке. Попробуйте ссылку вида youtube.com/channel/UC…');
    return id;
  }

  // Shorts: youtube.com/shorts/ID отвечает 200, у обычного видео — перенаправление на watch.
  async isShort(id) {
    try {
      const res = await this._get(`https://www.youtube.com/shorts/${id}`, { method: 'HEAD', redirect: 'manual' });
      return res.status === 200;
    } catch (_) { return false; }
  }

  list() {
    return this.channels.map((c) => ({ id: c.id, title: c.title, name: c.name || c.title, url: `https://www.youtube.com/channel/${c.id}`, lastCheck: c.lastCheck || 0, error: c.error || '' }));
  }

  find(key) {
    const k = String(key || '').toLowerCase().replace(/ё/g, 'е').trim();
    if (!k) return null;
    return this.channels.find((c) => c.id === key) ||
      this.channels.find((c) => [c.name, c.title].some((n) => String(n || '').toLowerCase().replace(/ё/g, 'е') === k)) ||
      this.channels.find((c) => [c.name, c.title].some((n) => String(n || '').toLowerCase().replace(/ё/g, 'е').includes(k))) || null;
  }

  async add(input, name) {
    const id = await this.resolve(input);
    const feed = await this.fetchFeed(id);
    const ex = this.channels.find((c) => c.id === id);
    if (ex) {
      if (name) { ex.name = String(name).trim(); this._save(); }
      return { ...ex, existed: true };
    }
    const c = {
      id, title: feed.title || id, name: String(name || '').trim() || feed.title || id,
      seen: feed.videos.map((v) => v.id).slice(0, KEEP_SEEN), added: Date.now(), lastCheck: Date.now()
    };
    this.channels.push(c);
    this._save();
    return { ...c, existed: false, latest: feed.videos[0] || null };
  }

  remove(key) {
    const c = this.find(key);
    if (!c) return null;
    this.channels = this.channels.filter((x) => x !== c);
    this._save();
    return c;
  }

  async latest(key, limit = 5) {
    const c = this.find(key);
    let id = c && c.id;
    if (!id) id = await this.resolve(key);
    const feed = await this.fetchFeed(id);
    return { channel: c ? c.name : feed.title, videos: feed.videos.slice(0, Math.max(1, Math.min(15, limit))) };
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.checkAll().catch(() => {}), POLL_MS);
    this.firstTimer = setTimeout(() => this.checkAll().catch(() => {}), FIRST_POLL_MS);
  }

  stop() {
    clearInterval(this.timer); clearTimeout(this.firstTimer);
    this.timer = null;
  }

  async checkAll() {
    if (this.checking) return this.checking;
    this.checking = (async () => {
      let found = 0;
      for (const c of [...this.channels]) {
        try {
          found += await this._check(c);
          c.error = '';
        } catch (e) {
          c.error = e.message;
        }
        c.lastCheck = Date.now();
        await new Promise((r) => setTimeout(r, 1500)); // не дёргаем YouTube пачкой
      }
      this._save();
      return found;
    })();
    try { return await this.checking; } finally { this.checking = null; }
  }

  async _check(c) {
    const feed = await this.fetchFeed(c.id);
    if (feed.title && feed.title !== c.title) c.title = feed.title;
    const seen = new Set(c.seen || []);
    let fresh = feed.videos.filter((v) => !seen.has(v.id));
    if (!fresh.length) return 0;
    // запоминаем сразу, чтобы не сообщить дважды
    c.seen = [...fresh.map((v) => v.id), ...(c.seen || [])].slice(0, KEEP_SEEN);
    // в ленте бывают старые видео, которые просто вернули из скрытых — берём только вышедшие после добавления канала
    fresh = fresh.filter((v) => !v.published || new Date(v.published).getTime() > (c.added || 0) - 3600e3);
    if (this.skipShorts()) {
      const keep = [];
      for (const v of fresh) if (!(await this.isShort(v.id))) keep.push(v);
      fresh = keep;
    }
    if (!fresh.length) return 0;
    this.notify('new', { channel: { id: c.id, name: c.name || c.title, title: c.title }, videos: fresh.slice(0, MAX_ANNOUNCE), more: Math.max(0, fresh.length - MAX_ANNOUNCE) });
    return fresh.length;
  }
}

module.exports = { YouTubeWatcher, YtError, parseFeed, parseInput, channelIdFromHtml, parseChannelPage };
