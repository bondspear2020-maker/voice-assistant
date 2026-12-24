'use strict';
// Трейлер фильма, сериала или дорамы: навели мышь на обложку — по центру экрана открывается окно (¾ ширины и высоты) и играет трейлер;
// увели мышь за окно — закрывается.
// Откуда трейлер (без ключей): 1) IMDb — видео точно к этой странице (latestTrailer); 2) поиск YouTube — «название год трейлер».
const path = require('path');
const { parseSearch } = require('./suggest');

const IMDB_API = ['https://api.graphql.imdb.com/', 'https://caching.graphql.imdb.com/'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const Q_TRAILER = `query VATrailer($id: ID!) { title(id: $id) { latestTrailer { id playbackURLs { url videoMimeType displayName { value } } } } }`;
const Q_NAMES = `query VANames($id: ID!) { title(id: $id) { titleText { text } originalTitleText { text } releaseYear { year } } }`;
const CACHE_MS = 60 * 60 * 1000; // ссылки IMDb временные
const MAX_LEN = 10 * 60; // длиннее — это уже не трейлер, а серия или обзор
const SHARE = 0.75; // доля экрана
const GRACE_MS = 1500; // столько даём довести мышь от обложки до окна, если обложка не под ним
const YT_ID = /^[\w-]{11}$/;

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const IS_TRAILER = /trailer|teaser|трейлер|тизер|예고|티저|预告|預告|予告|ตัวอย่าง/i;
const NOT_TRAILER = /reaction|реакци|обзор|review|fan\s?made|recap/i;

// Лучшее MP4: не больше 1080p (больше для окна незачем). HLS (m3u8) обычный <video> не играет.
function pickMp4(urls) {
  const list = (Array.isArray(urls) ? urls : [])
    .filter((u) => u && /^https:\/\/[\w.-]+\.(media-imdb|media-amazon)\.com\//i.test(String(u.url)) && (/mp4/i.test(String(u.videoMimeType)) || /\.mp4(\?|$)/i.test(u.url)))
    .map((u) => ({ url: u.url, h: parseInt(String((u.displayName && u.displayName.value) || '').replace(/^\D+/, ''), 10) || 0 }))
    .filter((u) => u.h <= 1080)
    .sort((a, b) => b.h - a.h);
  return list.length ? list[0].url : '';
}

// Ролик про эту дораму? В названии должно быть слово «трейлер» и хотя бы одно из названий (целиком или почти все слова).
function matches(title, names) {
  if (!IS_TRAILER.test(title) || NOT_TRAILER.test(title)) return false;
  const t = norm(title); const words = new Set(t.split(' '));
  return names.some((n) => {
    const q = norm(n);
    if (!q) return false;
    if (` ${t} `.includes(` ${q} `) || (/[\u3040-\u9fff\uac00-\ud7af\u0e00-\u0e7f]/.test(q) && t.replace(/ /g, '').includes(q.replace(/ /g, '')))) return true;
    const w = q.split(' ');
    return w.length >= 3 && w.filter((x) => words.has(x)).length / w.length >= 0.75;
  });
}

class TrailerFinder {
  constructor({ fetchImpl, now } = {}) {
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.now = now || Date.now;
    this.cache = new Map();
  }
  async _imdb(query, id) {
    let last;
    for (const url of IMDB_API) {
      try {
        const res = await this.fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': UA, 'x-imdb-client-name': 'imdb-web-next-localized', 'x-imdb-user-language': 'en-US', 'x-imdb-user-country': 'US', origin: 'https://www.imdb.com', referer: 'https://www.imdb.com/' },
          body: JSON.stringify({ query, variables: { id } }), signal: AbortSignal.timeout(8000)
        });
        if (!res.ok) throw new Error('IMDb ответил ' + res.status);
        const j = await res.json();
        if (!j || !j.data) throw new Error('IMDb: ' + ((j && j.errors && j.errors[0] && j.errors[0].message) || 'пустой ответ'));
        return j.data.title || {};
      } catch (e) { last = e; }
    }
    throw last;
  }
  async _youtube(q) {
    const res = await this.fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&hl=ru`, {
      headers: { 'user-agent': UA, 'accept-language': 'ru,en;q=0.8', cookie: 'SOCS=CAI; CONSENT=YES+1' }, signal: AbortSignal.timeout(12000)
    });
    if (!res.ok) throw new Error('YouTube ответил ' + res.status);
    return parseSearch(await res.text());
  }
  async _cached(key, fn) {
    const c = this.cache.get(key);
    if (c && this.now() - c.at < CACHE_MS) return c.v;
    const v = await fn();
    this.cache.set(key, { at: this.now(), v });
    if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value);
    return v;
  }
  // Ссылка на MP4 или ''
  imdb(it) {
    return this._cached('i:' + it.id, async () => {
      const t = await this._imdb(Q_TRAILER, it.id);
      return pickMp4(t.latestTrailer && t.latestTrailer.playbackURLs);
    });
  }
  // Английское название с IMDb или ''
  english(it) {
    return this._cached('n:' + it.id, async () => { const n = await this._imdb(Q_NAMES, it.id); return (n.titleText && n.titleText.text) || ''; });
  }
  // До пяти id роликов YouTube по убыванию пригодности: часть владельцы запрещают показывать вне сайта
  youtube(it) {
    return this._cached('y:' + it.id, async () => {
      const n = await this._imdb(Q_NAMES, it.id).catch(() => ({}));
      const en = (n.titleText && n.titleText.text) || '';
      const names = [...new Set([it.title, en, it.original, n.originalTitleText && n.originalTitleText.text].filter(Boolean))];
      const year = it.year || (n.releaseYear && n.releaseYear.year) || '';
      const dorama = it.kind === 'dorama';
      const queries = [`${it.title} ${year} ${dorama ? 'дорама ' : ''}трейлер`];
      if (en && norm(en) !== norm(it.title)) queries.push(`${en} ${year} ${dorama ? 'drama' : 'official'} trailer`);
      const found = await Promise.allSettled(queries.map((q) => this._youtube(q)));
      if (found.every((f) => f.status === 'rejected')) throw found[0].reason;
      const out = [];
      for (const f of found) for (const v of f.status === 'fulfilled' ? f.value : []) {
        if (YT_ID.test(v.id) && !out.includes(v.id) && !(v.length > MAX_LEN) && matches(v.title, names)) out.push(v.id);
      }
      return out.slice(0, 5);
    });
  }
}

// «Где смотреть» — только легальные сервисы. Дорамы — Viki, фильмы и сериалы — MEGOGO; «Все сервисы» — JustWatch (Украина)
function watchUrl(it, where = 'main') {
  const q = String((it && (it.kind === 'dorama' && where !== 'all' && it.en ? it.en : it.title || it.original)) || '').trim();
  if (!q) return '';
  const e = encodeURIComponent(q);
  if (where === 'all') return `https://www.justwatch.com/ua/search?q=${e}`;
  return it.kind === 'dorama' ? `https://www.viki.com/search?q=${e}` : `https://megogo.net/ua/search-extended?q=${e}`;
}

// ---------- Окно ----------
function popupBounds(area) {
  const width = Math.round(area.width * SHARE), height = Math.round(area.height * SHARE);
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height };
}
const inside = (p, r) => !!r && p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
// Пора закрывать? st: { entered, anchor, since } — since: когда мышь ушла с обложки, ещё не войдя в окно
function shouldClose(st, cursor, popup, now) {
  if (inside(cursor, popup)) { st.entered = true; st.since = 0; return false; }
  if (st.entered) return true;
  if (inside(cursor, st.anchor)) { st.since = 0; return false; }
  if (!st.since) st.since = now;
  return now - st.since >= GRACE_MS;
}

