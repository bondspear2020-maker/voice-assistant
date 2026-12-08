// Telegram: работа от имени аккаунта пользователя (как Telegram Desktop), через MTProto-клиент GramJS.
// Бот здесь не подходит: бот не видит личные чаты пользователя с другими людьми и не может в них отвечать.
// Вход: api_id и api_hash (my.telegram.org → API development tools), номер телефона, код из Telegram,
// при необходимости — облачный пароль (двухэтапная проверка). После входа хранится только строка сессии.
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { NewMessage } = require('telegram/events');
const { Logger, LogLevel } = require('telegram/extensions/Logger');
const bigInt = require('big-integer');
const fs = require('fs');
const path = require('path');

const MAX_TEXT = 1500; // одно сообщение в ответе инструмента
const DIALOGS_TTL = 60000;
const BATCH_QUIET_MS = 5000; // люди пишут несколькими сообщениями подряд — ждём паузу и пересказываем пачкой
const BATCH_MAX_MS = 20000;
const IMAGE_MAX_BYTES = 8 * 1024 * 1024; // картинки больше — не скачиваем, только пометка [фото]
const MEDIA_KEEP_DAYS = 7;

class TgError extends Error {}

function explain(e) {
  const m = String((e && (e.errorMessage || e.message)) || e);
  if (/PHONE_CODE_INVALID/.test(m)) return 'Неверный код. Введите код из Telegram ещё раз.';
  if (/PHONE_CODE_EXPIRED/.test(m)) return 'Код устарел. Нажмите «Войти» ещё раз, чтобы получить новый.';
  if (/PASSWORD_HASH_INVALID/.test(m)) return 'Неверный облачный пароль.';
  if (/PHONE_NUMBER_INVALID/.test(m)) return 'Неверный номер телефона. Формат: +380XXXXXXXXX.';
  if (/PHONE_NUMBER_BANNED/.test(m)) return 'Этот номер заблокирован в Telegram.';
  if (/API_ID_INVALID|API_ID_PUBLISHED_FLOOD/.test(m)) return 'Telegram не принял api_id / api_hash. Проверьте их на my.telegram.org.';
  if (/AUTH_KEY_UNREGISTERED|SESSION_REVOKED|USER_DEACTIVATED/.test(m)) return 'Сессия Telegram завершена (вышли на другом устройстве). Войдите заново в настройках.';
  if (/FLOOD_WAIT_(\d+)|A wait of (\d+) seconds/.test(m)) {
    const s = +(m.match(/(\d+)/) || [])[1] || 0;
    return `Telegram просит подождать ${s > 90 ? Math.ceil(s / 60) + ' мин' : s + ' с'} перед следующей попыткой.`;
  }
  if (/CHAT_WRITE_FORBIDDEN|USER_IS_BLOCKED|YOU_BLOCKED_USER|PEER_ID_INVALID/.test(m)) return 'В этот чат нельзя написать (нет прав, чат закрыт или пользователь заблокирован).';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|Not connected|disconnected/i.test(m)) return 'Нет связи с Telegram.';
  return 'Telegram: ' + m;
}

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/^@/, '').replace(/\s+/g, ' ').trim();

// Имя собеседника / чата.
function entityTitle(e) {
  if (!e) return '';
  if (e.title) return e.title;
  const n = [e.firstName, e.lastName].filter(Boolean).join(' ');
  return n || (e.username ? '@' + e.username : e.phone ? '+' + e.phone : String(e.id || ''));
}

// Текст сообщения + пометка о вложении (содержимое вложений не скачиваем).
function messageText(m) {
  let tag = '';
  if (m.voice) tag = `[голосовое сообщение${m.file && m.file.duration ? ', ' + m.file.duration + ' с' : ''}]`;
  else if (m.videoNote) tag = '[видеосообщение-кружок]';
  else if (m.sticker) tag = '[стикер]';
  else if (m.gif) tag = '[GIF]';
  else if (m.photo) tag = '[фото]';
  else if (m.video) tag = '[видео]';
  else if (m.audio) tag = '[аудио]';
  else if (m.poll) tag = '[опрос]';
  else if (m.contact) tag = '[контакт]';
  else if (m.geo) tag = '[геопозиция]';
  else if (m.document) tag = `[файл${m.file && m.file.name ? ': ' + m.file.name : ''}]`;
  const t = String(m.message || '').trim();
  const s = [tag, t].filter(Boolean).join(' ');
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + '…(обрезано)' : s || '[служебное сообщение]';
}

