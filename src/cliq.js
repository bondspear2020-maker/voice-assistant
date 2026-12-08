'use strict';
// Zoho Cliq — только прослушивание: раз в N секунд спрашиваем MCP-сервер Zoho о новых сообщениях в отмеченных чатах.
// Нужны инструменты Cliq в Zoho MCP: list_chats (список чатов) и list_messages (сообщения чата). Ничего не отправляем.
// Ответы инструментов Zoho описаны не полностью — разбираем их терпимо (ищем массивы объектов с id/текстом/временем).
const zohoAuth = require('./zoho-auth');

// Имена у Zoho бывают с приставкой: «ZohoCliq_list_chats».
const NEED = {
  chats: /^(?:zoho_?cliq[_.-]*)?(list_?chats|listChats(V\d)?)$/i,
  messages: /^(?:zoho_?cliq[_.-]*)?(list_?messages|listMessages(V\d)?|get_?messages)$/i,
  send: /^(?:zoho_?cliq[_.-]*)?(send_?message_?to_?chat|postMessage(ToChat)?|post_?message_?in_?chat)$/i,
  channels: /^(?:zoho_?cliq[_.-]*)?(list_?channels|listChannels(V\d)?)$/i
};
// Инструменты, которые что-то меняют (удалить, отправить, изменить…) — прослушиванию не нужны.
const WRITE = /(delete|remove|send|post|update|create|forward|archive|leave|add_|add[A-Z]|pin|mute|approve|reject|join|bulk|fork)/i;

