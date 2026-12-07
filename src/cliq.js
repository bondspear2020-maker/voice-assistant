'use strict';
// Zoho Cliq — только прослушивание: раз в N секунд спрашиваем MCP-сервер Zoho о новых сообщениях в отмеченных чатах.
// Нужны инструменты Cliq в Zoho MCP: list_chats (список чатов) и list_messages (сообщения чата). Ничего не отправляем.
// Ответы инструментов Zoho описаны не полностью — разбираем их терпимо (ищем массивы объектов с id/текстом/временем).
const zohoAuth = require('./zoho-auth');

// Имена у Zoho бывают с приставкой: «ZohoCliq_list_chats».
const NEED = {
  chats: /^(?:zoho_?cliq[_.-]*)?(list_?chats|listChats(V\d)?)$/i,
  messages: /^(?:zoho_?cliq[_.-]*)?(list_?messages|listMessages(V\d)?|get_?messages)$/i,
  channels: /^(?:zoho_?cliq[_.-]*)?(list_?channels|listChannels(V\d)?)$/i
};
// Инструменты, которые что-то меняют (удалить, отправить, изменить…) — прослушиванию не нужны.
const WRITE = /(delete|remove|send|post|update|create|forward|archive|leave|add_|add[A-Z]|pin|mute|approve|reject|join|bulk|fork)/i;

function findTools(tools) {
  const by = (re) => tools.find((t) => re.test(t.name));
  return { chats: by(NEED.chats), messages: by(NEED.messages), channels: by(NEED.channels) };
}

// Аргументы — по схеме инструмента, как бы ни назывался параметр и где бы он ни лежал:
// chat_id / chatId / CHAT_ID наверху или внутри «path_variables», «query_params» и т.п. (у Zoho MCP бывает вложенно).
function argsFor(tool, want) {
  const root = (tool && tool.inputSchema) || {};
  const out = {};
  let chatSet = false;
  const walk = (schema, target) => {
    const props = (schema && schema.properties) || {};
    for (const [k, p] of Object.entries(props)) {
      if (p && p.type === 'object' && p.properties) {
        const sub = {};
        walk(p, sub);
        if (Object.keys(sub).length) target[k] = sub;
      } else if (want.chatId != null && /^chat_?id$|^chatid$/i.test(k)) {
        target[k] = want.chatId; chatSet = true;
      } else if (want.limit != null && /^(limit|count|max|page_?size)$/i.test(k)) {
        target[k] = p && p.type === 'string' ? String(want.limit) : want.limit;
      }
    }
  };
  walk(root, out);
  if (want.chatId != null && !chatSet) {
    // параметр называется иначе (например, «id» или «chat») — берём первый подходящий наверху
    const k = Object.keys(root.properties || {}).find((n) => /chat|^id$/i.test(n));
    out[k || 'chat_id'] = want.chatId;
  }
  return out;
}
// Для сообщения об ошибке: какие параметры ждёт инструмент.
function schemaHint(tool) {
  const names = [];
  const walk = (s, pre) => { for (const [k, p] of Object.entries((s && s.properties) || {})) { if (p && p.properties) walk(p, pre + k + '.'); else names.push(pre + k); } };
  walk(tool && tool.inputSchema, '');
  return names.join(', ') || 'без параметров';
}

// Самый большой массив объектов в ответе (где бы он ни лежал: data, chats, messages, list…).
function arrays(v, out = []) {
  if (Array.isArray(v)) { if (v.some((x) => x && typeof x === 'object')) out.push(v); v.forEach((x) => arrays(x, out)); }
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => arrays(x, out));
  return out;
}
const biggest = (v) => arrays(v).sort((a, b) => b.length - a.length)[0] || [];
const str = (x) => (x == null ? '' : typeof x === 'object' ? '' : String(x));
const ms = (v) => { const n = Number(v); if (n) return n < 1e12 ? n * 1000 : n; const d = Date.parse(v); return Number.isFinite(d) ? d : 0; }; // мс, сек или ISO

function parseChats(json) {
  return biggest(json).map((c) => ({
    id: str(c.chat_id || c.chatid || c.id),
    name: str(c.name || c.title || c.chat_name || (c.recipients_summary && c.recipients_summary.map((r) => r.name).join(', '))),
    type: str(c.chat_type || c.type),
    modified: ms(c.last_modified_time || c.lastmodifiedtime || c.modified_time)
  })).filter((c) => c.id);
}

function msgText(m) {
  const c = m.content;
  if (c && typeof c === 'object') return str(c.text || c.message || (c.file && '[файл]') || (c.thumbnail && '[картинка]'));
  return str(c || m.text || m.message || m.msg);
}
function parseMessages(json) {
  return biggest(json).map((m) => ({
    id: str(m.id || m.message_id || m.msgid),
    time: ms(m.time || m.created_time || m.timestamp),
    who: str((m.sender && (m.sender.name || m.sender.display_name)) || m.sender_name || m.from || ''),
    whoId: str((m.sender && (m.sender.id || m.sender.zuid)) || m.sender_id || ''),
    text: msgText(m).trim(),
    type: str(m.type)
  })).filter((m) => m.id && m.text);
}