// Как прочитать сообщение голосом: пометки вложений — словами, картинка — «новая картинка».
function spokenText(m) {
  const t = String((m && m.text) || '').trim();
  const pic = /^\[(фото|GIF)\]/.test(t) || (m && m.image && !/^\[стикер\]/.test(t));
  if (pic) {
    const cap = t.replace(/^\[[^\]]*\]\s*/, '').trim();
    return cap ? 'новая картинка, подпись: ' + cap : 'новая картинка';
  }
  return t.replace(/^\[([^\]]+)\]\s+(?=\S)/, '$1: ').replace(/\[([^\]]+)\]/g, '$1');
}

// Фраза для голоса о новых сообщениях: из какого чата и сами сообщения.
// b: { name, title, isPrivate, messages: [{ who, text, image? }] }
function spokenBatch(b) {
  const chat = b.name || b.title || 'неизвестный чат';
  const parts = b.messages.map((m) => {
    const t = spokenText(m);
    return b.isPrivate ? t : `${m.who || 'кто-то'}: ${t}`;
  });
  const sep = (s) => (/[.!?…]$/.test(s) ? s : s + '.');
  // В личном чате имя — без падежей («чат с Таня» звучит криво): «Телеграм, Таня: …».
  const head = b.isPrivate ? `Телеграм, ${chat}:` : `Телеграм, чат «${chat}».`;
  return head + ' ' + parts.map(sep).join(' ');
}

class TelegramService {
  // getConfig() -> { apiId, apiHash, session }; saveSession(str|'') ; log(msg)
  // mediaDir — папка (или функция, возвращающая папку) для присланных картинок, чтобы открыть их в полном размере.
  constructor({ getConfig, saveSession, log = () => {}, mediaDir = '', isEnabled = null }) {
    this.getConfig = getConfig;
    this.isEnabled = isEnabled;
    this._mediaDir = mediaDir;
    this.saveSession = saveSession;
    this.log = log;
    this.client = null;
    this.me = null;
    this.connecting = null;
    this.dialogsCache = null;
    this.login = null;
    this.watch = null;
    this.batches = new Map();
  }

  // Модуль выключен (Настройки → Модули) — Telegram для программы как будто не настроен.
  enabled() { return typeof this.isEnabled === 'function' ? !!this.isEnabled() : true; }

  configured() {
    if (!this.enabled()) return false;
    const c = this.getConfig();
    return !!(c.apiId && c.apiHash && c.session);
  }

  status() {
    return {
      connected: !!(this.client && this.me),
      me: this.me ? { name: entityTitle(this.me), username: this.me.username || '', phone: this.me.phone || '' } : null,
      configured: this.configured(),
      login: this.login ? this.login.step : null
    };
  }

  _newClient(apiId, apiHash, session) {
    return new TelegramClient(new StringSession(session || ''), Number(apiId), String(apiHash), {
      connectionRetries: 5,
      autoReconnect: true,
      deviceModel: 'Голосовой помощник (Windows)',
      systemVersion: 'Windows',
      appVersion: '1.23',
      baseLogger: new Logger(LogLevel.NONE)
    });
  }