class TrailerPopup {
  // electron — { BrowserWindow, screen, session, ipcMain }; owner() — окно чата; openLink(url); onClosed()
  constructor({ electron, owner, openLink, onClosed = () => {}, finder = new TrailerFinder(), log = (t) => console.log(t) }) {
    Object.assign(this, { e: electron, owner, openLink, onClosed, finder, log });
    this.w = null; this.seq = 0; this.timer = null; this.ytTimer = null;
    const mine = (ev) => this.w && !this.w.isDestroyed() && ev.sender === this.w.webContents;
    electron.ipcMain.on('trailer:close', (ev) => { if (mine(ev)) this.close(); });
    electron.ipcMain.on('trailer:page', (ev) => { if (mine(ev) && this.item) { const id = this.item.id; this.close(); this.openLink(`https://www.imdb.com/title/${id}/`); } });
    // «Где смотреть»: закрыть трейлер, свернуть окно помощника и открыть поиск в браузере
    electron.ipcMain.on('trailer:watch', (ev, where) => {
      if (!mine(ev) || !this.item) return;
      const item = { ...this.item }; this.close();
      const own = this.owner(); if (own && !own.isDestroyed()) own.minimize();
      const go = (en) => { const url = watchUrl({ ...item, en }, where === 'all' ? 'all' : 'main'); if (url) this.openLink(url); };
      // Viki ищет по-английски — берём английское название с IMDb (не вышло — русское)
      if (item.kind === 'dorama' && where !== 'all') this.finder.english(item).then(go, () => go(''));
      else go('');
    });
    electron.ipcMain.on('trailer:failed', (ev) => { if (mine(ev) && this.onFail) this.onFail(); });
    // Wayland не сообщает программе, где мышь за её пределами, — там верим самой странице
    electron.ipcMain.on('trailer:leave', (ev) => { if (mine(ev) && process.env.XDG_SESSION_TYPE === 'wayland') this.close(); });
  }
  _session() {
    if (!this.ses) {
      this.ses = this.e.session.fromPartition('trailer'); // отдельно от остального и без записи на диск
      this.ses.setPermissionRequestHandler((_wc, p, cb) => cb(p === 'fullscreen'));
      // У страницы из файла нет адреса, и плеер YouTube отвечает ошибкой 153: представляемся идентификатором программы
      this.ses.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube.com/embed/*'] }, (d, cb) => cb({ requestHeaders: { ...d.requestHeaders, Referer: 'https://com.voiceassistant.app/' } }));
    }
    return this.ses;
  }
  // it — { id, type, title, original, year, poster }; rect — обложка в координатах окна чата
  async open(it, rect) {
    const own = this.owner();
    if (!own || own.isDestroyed() || !own.isVisible() || !/^tt\d{6,10}$/.test(String(it && it.id))) return false;
    this.close(true);
    const seq = ++this.seq;
    this.item = { id: String(it.id), kind: it.kind === 'dorama' ? 'dorama' : 'watch', title: String(it.title || '').slice(0, 200), original: String(it.original || '').slice(0, 200), year: Number(it.year) || null, about: String(it.about || '').slice(0, 800) };
    const cb = own.getContentBounds(); const z = own.webContents.getZoomFactor();
    const n = (v) => Number(v) || 0;
    const anchor = rect ? { x: cb.x + n(rect.x) * z, y: cb.y + n(rect.y) * z, width: n(rect.width) * z, height: n(rect.height) * z } : null;
    const w = this.w = new this.e.BrowserWindow({
      ...popupBounds(this.e.screen.getDisplayMatching(own.getBounds()).workArea),
      parent: own, show: false, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, skipTaskbar: true, alwaysOnTop: true,
      title: 'Трейлер', backgroundColor: '#0c0d10',
      webPreferences: { preload: path.join(__dirname, 'trailer-preload.js'), session: this._session(), contextIsolation: true, nodeIntegration: false, sandbox: true, autoplayPolicy: 'no-user-gesture-required' }
    });
    const live = () => seq === this.seq && this.w === w && !w.isDestroyed();
    w.on('closed', () => { if (this.w === w) this.close(); });
    w.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\/(www\.)?(youtube\.com|youtu\.be)\//i.test(url)) { this.close(); this.openLink(url); } return { action: 'deny' }; });
    w.webContents.on('will-navigate', (ev) => ev.preventDefault());
    w.webContents.on('before-input-event', (_ev, input) => { if (input.type === 'keyDown' && input.key === 'Escape' && !w.isFullScreen()) this.close(); });
    const st = { entered: false, anchor, since: 0 };
    this.timer = setInterval(() => {
      if (!live()) return;
      if (!own.isVisible()) return this.close();
      if (w.isVisible() && shouldClose(st, this.e.screen.getCursorScreenPoint(), w.getBounds(), Date.now())) this.close();
    }, 120);
    try { await w.loadFile(path.join(__dirname, 'trailer.html')); } catch (e) { if (live()) { this.log('трейлер: ' + e.message); this.close(); } return false; }
    if (!live()) return false;
    const tell = (m) => { if (live()) w.webContents.send('trailer:state', m); };
    tell({ kind: 'load', title: this.item.title, year: this.item.year, about: this.item.about, where: this.item.kind === 'dorama' ? 'Viki' : 'MEGOGO' });
    w.showInactive(); // фокус остаётся в чате: набор текста не прерывается
    await this._play(this.item, live, tell);
    return true;
  }
  async _play(item, live, tell) {
    let err = null;
    const mp4 = await this.finder.imdb(item).catch((e) => { err = e; return ''; });
    if (!live()) return;
    if (mp4) {
      const failed = new Promise((r) => { this.onFail = r; });
      tell({ kind: 'mp4', url: mp4 });
      await failed; // играет — ждать нечего; не заиграло — идём на YouTube
      if (!live()) return;
      tell({ kind: 'load', title: item.title, year: item.year, about: item.about });
    }
    let ytErr = null;
    const ids = await this.finder.youtube(item).catch((e) => { ytErr = e; return []; });
    if (err || ytErr) this.log('трейлер: ' + [err, ytErr].filter(Boolean).map((e) => e.message).join('; '));
    for (const id of ids) {
      if (!live()) return;
      tell({ kind: 'yt', id });
      if (await this._ytOk(live)) return;
    }
    tell({ kind: 'none', text: ytErr ? 'Не удалось загрузить трейлер — проверьте интернет.' : 'Трейлер не нашёлся.' });
  }
  // Ролик могли запретить показывать вне YouTube — тогда в плеере ошибка, и надо брать следующий
  async _ytOk(live) {
    for (let i = 0; i < 16; i++) {
      await new Promise((r) => { this.ytTimer = setTimeout(r, 500); });
      if (!live()) return true;
      try {
        const f = this.w.webContents.mainFrame.frames.find((x) => /^https:\/\/www\.youtube\.com\/embed\//.test(x.url));
        const s = f && await f.executeJavaScript(`document.querySelector('.ytp-error') ? 'bad' : (v => v && v.currentTime > 0.3 ? 'ok' : '')(document.querySelector('video'))`);
        if (s === 'bad') return false;
        if (s === 'ok') return true;
      } catch (_) {} // кадр ещё загружается
    }
    return true; // медленная сеть или реклама — не дёргаем
  }
  close(silent = false) {
    const w = this.w;
    this.seq++; this.w = null; this.item = null;
    clearInterval(this.timer); this.timer = null;
    if (this.onFail) { const f = this.onFail; this.onFail = null; f(); }
    if (!w) return;
    if (!w.isDestroyed()) w.destroy();
    if (!silent) this.onClosed();
  }
}

module.exports = { watchUrl, TrailerFinder, TrailerPopup, pickMp4, matches, popupBounds, shouldClose };
