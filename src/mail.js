// Почта Gmail через IMAP (чтение, поиск, слежение за новыми письмами) и SMTP (отправка).
// Вход — адрес Gmail + пароль приложения (myaccount.google.com/apppasswords, нужна двухэтапная проверка).
// Поиск по-гмейловски (X-GM-RAW: «from:Татьяна is:unread»); на других серверах — обычный IMAP SEARCH.
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const nodemailer = require('nodemailer');

const env = process.env;
const IMAP = { host: env.VA_IMAP_HOST || 'imap.gmail.com', port: +(env.VA_IMAP_PORT || 993), secure: env.VA_IMAP_SECURE !== '0' };
const SMTP = { host: env.VA_SMTP_HOST || 'smtp.gmail.com', port: +(env.VA_SMTP_PORT || 465), secure: env.VA_SMTP_SECURE !== '0' };
const MAX_TEXT = 3000;

// Убираем из текста цитаты прошлой переписки («> …», «On … wrote:», «-----Original Message-----») —
// это самая длинная и самая бесполезная часть ответов, а платим за каждый символ.
function stripQuoted(text) {
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*>/.test(l)) continue;
    if (/^\s*(-{2,}\s*(Original Message|Исходное сообщение|Пересылаемое сообщение)|_{5,})/i.test(l)) break;
    if (/^(On|Am|Le|El)\s.+(wrote|schrieb|a écrit|escribió):\s*$/i.test(l) || /^.{0,120}(пишет|написал|написала|написав|написала\(а\)):\s*$/i.test(l)) break;
    out.push(l);
  }
  const r = out.join('\n').trim();
  return r || text; // если вырезали всё — вернём как было
}

class MailError extends Error {}

function explain(e) {
  const msg = String((e && (e.responseText || e.message)) || e);
  if (e && (e.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials|535|Username and Password not accepted/i.test(msg))) {
    return 'Gmail не принял вход. Нужен пароль приложения (не обычный пароль): myaccount.google.com/apppasswords.';
  }
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ECONNRESET/i.test(msg)) return 'Нет связи с сервером почты.';
  return 'Почта: ' + msg;
}

function newClient(cfg, extra = {}) {
  if (cfg.off) throw new MailError('Модуль Gmail не подключён. Откройте настройки (⚙) → Модули → Шаблоны → Gmail → «Подключить».');
  if (!cfg.email || !cfg.password) throw new MailError('Почта не настроена: укажите адрес Gmail и пароль приложения в настройках (⚙ → Аккаунты).');
  return new ImapFlow({
    ...IMAP,
    auth: { user: cfg.email, pass: cfg.password },
    logger: false,
    tls: env.VA_IMAP_INSECURE ? { rejectUnauthorized: false } : undefined,
    ...extra
  });
}

async function withClient(cfg, fn) {
  const c = newClient(cfg);
  try {
    await c.connect();
  } catch (e) {
    throw new MailError(explain(e));
  }
  try {
    return await fn(c);
  } catch (e) {
    throw e instanceof MailError ? e : new MailError(explain(e));
  } finally {
    try { await c.logout(); } catch (_) { c.close(); }
  }
}

// Папки: входящие, отправленные, вся почта (у Gmail имена локализованы — ищем по special-use).
async function folderPath(c, which) {
  if (which === 'inbox' || !which) return 'INBOX';
  const want = { sent: '\\Sent', all: '\\All' }[which];
  const list = await c.list();
  const f = list.find((x) => x.specialUse === want);
  return f ? f.path : 'INBOX';
}

const addr = (a) => (a ? (a.name ? `${a.name} <${a.address}>` : a.address) : '');
const addrList = (l) => (l || []).map(addr).join(', ');

function buildSearch(c, { from, to, unread, query }) {
  if (c.capabilities.has('X-GM-EXT-1')) {
    const q = [from && `from:(${from})`, to && `to:(${to})`, unread && 'is:unread', query].filter(Boolean).join(' ');
    return q ? { gmraw: q } : { all: true };
  }
  const s = {};
  if (from) s.from = from;
  if (to) s.to = to;
  if (unread) s.seen = false;
  if (query) s.or = [{ subject: query }, { body: query }];
  return Object.keys(s).length ? s : { all: true };
}

// Список писем: новые сверху.
async function listEmails(cfg, { from, to, unread, query, folder = 'inbox', limit = 10 } = {}) {
  limit = Math.max(1, Math.min(25, limit || 10));
  return withClient(cfg, async (c) => {
    const path = await folderPath(c, folder);
    const lock = await c.getMailboxLock(path);
    try {
      const uids = (await c.search(buildSearch(c, { from, to, unread, query }), { uid: true })) || [];
      const pick = uids.sort((a, b) => a - b).slice(-limit);
      if (!pick.length) return { folder: path, total: 0, items: [] };
      const items = [];
      for await (const m of c.fetch(pick.join(','), { envelope: true, flags: true, internalDate: true }, { uid: true })) {
        items.push({
          uid: m.uid,
          date: (m.envelope.date || m.internalDate || new Date()).toISOString(),
          from: addrList(m.envelope.from),
          to: addrList(m.envelope.to),
          subject: m.envelope.subject || '(без темы)',
          unread: !m.flags.has('\\Seen')
        });
      }
      items.sort((a, b) => b.uid - a.uid);
      return { folder: path, total: uids.length, items };
    } finally {
      lock.release();
    }
  });
}