function findTools(tools) {
  const by = (re) => tools.find((t) => re.test(t.name));
  return { chats: by(NEED.chats), messages: by(NEED.messages), channels: by(NEED.channels), send: by(NEED.send) };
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
      } else if (want.text != null && /^(text|message|content|msg|body_?text)$/i.test(k) && (!p || p.type !== 'object')) {
        target[k] = want.text;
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

// Личный чат (двое) или групповой/канал.
const isDirect = (type) => /^(dm|direct|one.?to.?one|personal|private|im)$/i.test(String(type || ''));

// Имена: «Дмитрий» = «Dmitriy» = «Dmitry» (латиница/кириллица, регистр, ё).
const TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const latin = (x) => String(x || '').toLowerCase().replace(/[а-яё]/g, (c) => TR[c]).replace(/[^a-z0-9]+/g, ' ').trim()
  .replace(/kh/g, 'h').replace(/ks/g, 'x').replace(/[yj]/g, 'i').replace(/([a-z])\1+/g, '$1');
// Совпадает ли имя отправителя с одним из моих: по первому слову («Dmitriy Petrov» ~ «Дмитрий»).
function sameName(who, names) {
  const w = latin(who);
  if (!w) return false;
  const first = w.split(' ')[0];
  return names.some((n) => { const x = latin(n); return x && (x === w || x === first || x.split(' ')[0] === first && x.split(' ').length === 1); });
}
// Отмечен ли я: «@Дмитрий», «@Dmitriy», служебная метка Cliq «{@12345}» с моим id, поле mentions.
function mentionsMe(m, names, ids) {
  if ((m.mentions || []).some((x) => ids.has(String(x)))) return true;
  const t = String(m.raw || m.text || '');
  for (const id of ids) if (id && t.includes(id)) return true;
  const ats = (t.match(/@\[?[^\s@\],.!?:;]+(?:\s[A-ZА-ЯЁ][^\s@\],.!?:;]*)?/g) || []).map((a) => a.replace(/^@\[?/, ''));
  return ats.some((a) => sameName(a, names));
}

function parseChats(json) {
  return biggest(json).map((c) => ({
    id: str(c.chat_id || c.chatid || c.id),
    name: str(c.name || c.title || c.chat_name || (c.recipients_summary && c.recipients_summary.map((r) => r.name).join(', '))),
    type: str(c.chat_type || c.type),
    // тип из ответа, а если его нет — по числу участников (двое — личный)
    direct: (c.chat_type || c.type) ? isDirect(c.chat_type || c.type)
      : Number(c.participant_count || c.members_count || (Array.isArray(c.recipients_summary) ? c.recipients_summary.length : 0)) === 2,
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
    raw: JSON.stringify(m.content || m.text || ''),
    mentions: (Array.isArray(m.mentions) ? m.mentions : (m.content && Array.isArray(m.content.mentions) ? m.content.mentions : []))
      .map((x) => str(typeof x === 'object' ? (x.id || x.zuid || x.user_id) : x)).filter(Boolean),
    type: str(m.type)
  })).filter((m) => m.id && m.text);
}

class CliqWatcher {
  // conn() → { url, token } активного проекта Zoho MCP; onBatch({ chatId, name, messages }) — новые сообщения.
  // state — { lastSeen: { chatId: time } } (хранится в настройках, чтобы после перезапуска не читать старое).
  // getMeta() → { chatId: { alias, direct } } — что задал человек: русское имя чата и «личный / группа» (важнее того, что ответил Zoho).
  constructor({ conn, onBatch, getWatched, getMyName, getMeta = () => ({}), state, saveState, log = () => {} }) {
    Object.assign(this, { conn, onBatch, getWatched, getMyName, getMeta, state: state || { lastSeen: {} }, saveState, log });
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
      canSend: !!x.tools.send,
      write: cliq.filter((n) => WRITE.test(n)) };
  }

  async chats() {
    const x = await this.session();
    if (!x.tools.chats) throw new Error('На сервере Zoho MCP нет инструмента «Retrieve all direct chats» (list_chats) — добавьте его: Configure Tools → Zoho Cliq.');
    const r = await zohoAuth.callInSession(x.url, x.s, x.tools.chats.name, argsFor(x.tools.chats, { limit: 100 }));
    if (!r.ok) throw new Error(r.text || 'list_chats не ответил.');
    const list = parseChats(r.json);
    if (!list.length) throw new Error('list_chats ответил, но чатов в ответе не нашла: ' + String(r.text).slice(0, 200));
    this.state.types = Object.fromEntries(list.map((c) => [c.id, { direct: c.direct, name: c.name }]));
    if (this.saveState) this.saveState(this.state);
    return list;
  }

  // Все чаты из последнего списка (для «напиши в клик …»); пусто — загрузить.
  async allChats() {
    if (!this.state.types || !Object.keys(this.state.types).length) { try { await this.chats(); } catch (_) { return []; } }
    const meta = this.getMeta() || {};
    return Object.entries(this.state.types || {}).map(([id, c]) => ({ id, name: c.name, title: (meta[id] && meta[id].alias) || '', direct: meta[id] && typeof meta[id].direct === 'boolean' ? meta[id].direct : c.direct }));
  }

  // То же без сети — только то, что уже загружено (для фраз без слова «клик»).
  cachedChats() {
    const meta = this.getMeta() || {};
    return Object.entries(this.state.types || {}).map(([id, c]) => ({ id, name: c.name, title: (meta[id] && meta[id].alias) || '' }));
  }

  // Отправить сообщение в чат — инструментом «Post message in chat» (send_message_to_chat). Только по команде владельца.
  async send(chatId, text) {
    const x = await this.session();
    if (!x.tools.send) throw new Error('На сервере Zoho MCP нет инструмента «Post message in chat» (send_message_to_chat) — добавьте его: Configure Tools → Zoho Cliq.');
    const r = await zohoAuth.callInSession(x.url, x.s, x.tools.send.name, argsFor(x.tools.send, { chatId, text }));
    const SCOPE = 'Zoho не дал права на отправку: после добавления «Post message in chat» нужно войти заново — вкладка Zoho MCP → «Проверить connection» и в браузере разрешить доступ (право ZohoCliq.Webhooks.CREATE).';
    if (r.needAuth || /scope|oauth|unauthori|permission|forbidden|access.?denied/i.test(r.text || '')) throw new Error(SCOPE + (r.text ? ` Ответ Zoho: ${r.text}` : ''));
    if (!r.ok) throw new Error(`${r.text} (параметры инструмента: ${schemaHint(x.tools.send)})`);
    return true;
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
      // Мои имена (через запятую: «Дмитрий, Dmitriy») и мои id — их узнаём сами по личным чатам:
      // в личном чате двое, и тот, кто не собеседник, — это я.
      const names = String(this.getMyName() || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean);
      const ids = new Set(this.state.meIds || []);
      if (!this.state.types && x.tools.chats && watched.some((w) => w.direct == null)) { try { await this.chats(); } catch (_) {} }
      const types = this.state.types || {};
      let id = 10, changed = false;
      for (const w of watched) {
        const r = await zohoAuth.callInSession(x.url, x.s, x.tools.messages.name, argsFor(x.tools.messages, { chatId: w.id, limit: 20 }), id++);
        if (!r.ok) { this.log(`Cliq ${w.name}: ${r.text} (параметры инструмента: ${schemaHint(x.tools.messages)})`); continue; }
        const msgs = parseMessages(r.json).sort((a, b) => a.time - b.time);
        const mt = (this.getMeta() || {})[w.id] || {};
        const direct = typeof mt.direct === 'boolean' ? mt.direct : w.direct != null ? w.direct : !!(types[w.id] && types[w.id].direct);
        const other = (types[w.id] && types[w.id].name) || w.name; // в личном чате — имя собеседника
        if (direct) for (const m of msgs) {
          if (m.whoId && !sameName(m.who, [other]) && !ids.has(m.whoId)) { ids.add(m.whoId); this.state.meIds = [...ids]; changed = true; }
        }
        const mine = (m) => (m.whoId && ids.has(m.whoId)) || (names.length && sameName(m.who, names)) || (direct && m.who && !sameName(m.who, [other]));
        const last = Number(this.state.lastSeen[w.id] || 0);
        const top = msgs.reduce((t, m) => Math.max(t, m.time), last);
        if (!last) { this.state.lastSeen[w.id] = top || Date.now(); changed = true; continue; } // первый раз — только запомнить, старое не читаем
        // Личный чат — все сообщения собеседника; групповой и канал — только где отметили меня (@Дмитрий). Своё — никогда.
        const fresh = msgs.filter((m) => m.time > last && !mine(m) && (direct || mentionsMe(m, names, ids)));
        if (top > last) { this.state.lastSeen[w.id] = top; changed = true; }
        if (fresh.length) this.onBatch({ chatId: w.id, name: (mt.alias || '').split(/[,;]/)[0].trim() || w.name, direct, messages: fresh });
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

module.exports = { sameName, mentionsMe, latin, isDirect, WRITE, CliqWatcher, findTools, argsFor, schemaHint, parseChats, parseMessages };