  // Подключиться по сохранённой сессии (лениво, один раз).
  async ensure() {
    if (this.client && this.me) return this.client;
    if (this.connecting) return this.connecting;
    if (!this.enabled()) throw new TgError('Модуль Telegram не подключён. Откройте настройки (⚙) → Модули → Шаблоны → Telegram → «Подключить».');
    const c = this.getConfig();
    if (!c.apiId || !c.apiHash) throw new TgError('Telegram не настроен: укажите api_id и api_hash в настройках (⚙) и войдите.');
    if (!c.session) throw new TgError('Вход в Telegram не выполнен. Откройте настройки (⚙) → Модули → Telegram → «Войти».');
    this.connecting = (async () => {
      const client = this._newClient(c.apiId, c.apiHash, c.session);
      try {
        await client.connect();
        if (!(await client.checkAuthorization())) {
          this.saveSession('');
          throw new TgError('Сессия Telegram больше не действует. Войдите заново в настройках.');
        }
        this.me = await client.getMe();
        this.client = client;
        await this._dialogs(true).catch(() => {}); // заодно наполняем кэш собеседников — нужен для отправки по id
        if (this.watch) this._attachWatch();
        return client;
      } catch (e) {
        try { await client.disconnect(); } catch (_) {}
        throw e instanceof TgError ? e : new TgError(explain(e));
      }
    })();
    try {
      return await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  async disconnect() {
    const c = this.client;
    this.client = null;
    this.me = null;
    this.dialogsCache = null;
    this.handlerAttached = false;
    for (const b of this.batches.values()) { clearTimeout(b.timer); }
    this.batches.clear();
    if (c) { try { await c.destroy(); } catch (_) { try { await c.disconnect(); } catch (__) {} } }
  }

  // ---------- Вход (из настроек) ----------
  // onState({ step: 'code'|'password'|'done'|'error'|'cancelled', text, hint, viaApp })
  async loginStart({ apiId, apiHash, phone }, onState) {
    if (this.login) this.loginCancel();
    if (!/^\d+$/.test(String(apiId || '').trim())) throw new TgError('api_id — это число с my.telegram.org.');
    if (!String(apiHash || '').trim()) throw new TgError('Укажите api_hash с my.telegram.org.');
    const ph = String(phone || '').replace(/[^\d+]/g, '');
    if (!/^\+?\d{8,15}$/.test(ph)) throw new TgError('Укажите номер телефона в формате +380XXXXXXXXX.');
    await this.disconnect();

    const client = this._newClient(String(apiId).trim(), String(apiHash).trim(), '');
    const L = { step: 'sending', client, cancelled: false, waiter: null };
    this.login = L;
    const wait = (step, extra = {}) => new Promise((resolve, reject) => {
      L.step = step;
      L.waiter = { resolve, reject };
      onState({ step, ...extra });
    });

    (async () => {
      try {
        await client.start({
          phoneNumber: async () => ph,
          phoneCode: async (viaApp) => wait('code', { viaApp: !!viaApp }),
          password: async (hint) => wait('password', { hint: hint || '' }),
          firstAndLastNames: async () => { throw new TgError('На этот номер нет аккаунта Telegram. Сначала зарегистрируйтесь в приложении Telegram.'); },
          onError: async (err) => {
            if (L.cancelled || this.login !== L) return true;
            const msg = err instanceof TgError ? err.message : explain(err);
            const retry = /PHONE_CODE_INVALID|PASSWORD_HASH_INVALID|Code is empty/.test(String(err.errorMessage || err.message));
            onState({ step: 'error', text: msg, retry });
            return !retry; // неверный код/пароль — спросим ещё раз, остальное — стоп
          }
        });
        if (L.cancelled || this.login !== L) { try { await client.destroy(); } catch (_) {} return; }
        this.saveSession(client.session.save());
        this.client = client;
        this.me = await client.getMe();
        this.login = null;
        await this._dialogs(true).catch(() => {});
        if (this.watch) this._attachWatch();
        onState({ step: 'done', text: `Вход выполнен: ${entityTitle(this.me)}${this.me.username ? ' (@' + this.me.username + ')' : ''}.` });
      } catch (e) {
        if (this.login === L) this.login = null;
        try { await client.destroy(); } catch (_) {}
        if (L.cancelled) onState({ step: 'cancelled', text: 'Вход отменён.' });
        else onState({ step: 'error', text: /AUTH_USER_CANCEL/.test(e.message) ? 'Вход не выполнен.' : e instanceof TgError ? e.message : explain(e), retry: false, final: true });
      }
    })();
  }

  _answer(step, value) {
    const L = this.login;
    if (!L || !L.waiter || L.step !== step) return false;
    const w = L.waiter;
    L.waiter = null;
    L.step = 'checking';
    w.resolve(String(value || '').trim());
    return true;
  }
  loginCode(code) { return this._answer('code', String(code || '').replace(/\D/g, '')); }
  loginPassword(pwd) { return this._answer('password', pwd); }
  loginCancel() {
    const L = this.login;
    if (!L) return;
    L.cancelled = true;
    this.login = null;
    if (L.waiter) { const w = L.waiter; L.waiter = null; w.resolve(''); }
  }

  async logout() {
    this.loginCancel();
    try {
      const c = await this.ensure();
      await c.invoke(new Api.auth.LogOut());
    } catch (_) {}
    await this.disconnect();
    this.saveSession('');
  }

  // ---------- Чаты ----------
  async _dialogs(force = false) {
    const now = Date.now();
    if (!force && this.dialogsCache && now - this.dialogsCache.at < DIALOGS_TTL) return this.dialogsCache.list;
    const client = this.client || (await this.ensure());
    const ds = await client.getDialogs({ limit: 200 });
    const list = ds.filter((d) => d.entity && d.id).map((d) => ({
      id: d.id.toString(),
      title: d.title || d.name || entityTitle(d.entity),
      username: d.entity.username || '',
      type: d.isUser ? (d.entity.bot ? 'bot' : 'user') : d.isChannel && !d.isGroup ? 'channel' : 'group',
      unread: d.unreadCount || 0,
      entity: d.entity,
      lastDate: d.message && d.message.date ? d.message.date * 1000 : 0,
      lastText: d.message ? messageText(d.message).slice(0, 80) : ''
    }));
    this.dialogsCache = { at: now, list };
    return list;
  }

  // Публичный список (без объектов GramJS).
  async listChats({ query, unread, limit = 15, types } = {}) {
    let list = await this._dialogs();
    if (unread) list = list.filter((d) => d.unread > 0);
    if (types && types.length) list = list.filter((d) => types.includes(d.type));
    if (query) {
      const q = norm(query);
      list = list.filter((d) => norm(d.title).includes(q) || (d.username && norm(d.username).includes(q)));
    }
    return list.slice(0, Math.max(1, Math.min(200, limit))).map(({ entity, ...rest }) => rest);
  }

  // chat: id из списков, @username или имя. watched — список отслеживаемых (у них есть «имя для голоса»).
  async resolve(chat, watched = []) {
    const raw = String(chat == null ? '' : chat).trim();
    if (!raw) throw new TgError('Не указан чат.');
    const list = await this._dialogs();
    if (/^-?\d+$/.test(raw)) {
      const d = list.find((x) => x.id === raw);
      if (d) return d;
      const w = watched.find((x) => x.id === raw);
      const client = this.client || (await this.ensure());
      try {
        const e = await client.getEntity(bigInt(raw));
        return { id: raw, title: entityTitle(e) || (w && w.title) || raw, username: e.username || '', entity: e, type: e.title ? 'group' : 'user' };
      } catch (_) {
        throw new TgError(`Чат с id ${raw} не найден.`);
      }
    }
    if (raw.startsWith('@')) {
      const u = norm(raw);
      const d = list.find((x) => norm(x.username) === u);
      if (d) return d;
      const client = this.client || (await this.ensure());
      try {
        const e = await client.getEntity(raw);
        return { id: (await client.getPeerId(e)).toString(), title: entityTitle(e), username: e.username || '', entity: e, type: e.title ? 'group' : 'user' };
      } catch (_) {
        throw new TgError(`Пользователь ${raw} не найден в Telegram.`);
      }
    }
    const q = norm(raw);
    const byId = (id) => list.find((x) => x.id === id);
    // 1) «имя для голоса» из отслеживаемых, 2) название чата / имя собеседника, 3) то же по основе слова («Тане» → «Тан»)
    const tries = [q];
    if (q.length >= 4) tries.push(q.slice(0, -1));
    if (q.length >= 6) tries.push(q.slice(0, -2));
    for (const t of tries) {
      const w = watched.filter((x) => norm(x.name) === t || norm(x.name).startsWith(t));
      if (w.length === 1) {
        const d = byId(w[0].id);
        if (d) return d;
        return this.resolve(w[0].id, watched);
      }
      const exact = list.filter((x) => norm(x.title) === t);
      if (exact.length === 1) return exact[0];
      const part = list.filter((x) => norm(x.title).split(' ').some((word) => word.startsWith(t)) || norm(x.title).includes(t));
      if (part.length === 1) return part[0];
      if (part.length > 1) {
        const users = part.filter((x) => x.type === 'user');
        if (users.length === 1) return users[0];
        throw new TgError(`Под «${raw}» подходит несколько чатов — уточни у пользователя, какой:\n` +
          part.slice(0, 8).map((x) => `id ${x.id} | ${x.title}${x.username ? ' @' + x.username : ''} | ${typeName(x.type)}`).join('\n'));
      }
    }
    throw new TgError(`Не нашёл чат «${raw}» среди последних 200 диалогов. Спроси у пользователя @username или точное имя в Telegram.`);
  }

  async readMessages(chat, { limit = 10, markRead = true, watched = [] } = {}) {
    const d = await this.resolve(chat, watched);
    const client = this.client || (await this.ensure());
    const msgs = await client.getMessages(d.entity, { limit: Math.max(1, Math.min(30, limit || 10)) });
    const items = [];
    for (const m of msgs) {
      let who = 'я';
      if (!m.out) {
        let s = m.sender;
        if (!s && d.type !== 'user') { try { s = await m.getSender(); } catch (_) {} }
        who = d.type === 'user' ? d.title : entityTitle(s) || d.title;
      }
      items.push({ id: m.id, date: (m.date || 0) * 1000, out: !!m.out, who, text: messageText(m) });
    }
    items.reverse(); // старые сверху — как в чате
    if (markRead && d.unread && msgs.length) {
      try { await client.markAsRead(d.entity); d.unread = 0; } catch (_) {}
    }
    return { chat: { id: d.id, title: d.title, username: d.username, type: d.type }, items };
  }

  async send(chat, text, { replyTo, watched = [] } = {}) {
    const t = String(text || '').trim();
    if (!t) throw new TgError('Пустое сообщение.');
    if (t.length > 4096) throw new TgError('Сообщение длиннее 4096 символов — сократите.');
    const d = await this.resolve(chat, watched);
    const client = this.client || (await this.ensure());
    try {
      const m = await client.sendMessage(d.entity, { message: t, replyTo: replyTo ? Number(replyTo) : undefined });
      if (d.unread) { try { await client.markAsRead(d.entity); d.unread = 0; } catch (_) {} }
      return { chat: d, id: m && m.id };
    } catch (e) {
      throw new TgError(explain(e));
    }
  }

  // Ссылка, которая открывает чат в Telegram Desktop.
  async chatLink(chat, watched = []) {
    const d = await this.resolve(chat, watched);
    if (d.username) return { url: `tg://resolve?domain=${d.username}`, d };
    if (d.type === 'user' || d.type === 'bot') return { url: `tg://user?id=${d.id}`, d };
    return { url: 'tg://', d, approx: true }; // у закрытой группы без ссылки нет адреса — просто откроем Telegram
  }

  // ---------- Картинки ----------
  get mediaDir() { return typeof this._mediaDir === 'function' ? this._mediaDir() : this._mediaDir; }

  // Фото или картинка-файл из сообщения: { dataUrl (для чата), file (полный размер на диске), mime } или null.
  async downloadImage(m, chatId = '') {
    const doc = m.document;
    let mime = '';
    if (m.photo) mime = 'image/jpeg';
    else if (doc && /^image\/(jpeg|png|webp|gif|bmp)$/.test(doc.mimeType || '') && !m.sticker) mime = doc.mimeType;
    else if (m.sticker && doc && doc.mimeType === 'image/webp') mime = 'image/webp'; // обычный (не анимированный) стикер
    if (!mime) return null;
    if (doc && doc.size && Number(doc.size) > IMAGE_MAX_BYTES) return null;
    const client = this.client || (await this.ensure());
    const buf = await client.downloadMedia(m, {});
    if (!buf || !buf.length || buf.length > IMAGE_MAX_BYTES) return null;
    let file = '';
    if (this.mediaDir) {
      try {
        fs.mkdirSync(this.mediaDir, { recursive: true });
        const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/bmp': 'bmp' }[mime] || 'jpg';
        file = path.join(this.mediaDir, `${String(chatId).replace(/[^\d-]/g, '') || 'chat'}_${m.id}.${ext}`);
        fs.writeFileSync(file, buf);
      } catch (e) { file = ''; this.log('telegram image save: ' + e.message); }
    }
    return { dataUrl: `data:${mime};base64,${buf.toString('base64')}`, file, mime };
  }

  // Удалить старые сохранённые картинки (старше недели).
  cleanMedia(now = Date.now()) {
    if (!this.mediaDir) return 0;
    let n = 0;
    try {
      for (const f of fs.readdirSync(this.mediaDir)) {
        const p = path.join(this.mediaDir, f);
        try { if (now - fs.statSync(p).mtimeMs > MEDIA_KEEP_DAYS * 864e5) { fs.unlinkSync(p); n++; } } catch (_) {}
      }
    } catch (_) {}
    return n;
  }

  // Файл картинки лежит в папке картинок Telegram (а не где-то ещё) — только такие открываем по просьбе окна.
  isMediaFile(p) {
    if (!this.mediaDir || !p) return false;
    const rel = path.relative(path.resolve(this.mediaDir), path.resolve(String(p)));
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(path.resolve(String(p)));
  }

  // ---------- Слежение за новыми сообщениями ----------
  // getWatched() -> [{ id, name, title }] ;
  // onBatch({ chatId, title, name, isPrivate, messages: [{ id, who, text, date, image?: { dataUrl, file } }] })
  // opts.allPrivate() -> true: сообщать и о личных сообщениях от людей, которых нет в списке.
  startWatch(getWatched, onBatch, opts = {}) {
    this.watch = { getWatched, onBatch, allPrivate: opts.allPrivate || (() => false) };
    if (this.client && this.me) this._attachWatch();
    else this.ensure().catch((e) => this.log('telegram: ' + e.message));
  }
  stopWatch() {
    this.watch = null;
    for (const b of this.batches.values()) clearTimeout(b.timer);
    this.batches.clear();
  }

  _attachWatch() {
    if (this.handlerAttached || !this.client) return;
    this.handlerAttached = true;
    const client = this.client;
    client.addEventHandler(async (ev) => {
      try {
        if (!this.watch || this.client !== client) return;
        const m = ev.message;
        if (!m || m.out) return;
        const chatId = m.chatId ? m.chatId.toString() : '';
        let w = (this.watch.getWatched() || []).find((x) => x.id === chatId);
        let sender = m.sender;
        if (!w && ev.isPrivate && this.watch.allPrivate()) {
          if (!sender) { try { sender = await m.getSender(); } catch (_) {} }
          if (!sender || sender.bot) return; // боты — не люди, их сообщения не озвучиваем
          const t = entityTitle(sender);
          w = { id: chatId, name: t, title: t };
        }
        if (!w) return;
        let who = w.name || w.title;
        if (!ev.isPrivate) {
          if (!sender) { try { sender = await m.getSender(); } catch (_) {} }
          if (sender) who = entityTitle(sender);
        }
        this.dialogsCache = null; // счётчики непрочитанных изменились
        const image = await this.downloadImage(m, chatId).catch((e) => { this.log('telegram image: ' + e.message); return null; });
        this._queue(w, { id: m.id, who, text: messageText(m), date: (m.date || 0) * 1000, image }, !!ev.isPrivate);
      } catch (e) {
        this.log('telegram handler: ' + e.message);
      }
    }, new NewMessage({ incoming: true }));
  }

  _queue(w, msg, isPrivate) {
    let b = this.batches.get(w.id);
    if (!b) { b = { w, isPrivate, messages: [], first: Date.now(), timer: null }; this.batches.set(w.id, b); }
    b.messages.push(msg);
    clearTimeout(b.timer);
    const left = BATCH_MAX_MS - (Date.now() - b.first);
    b.timer = setTimeout(() => this._flush(w.id), Math.max(0, Math.min(BATCH_QUIET_MS, left)));
  }

  _flush(id) {
    const b = this.batches.get(id);
    if (!b) return;
    this.batches.delete(id);
    if (!this.watch) return;
    try {
      this.watch.onBatch({ chatId: id, name: b.w.name || b.w.title, title: b.w.title || b.w.name, isPrivate: b.isPrivate, messages: b.messages });
    } catch (e) {
      this.log('telegram onBatch: ' + e.message);
    }
  }
}

const typeName = (t) => ({ user: 'личный чат', bot: 'бот', group: 'группа', channel: 'канал' }[t] || t);

module.exports = { TelegramService, TgError, messageText, spokenText, spokenBatch, entityTitle, typeName, explain };