async function parseMessage(source, maxText = MAX_TEXT) {
  const p = await simpleParser(source);
  let text = (p.text || '').trim();
  if (!text && p.html) text = String(p.html).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
  text = stripQuoted(text.replace(/\r/g, '')).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return {
    from: addrList(p.from && p.from.value),
    to: addrList(p.to && p.to.value),
    subject: p.subject || '(без темы)',
    date: (p.date || new Date()).toISOString(),
    messageId: p.messageId || '',
    references: [].concat(p.references || []),
    replyTo: addrList(p.replyTo && p.replyTo.value),
    attachments: (p.attachments || []).map((a) => a.filename || 'вложение'),
    text: text.length > maxText ? text.slice(0, maxText) + '\n…(письмо обрезано)' : text
  };
}

// Прочитать письмо (по uid или последнее подходящее по фильтру) и отметить прочитанным.
async function readEmail(cfg, { uid, from, query, folder = 'inbox', markRead = true, maxText = MAX_TEXT } = {}) {
  return withClient(cfg, async (c) => {
    const path = await folderPath(c, folder);
    const lock = await c.getMailboxLock(path);
    try {
      let target = uid;
      if (!target) {
        const uids = (await c.search(buildSearch(c, { from, query }), { uid: true })) || [];
        if (!uids.length) throw new MailError('Подходящих писем не нашёл.');
        target = Math.max(...uids);
      }
      const m = await c.fetchOne(String(target), { source: true }, { uid: true });
      if (!m || !m.source) throw new MailError(`Письмо uid ${target} не найдено.`);
      const parsed = await parseMessage(m.source, maxText);
      if (markRead) await c.messageFlagsAdd(String(target), ['\\Seen'], { uid: true });
      return { uid: target, folder: path, ...parsed };
    } finally {
      lock.release();
    }
  });
}

// Найти адрес по имени в переписке (входящие и отправленные).
async function findContact(cfg, name) {
  const q = String(name || '').trim();
  if (!q) throw new MailError('Не указано имя.');
  const needle = q.toLowerCase();
  return withClient(cfg, async (c) => {
    const path = await folderPath(c, 'all');
    const lock = await c.getMailboxLock(path);
    const found = new Map();
    try {
      const crit = c.capabilities.has('X-GM-EXT-1') ? { gmraw: `from:(${q}) OR to:(${q})` } : { or: [{ from: q }, { to: q }] };
      const uids = ((await c.search(crit, { uid: true })) || []).sort((a, b) => a - b).slice(-50);
      if (uids.length) {
        for await (const m of c.fetch(uids.join(','), { envelope: true }, { uid: true })) {
          for (const a of [...(m.envelope.from || []), ...(m.envelope.to || []), ...(m.envelope.cc || [])]) {
            if (!a.address) continue;
            const hay = `${a.name || ''} ${a.address}`.toLowerCase();
            if (!hay.includes(needle)) continue;
            const k = a.address.toLowerCase();
            const cur = found.get(k) || { name: a.name || '', email: a.address, count: 0 };
            cur.count++;
            if (!cur.name && a.name) cur.name = a.name;
            found.set(k, cur);
          }
        }
      }
    } finally {
      lock.release();
    }
    return [...found.values()].sort((a, b) => b.count - a.count).slice(0, 5);
  });
}

// Отправка. replyToUid — ответ на письмо из входящих (сохранит цепочку и «Re:»).
async function sendEmail(cfg, { to, subject, text, replyToUid, attachments } = {}) {
  if (cfg.off) throw new MailError('Модуль Gmail не подключён. Откройте настройки (⚙) → Модули → Шаблоны → Gmail → «Подключить».');
  if (!cfg.email || !cfg.password) throw new MailError('Почта не настроена.');
  const hasFiles = Array.isArray(attachments) && attachments.length > 0;
  if (!to || (!String(text || '').trim() && !hasFiles)) throw new MailError('Нужны адресат и текст письма.');
  const headers = {};
  if (replyToUid) {
    const orig = await readEmail(cfg, { uid: replyToUid, markRead: false });
    if (orig.messageId) {
      headers.inReplyTo = orig.messageId;
      headers.references = [...orig.references, orig.messageId];
    }
    if (!subject) subject = /^re:/i.test(orig.subject) ? orig.subject : 'Re: ' + orig.subject;
  }
  const t = nodemailer.createTransport({
    ...SMTP,
    auth: { user: cfg.email, pass: cfg.password },
    tls: env.VA_IMAP_INSECURE ? { rejectUnauthorized: false } : undefined
  });
  try {
    const info = await t.sendMail({
      from: cfg.name ? { name: cfg.name, address: cfg.email } : cfg.email,
      to, subject: subject || (hasFiles ? '' : '(без темы)'), text: text || '', ...headers,
      ...(Array.isArray(attachments) && attachments.length ? { attachments } : {})
    });
    return { messageId: info.messageId, accepted: info.accepted };
  } catch (e) {
    throw new MailError(explain(e));
  } finally {
    t.close();
  }
}