class CliqWatcher {
  // conn() → { url, token } активного проекта Zoho MCP; onBatch({ chatId, name, messages }) — новые сообщения.
  // state — { lastSeen: { chatId: time } } (хранится в настройках, чтобы после перезапуска не читать старое).
  constructor({ conn, onBatch, getWatched, getMyName, state, saveState, log = () => {} }) {
    Object.assign(this, { conn, onBatch, getWatched, getMyName, state: state || { lastSeen: {} }, saveState, log });
    this.timer = null; this.busy = false; this.lastError = '';
  }

  async session() {
    const c = await this.conn();
    if (!c || !c.url) throw new Error('Zoho не подключён: добавьте проект во вкладке Zoho и нажмите «Проверить».');
    const s = await zohoAuth.openSession(c.url, c.token);
    if (s.needAuth) throw new Error('Zoho просит войти заново: вкладка Zoho → «Проверить».');
    if (!s.ok) throw new Error(s.text);
    return { url: c.url, s, tools: findTools(s.tools), names: s.tools.map((t) => t.name) };
  }

  // Что есть на сервере: найденные инструменты и чего не хватает.
  async check() {
    const x = await this.session();
    const missing = [];
    if (!x.tools.chats) missing.push('«Retrieve all direct chats» (list_chats)');
    if (!x.tools.messages) missing.push('«Get Messages» (list_messages)');
    const cliq = x.names.filter((n) => /cliq|chat|message|channel|thread/i.test(n));
    return { ok: !missing.length, missing, total: x.names.length,
      used: [x.tools.chats, x.tools.messages].filter(Boolean).map((t) => t.name),
      write: cliq.filter((n) => WRITE.test(n)) };
  }

  async chats() {
    const x = await this.session();
    if (!x.tools.chats) throw new Error('На сервере Zoho MCP нет инструмента «Retrieve all direct chats» (list_chats) — добавьте его: Configure Tools → Zoho Cliq.');
    const r = await zohoAuth.callInSession(x.url, x.s, x.tools.chats.name, argsFor(x.tools.chats, { limit: 100 }));
    if (!r.ok) throw new Error(r.text || 'list_chats не ответил.');
    const list = parseChats(r.json);
    if (!list.length) throw new Error('list_chats ответил, но чатов в ответе не нашла: ' + String(r.text).slice(0, 200));
    return list;
  }

  // Один проход: новые сообщения во всех отмеченных чатах.
  async poll() {
    if (this.busy) return;
    const watched = this.getWatched();
    if (!watched.length) return;
    this.busy = true;
    try {
      const x = await this.session();
      if (!x.tools.messages) throw new Error('На сервере Zoho MCP нет инструмента «Get Messages» (list_messages) — добавьте его: Configure Tools → Zoho Cliq.');
      const me = String(this.getMyName() || '').trim().toLowerCase();
      let id = 10, changed = false;
      for (const w of watched) {
        const r = await zohoAuth.callInSession(x.url, x.s, x.tools.messages.name, argsFor(x.tools.messages, { chatId: w.id, limit: 20 }), id++);
        if (!r.ok) { this.log(`Cliq ${w.name}: ${r.text} (параметры инструмента: ${schemaHint(x.tools.messages)})`); continue; }
        const msgs = parseMessages(r.json).sort((a, b) => a.time - b.time);
        const last = Number(this.state.lastSeen[w.id] || 0);
        const top = msgs.reduce((t, m) => Math.max(t, m.time), last);
        if (!last) { this.state.lastSeen[w.id] = top || Date.now(); changed = true; continue; } // первый раз — только запомнить, старое не читаем
        const fresh = msgs.filter((m) => m.time > last && !(me && m.who.toLowerCase() === me));
        if (top > last) { this.state.lastSeen[w.id] = top; changed = true; }
        if (fresh.length) this.onBatch({ chatId: w.id, name: w.name, messages: fresh });
      }
      if (changed && this.saveState) this.saveState(this.state);
      this.lastError = '';
    } catch (e) {
      if (e.message !== this.lastError) this.log('Cliq: ' + e.message);
      this.lastError = e.message;
    } finally { this.busy = false; }
  }

  start(intervalSec = 30) {
    this.stop();
    const ms = Math.max(15, Number(intervalSec) || 30) * 1000;
    this.timer = setInterval(() => this.poll(), ms);
    setTimeout(() => this.poll(), 3000);
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

module.exports = { WRITE, CliqWatcher, findTools, argsFor, schemaHint, parseChats, parseMessages };
