// Проекты Zoho MCP. Проект = имя + Server URL из Zoho MCP (в ссылке уже есть ключ доступа).
// Активен один проект: именно его MCP-сервер подключается к Claude. Логи ведутся отдельно по каждому проекту.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_PROJECTS = 20;
const LOG_DAYS = 30;
const cut = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

function validateUrl(url) {
  const u = String(url || '').trim();
  if (!u) throw new Error('Вставьте Server URL из Zoho MCP.');
  if (/\s/.test(u)) throw new Error('В ссылке не должно быть пробелов.');
  let p;
  try { p = new URL(u); } catch (_) { throw new Error('Это не ссылка. Нужна ссылка вида https://…zohomcp.com/mcp/…'); }
  if (p.protocol !== 'https:') throw new Error('Ссылка должна начинаться с https://');
  return u;
}
// В списке ссылку показываем замаскированной: ключ в ней — как пароль.
function maskUrl(url) {
  try { const p = new URL(url); return p.origin + '/…'; } catch (_) { return '…'; }
}

class ZohoProjects {
  // encrypt/decrypt — шифрование ссылки (Windows DPAPI через safeStorage).
  constructor({ dir, encrypt, decrypt }) {
    this.file = path.join(dir, 'zoho.json');
    this.logDir = path.join(dir, 'zoho-logs');
    this.encrypt = encrypt;
    this.decrypt = decrypt;
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (_) { this.data = {}; }
    if (!Array.isArray(this.data.projects)) this.data.projects = [];
    if (!this.data.projects.some((p) => p.id === this.data.activeId)) this.data.activeId = null;
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }

  _find(id) { return this.data.projects.find((p) => p.id === id); }
  _url(p) { return p.enc ? this.decrypt(p.url) : p.url; }

  list() {
    return {
      activeId: this.data.activeId,
      watch: !!this.data.watch,
      projects: this.data.projects.map((p) => ({ id: p.id, name: p.name, masked: maskUrl(this._url(p)), createdAt: p.createdAt, status: p.status || null }))
    };
  }

  add(name, url) {
    const n = cut(name, 40);
    if (!n) throw new Error('Введите имя проекта.');
    const u = validateUrl(url);
    if (this.data.projects.length >= MAX_PROJECTS) throw new Error(`Не больше ${MAX_PROJECTS} проектов.`);
    if (this.data.projects.some((p) => p.name.toLowerCase() === n.toLowerCase())) throw new Error('Проект с таким именем уже есть.');
    if (this.data.projects.some((p) => this._url(p) === u)) throw new Error('Эта ссылка уже добавлена в другой проект.');
    const enc = this.encrypt(u);
    const p = { id: crypto.randomBytes(3).toString('hex'), name: n, url: enc.value, enc: enc.encrypted, createdAt: new Date().toISOString() };
    this.data.projects.push(p);
    if (!this.data.activeId) this.data.activeId = p.id; // первый проект сразу выбран
    this._save();
    return p.id;
  }

  remove(id) {
    const i = this.data.projects.findIndex((p) => p.id === id);
    if (i < 0) return false;
    this.data.projects.splice(i, 1);
    if (this.data.activeId === id) this.data.activeId = null;
    this._save();
    try { fs.rmSync(path.join(this.logDir, id), { recursive: true, force: true }); } catch (_) {}
    return true;
  }

  // Переключение проекта = переключение MCP-сервера, с которым работает агент. null — выключить Zoho.
  setActive(id) {
    if (id && !this._find(id)) throw new Error('Проект не найден.');
    this.data.activeId = id || null;
    this._save();
    return this.data.activeId;
  }

  active() {
    const p = this._find(this.data.activeId);
    return p ? { id: p.id, name: p.name } : null;
  }

  // Для запроса к Claude: имя сервера уникально для проекта, поэтому записи разных проектов не смешиваются в истории.
  mcpServers() {
    const p = this._find(this.data.activeId);
    return p ? [{ type: 'url', url: this._url(p), name: 'zoho_' + p.id }] : [];
  }

  setWatch(v) { this.data.watch = !!v; this._save(); return this.data.watch; }

  url(id) { const p = this._find(id); return p ? this._url(p) : ''; }

  // Результат последней проверки соединения: { ok, text, tools, at }. Пока проверки не было, Zoho к запросам не подключается.
  status(id) { const p = this._find(id); return p && p.status ? p.status : null; }
  setStatus(id, st) { const p = this._find(id); if (p) { p.status = st; this._save(); } }

  // Токены входа (OAuth) проекта хранятся зашифрованными.
  getAuth(id) {
    const p = this._find(id);
    if (!p || !p.auth) return null;
    try { return JSON.parse(p.authEnc ? this.decrypt(p.auth) : p.auth); } catch (_) { return null; }
  }
  setAuth(id, obj) {
    const p = this._find(id);
    if (!p) return;
    if (!obj) { delete p.auth; delete p.authEnc; } else { const e = this.encrypt(JSON.stringify(obj)); p.auth = e.value; p.authEnc = e.encrypted; }
    this._save();
  }

  // ---- логи ----
  _logFile(projectId, date = new Date()) {
    const d = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    return path.join(this.logDir, projectId, d + '.jsonl');
  }

  // Запись одного вызова инструмента Zoho. Пишем в лог того проекта, чей сервер вызывали.
  record(projectId, { tool, input, ok, text }) {
    if (!this._find(projectId)) return;
    const f = this._logFile(projectId);
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), tool: cut(tool, 80), input: cut(JSON.stringify(input || {}), 300), ok: !!ok, text: cut(text, 300) }) + '\n');
      this._cleanup(projectId);
    } catch (_) {}
  }

  _cleanup(projectId) {
    const dir = path.join(this.logDir, projectId);
    const limit = Date.now() - LOG_DAYS * 86400000;
    try {
      for (const n of fs.readdirSync(dir)) {
        const t = Date.parse(n.slice(0, 10));
        if (t && t < limit) fs.rmSync(path.join(dir, n), { force: true });
      }
    } catch (_) {}
  }

  // Последние записи проекта за сегодня, новые сверху.
  logs(projectId, limit = 10) {
    if (!this._find(projectId)) return [];
    try {
      const lines = fs.readFileSync(this._logFile(projectId), 'utf8').split('\n').filter(Boolean);
      const out = [];
      for (const l of lines.slice(-limit).reverse()) { try { out.push(JSON.parse(l)); } catch (_) {} }
      return out;
    } catch (_) { return []; }
  }
}

module.exports = { ZohoProjects, validateUrl, maskUrl, cut };