async function testLogin(cfg) {
  return withClient(cfg, async (c) => {
    const st = await c.status('INBOX', { unseen: true, messages: true });
    return { messages: st.messages, unseen: st.unseen };
  });
}

// ---------- Слежение за новыми письмами (IMAP IDLE) ----------
// Держит одно соединение с INBOX; сервер сам сообщает о новом письме, опросов нет.
class Watcher {
  constructor(getCfg, onNew, log = () => {}, { primaryOnly = true } = {}) {
    this.getCfg = getCfg;
    this.primaryOnly = primaryOnly;
    this.onNew = onNew;
    this.log = log;
    this.client = null;
    this.stopped = true;
    this.lastUid = 0;
    this.retry = 0;
    this.chain = Promise.resolve();
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this._connect();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    const c = this.client;
    this.client = null;
    if (c) { try { await c.logout(); } catch (_) { c.close(); } }
  }

  _schedule() {
    if (this.stopped) return;
    const delay = [5, 15, 30, 60, 120][Math.min(this.retry++, 4)] * 1000;
    this.timer = setTimeout(() => this._connect(), delay);
  }

  async _connect() {
    if (this.stopped) return;
    let c;
    try {
      // IDLE сразу после подключения (по умолчанию imapflow ждёт 15 с) и перезапуск каждые 5 минут —
      // Gmail сам рвёт IDLE примерно через 29 минут.
      c = newClient(this.getCfg(), { autoIdleDelay: 300, maxIdleTime: 5 * 60 * 1000 });
      this.client = c;
      c.on('error', (e) => this.log('mail watcher error: ' + e.message));
      c.on('close', () => { if (this.client === c) { this.client = null; this._schedule(); } });
      await c.connect();
      const box = await c.mailboxOpen('INBOX');
      // Первый запуск — запоминаем, с какого uid начинаются «новые». После переподключения догоняем пропущенное.
      if (!this.lastUid) this.lastUid = box.uidNext;
      this.retry = 0;
      c.on('exists', () => { this.chain = this.chain.then(() => this._check(c)).catch((e) => this.log('mail check: ' + e.message)); });
      await this._check(c);
    } catch (e) {
      this.log('mail watcher connect: ' + explain(e));
      if (c && this.client === c) { this.client = null; try { c.close(); } catch (_) {} this._schedule(); }
    }
  }

  async _check(c) {
    if (this.stopped || c !== this.client) return;
    const uids = ((await c.search({ uid: `${this.lastUid}:*` }, { uid: true })) || []).filter((u) => u >= this.lastUid);
    if (!uids.length) return;
    let fresh = [];
    for await (const m of c.fetch(uids.join(','), { envelope: true, flags: true }, { uid: true })) {
      if (m.uid < this.lastUid) continue;
      if (!m.flags.has('\\Seen')) fresh.push({ uid: m.uid, from: addrList(m.envelope.from), subject: m.envelope.subject || '(без темы)' });
    }
    // Только вкладка «Основные»: промоакции, соцсети, оповещения и форумы не пересказываем.
    if (this.primaryOnly && fresh.length && c.capabilities.has('X-GM-EXT-1')) {
      try {
        const found = await c.search({ uid: fresh.map((f) => f.uid).join(','), gmraw: 'category:primary' }, { uid: true });
        if (!Array.isArray(found)) throw new Error('сервер не поддерживает поиск по категориям');
        const ok = new Set(found);
        const skipped = fresh.filter((f) => !ok.has(f.uid));
        if (skipped.length) this.log(`mail: пропущено не из «Основных»: ${skipped.length}`);
        fresh = fresh.filter((f) => ok.has(f.uid));
      } catch (e) {
        this.log('mail: фильтр категорий недоступен: ' + e.message); // тогда пересказываем всё
      }
    }
    this.lastUid = Math.max(this.lastUid, ...uids) + 1;
    fresh.sort((a, b) => a.uid - b.uid);
    for (const f of fresh) this.onNew(f);
  }
}

module.exports = { listEmails, readEmail, findContact, sendEmail, testLogin, Watcher, MailError };
