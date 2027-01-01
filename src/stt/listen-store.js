// История чатов «Прослушивания» (модуль Messaging): только текст с переводом, звук не сохраняется.
//   <папка>/<id>/meta.json — название, время и реплики. Хранится только на компьютере пользователя.
const fs = require('fs');
const path = require('path');

const ID = /^\d{8}-\d{6}(-\d+)?$/;

class Session {
  constructor(dir, id, meta, onError) {
    this.dir = dir; this.id = id; this.meta = meta; this.onError = onError || (() => {});
    fs.mkdirSync(dir, { recursive: true });
    this.save();
  }
  line({ id, who, text, at, tr }) { this.meta.lines.push({ id, who, text, at, ...(tr ? { tr: '' } : {}) }); this.later(); }
  translate(id, text) { const l = this.meta.lines.find((x) => x.id === id); if (l) { l.tr = text; this.later(); } }
  later() { if (!this.timer) this.timer = setTimeout(() => this.save(), 1500); }
  save() {
    clearTimeout(this.timer); this.timer = null;
    if (this.gone || !fs.existsSync(this.dir)) return;
    try { const f = path.join(this.dir, 'meta.json'); fs.writeFileSync(f + '.tmp', JSON.stringify(this.meta)); fs.renameSync(f + '.tmp', f); } catch (e) { this.onError(e); }
  }
  // true — чат сохранён; чат без единого слова не храним
  finish() {
    if (!this.meta.lines.length) { this.discard(); return false; }
    this.meta.seconds = Math.round((Date.now() - this.meta.startedAt) / 1000); this.meta.done = true; this.save();
    return true;
  }
  discard() { this.gone = true; clearTimeout(this.timer); fs.rmSync(this.dir, { recursive: true, force: true }); }
}

// Программа закрылась посреди разговора — длину берём по последней реплике.
const length = (m) => { if (m.done) return m.seconds; const l = m.lines.at(-1); return l ? Math.max(0, Math.round((l.at - m.startedAt) / 1000)) : 0; };

// Речь приходит кусками по несколько слов: для чтения склеиваем подряд идущие куски одного человека в абзацы.
const PART_WORDS = 45;
function joined(lines) {
  const out = []; let cur = null;
  for (const l of lines) {
    const n = l.text.split(/\s+/).length;
    if (!cur || cur.who !== l.who || cur.n >= PART_WORDS) { cur = { who: l.who, at: l.at, n: 0, text: [], tr: [], notes: [], has: false }; out.push(cur); }
    cur.n += n; cur.text.push(l.text);
    const [main, ...notes] = (l.tr === undefined ? l.text : l.tr).split('💬').map((x) => x.trim());
    if (l.tr !== undefined) cur.has = true;
    if (main) cur.tr.push(main); for (const x of notes) if (x && !cur.notes.includes(x)) cur.notes.push(x);
  }
  return out.map((c) => ({ who: c.who, at: c.at, text: c.text.join(' '), ...(c.has ? { tr: [c.tr.join(' '), ...c.notes.map((x) => '💬 ' + x)].join(' ').trim() } : {}) }));
}

class ListenStore {
  constructor(root) { this.root = root; }
  dir(id) { if (!ID.test(String(id))) throw new Error('Нет такого чата.'); return path.join(this.root, id); }
  read(id) { return JSON.parse(fs.readFileSync(path.join(this.dir(id), 'meta.json'), 'utf8')); }

  begin({ title, onError }) {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    const base = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    let id = base; for (let i = 2; fs.existsSync(path.join(this.root, id)); i++) id = base + '-' + i;
    return new Session(path.join(this.root, id), id, { v: 2, title, startedAt: d.getTime(), seconds: 0, lines: [] }, onError);
  }

  list() {
    let ids = []; try { ids = fs.readdirSync(this.root).filter((x) => ID.test(x)); } catch (_) {}
    return ids.map((id) => { try { const m = this.read(id); return { id, title: m.title, startedAt: m.startedAt, seconds: length(m), lines: m.lines.length }; } catch (_) { return null; } })
      .filter(Boolean).sort((a, b) => b.startedAt - a.startedAt);
  }
  get(id) { const m = this.read(id); return { id, title: m.title, startedAt: m.startedAt, seconds: length(m), lines: joined(m.lines) }; }
  rename(id, title) { const m = this.read(id); m.title = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120) || m.title; fs.writeFileSync(path.join(this.dir(id), 'meta.json'), JSON.stringify(m)); return m.title; }
  remove(id) { fs.rmSync(this.dir(id), { recursive: true, force: true }); }
  text(id) {
    const m = this.read(id), time = (at) => new Date(at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
    return `${m.title}\r\n${new Date(m.startedAt).toLocaleString('ru')}\r\n\r\n` + joined(m.lines).map((l) => `[${time(l.at)}] ${l.who === 'them' ? 'Собеседник' : 'Вы'}: ${l.text}` + (l.tr ? `\r\n    ${l.tr}` : '')).join('\r\n\r\n') + '\r\n';
  }
}

module.exports = { ListenStore, Session, joined };
