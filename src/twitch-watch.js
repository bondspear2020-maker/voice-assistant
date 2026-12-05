'use strict';
// Twitch: слежение за каналами — когда канал выходит в эфир, помощник говорит об этом.
// Официальный Helix API (Client ID + Secret из раздела «Аккаунты»): один запрос streams?user_login=… на все каналы сразу.
const fs = require('fs');

const POLL_MS = 3 * 60 * 1000;
const FIRST_POLL_MS = 25 * 1000;

class TwError extends Error {}

// Ссылка twitch.tv/имя, @имя или просто имя → login (маленькими буквами).
function parseLogin(input) {
  let s = String(input || '').trim();
  const m = s.match(/twitch\.tv\/(?:popout\/|embed\/)?([A-Za-z0-9_]{3,25})(?:[/?#]|$)/i);
  if (m) s = m[1];
  s = s.replace(/^@/, '');
  return /^[A-Za-z0-9_]{3,25}$/.test(s) ? s.toLowerCase() : '';
}

class TwitchWatcher {
  // auth() -> {id, secret}; notify('live', {channel:{login,name}, stream:{id,title,game,viewers,url}})
  constructor(file, { auth, notify = () => {}, fetchImpl } = {}) {
    this.file = file;
    this.auth = auth || (() => ({}));
    this.notify = notify;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.channels = this._load();
    this.timer = null;
    this.checking = null;
    this._tok = null;
  }

  _load() {
    try { const j = JSON.parse(fs.readFileSync(this.file, 'utf8')); return Array.isArray(j.channels) ? j.channels : []; } catch (_) { return []; }
  }
  _save() { try { fs.writeFileSync(this.file, JSON.stringify({ channels: this.channels }, null, 2)); } catch (_) {} }

  async _token(force) {
    const a = this.auth() || {};
    if (!a.id || !a.secret) throw new TwError('Twitch не подключён: укажите Client ID и Secret в настройках, раздел «Аккаунты».');
    if (!force && this._tok && this._tok.id === a.id && this._tok.exp > Date.now() + 60000) return this._tok;
    let res;
    try {
      res = await this.fetch('https://id.twitch.tv/oauth2/token', {
        method: 'POST', signal: AbortSignal.timeout(20000), headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: a.id, client_secret: a.secret, grant_type: 'client_credentials' }).toString()
      });
    } catch (e) { throw new TwError('Нет связи с Twitch: ' + (e.cause && e.cause.code ? e.cause.code : e.message)); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) throw new TwError('Twitch не принял Client ID / Secret' + (j.message ? ': ' + j.message : '') + '.');
    this._tok = { id: a.id, token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    return this._tok;
  }

  async _get(q, retry = true) {
    const t = await this._token(!retry);
    let res;
    try { res = await this.fetch('https://api.twitch.tv/helix/' + q, { headers: { 'client-id': t.id, authorization: 'Bearer ' + t.token }, signal: AbortSignal.timeout(20000) }); }
    catch (e) { throw new TwError('Нет связи с Twitch: ' + (e.cause && e.cause.code ? e.cause.code : e.message)); }
    if (res.status === 401 && retry) return this._get(q, false);
    if (!res.ok) throw new TwError('Twitch ответил ' + res.status);
    return (await res.json()).data || [];
  }

  list() { return this.channels.map((c) => ({ login: c.login, name: c.name, live: !!c.live, url: 'https://www.twitch.tv/' + c.login, lastCheck: c.lastCheck || 0, error: c.error || '' })); }

  find(key) {
    const k = String(key || '').toLowerCase().replace(/ё/g, 'е').trim().replace(/^@/, '');
    if (!k) return null;
    const norm = (x) => String(x || '').toLowerCase().replace(/ё/g, 'е');
    return this.channels.find((c) => c.login === k) || this.channels.find((c) => norm(c.name) === k) || this.channels.find((c) => norm(c.name).includes(k)) || null;
  }

  async add(input, name) {
    const login = parseLogin(input);
    if (!login) throw new TwError('Не понял канал. Дайте ссылку twitch.tv/имя или имя канала латиницей.');
    const ex = this.channels.find((c) => c.login === login);
    if (ex) { if (name) { ex.name = String(name).trim(); this._save(); } return { ...ex, existed: true }; }
    const u = (await this._get('users?login=' + encodeURIComponent(login)))[0];
    if (!u) throw new TwError(`Канал «${login}» на Twitch не найден.`);
    const s = (await this._get('streams?user_login=' + encodeURIComponent(login)))[0];
    const c = { login, name: String(name || '').trim() || u.display_name || login, live: !!s, lastStreamId: s ? s.id : '', added: Date.now(), lastCheck: Date.now() };
    this.channels.push(c);
    this._save();
    return { ...c, existed: false };
  }

  remove(key) {
    const c = this.find(key);
    if (!c) return null;
    this.channels = this.channels.filter((x) => x !== c);
    this._save();
    return c;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.checkAll().catch(() => {}), POLL_MS);
    this.firstTimer = setTimeout(() => this.checkAll().catch(() => {}), FIRST_POLL_MS);
  }
  stop() { clearInterval(this.timer); clearTimeout(this.firstTimer); this.timer = null; }

  // Возвращает [{login, name, title, game, viewers, url}] — кто в эфире сейчас.
  // silent — только обновить состояние, не говорить о начавшихся стримах (проверка при запуске: о них скажет сводка).
  async checkAll({ silent = false } = {}) {
    if (this.checking) return this.checking;
    this.checking = (async () => {
      if (!this.channels.length) return [];
      const liveNow = [];
      try {
        for (let i = 0; i < this.channels.length; i += 100) {
          const part = this.channels.slice(i, i + 100);
          const data = await this._get('streams?first=100&' + part.map((c) => 'user_login=' + encodeURIComponent(c.login)).join('&'));
          const byLogin = new Map(data.filter((s) => s.type === 'live').map((s) => [String(s.user_login).toLowerCase(), s]));
          for (const c of part) {
            const s = byLogin.get(c.login);
            c.error = ''; c.lastCheck = Date.now();
            if (s) {
              const info = { login: c.login, name: c.name, title: s.title || '', game: s.game_name || '', viewers: s.viewer_count || 0, url: 'https://www.twitch.tv/' + c.login };
              liveNow.push(info);
              if (s.id !== c.lastStreamId) {
                c.lastStreamId = s.id;
                if (!silent) this.notify('live', { channel: { login: c.login, name: c.name }, stream: info });
              }
              c.live = true;
            } else c.live = false;
          }
        }
      } catch (e) { for (const c of this.channels) c.error = e.message; this._save(); throw e; }
      this._save();
      return liveNow;
    })();
    try { return await this.checking; } finally { this.checking = null; }
  }
}

module.exports = { TwitchWatcher, TwError, parseLogin };
