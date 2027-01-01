// История «Прослушиваний»: звук и текст каждого разговора — папка на компьютере пользователя.
//   <папка>/<id>/meta.json — название, время, реплики с переводом и местом в записи; <папка>/<id>/audio.wav — звук обоих голосов.
// WAV 16 кГц моно: перематывается точно и не портится, если программа закрылась посреди записи (заголовок чинится при открытии).
const fs = require('fs');
const path = require('path');

const RATE = 16000;
const BPS = RATE * 2; // байт в секунду
const LAG = BPS * 2; // от одного из голосов нет данных дольше двух секунд — дальше пишем без него
const ID = /^\d{8}-\d{6}(-\d+)?$/;

function header(bytes) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(Math.min(36 + bytes, 0xffffffff), 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(BPS, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(Math.min(bytes, 0xffffffff), 40);
  return h;
}
function fixHeader(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r+'); const n = fs.fstatSync(fd).size - 44; const b = Buffer.alloc(4);
    if (n < 0) return 0;
    fs.readSync(fd, b, 0, 4, 40); if (b.readUInt32LE(0) !== n) fs.writeSync(fd, header(n), 0, 44, 0);
    return n / BPS;
  } catch (_) { return 0; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

// Складывает два голоса в одну дорожку.
function mix(a, b) {
  const n = Math.max(a.length, b.length) & ~1, out = Buffer.alloc(n);
  for (let i = 0; i < n; i += 2) {
    const v = (i + 1 < a.length ? a.readInt16LE(i) : 0) + (i + 1 < b.length ? b.readInt16LE(i) : 0);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, v)), i);
  }
  return out;
}

class Session {
  constructor(dir, id, meta, onError) {
    this.dir = dir; this.id = id; this.meta = meta; this.onError = onError || (() => {});
    this.t0 = Date.now(); this.bytes = 0; this.q = { them: Buffer.alloc(0), me: Buffer.alloc(0) };
    fs.mkdirSync(dir, { recursive: true });
    if (meta.audio) { this.fd = fs.openSync(path.join(dir, 'audio.wav'), 'w'); fs.writeSync(this.fd, header(0)); }
    this.save();
  }

  // Место в записи, секунды: по самому звуку, поэтому совпадает с файлом; без звука — по часам.
  pos() { return this.meta.audio ? (this.bytes + Math.max(this.q.them.length, this.q.me.length)) / BPS : (Date.now() - this.t0) / 1000; }

  push(who, buf) {
    if (this.fd === undefined) return;
    const q = this.q; q[who] = Buffer.concat([q[who], buf]);
    const both = Math.min(q.them.length, q.me.length), top = Math.max(q.them.length, q.me.length);
    const n = Math.max(both, top > LAG ? top - LAG : 0) & ~1;
    if (n) this.write(n);
  }
  write(n) {
    const q = this.q, out = mix(q.them.subarray(0, n), q.me.subarray(0, n));
    q.them = q.them.subarray(n); q.me = q.me.subarray(n);
    try { fs.writeSync(this.fd, out); this.bytes += out.length; } catch (e) { this.closeAudio(); this.onError(e); } // диск полон и т.п. — текст пишем дальше
  }
  closeAudio() {
    if (this.fd === undefined) return;
    try { fs.writeSync(this.fd, header(this.bytes), 0, 44, 0); } catch (_) {}
    try { fs.closeSync(this.fd); } catch (_) {}
    this.fd = undefined;
  }

  line({ id, who, text, at, tr, t }) { this.meta.lines.push({ id, who, text, at, t: Math.round(Math.max(0, t) * 10) / 10, ...(tr ? { tr: '' } : {}) }); this.later(); }
  translate(id, text) { const l = this.meta.lines.find((x) => x.id === id); if (l) { l.tr = text; this.later(); } }
  later() { if (!this.timer) this.timer = setTimeout(() => this.save(), 1500); }
  save() {
    clearTimeout(this.timer); this.timer = null;
    if (this.gone || !fs.existsSync(this.dir)) return;
    try { const f = path.join(this.dir, 'meta.json'); fs.writeFileSync(f + '.tmp', JSON.stringify(this.meta)); fs.renameSync(f + '.tmp', f); } catch (e) { this.onError(e); }
  }
  // Возвращает true, если разговор сохранён; пустой (ни слова и короткий) не храним.
  finish() {
    if (this.fd !== undefined) { const top = Math.max(this.q.them.length, this.q.me.length) & ~1; if (top) this.write(top); }
    this.meta.seconds = Math.round(this.meta.audio ? this.bytes / BPS : (Date.now() - this.t0) / 1000);
    this.closeAudio();
    if (!this.meta.lines.length && (!this.meta.audio || this.meta.seconds < 10)) { this.discard(); return false; }
    this.meta.done = true; this.save();
    return true;
  }
  discard() { this.gone = true; clearTimeout(this.timer); this.closeAudio(); fs.rmSync(this.dir, { recursive: true, force: true }); }
}

const clock = (s) => { const p = (n) => String(n).padStart(2, '0'); s = Math.floor(s); const h = Math.floor(s / 3600); return (h ? h + ':' : '') + p(Math.floor(s / 60) % 60) + ':' + p(s % 60); };

class ListenStore {
  constructor(root) { this.root = root; }
  dir(id) { if (!ID.test(String(id))) throw new Error('Нет такой записи.'); return path.join(this.root, id); }
  read(id) { return JSON.parse(fs.readFileSync(path.join(this.dir(id), 'meta.json'), 'utf8')); }
  audio(id) { const f = path.join(this.dir(id), 'audio.wav'); return fs.existsSync(f) ? f : ''; }

  begin({ title, audio = true, onError }) {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    const base = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    let id = base; for (let i = 2; fs.existsSync(path.join(this.root, id)); i++) id = base + '-' + i;
    return new Session(path.join(this.root, id), id, { v: 1, title, startedAt: d.getTime(), seconds: 0, audio: !!audio, lines: [] }, onError);
  }

  list() {
    let ids = []; try { ids = fs.readdirSync(this.root).filter((x) => ID.test(x)); } catch (_) {}
    return ids.map((id) => { try { const m = this.read(id); return { id, title: m.title, startedAt: m.startedAt, seconds: m.done ? m.seconds : this.length(id, m), audio: !!this.audio(id), lines: m.lines.length }; } catch (_) { return null; } })
      .filter(Boolean).sort((a, b) => b.startedAt - a.startedAt);
  }
  // Программа закрылась посреди разговора: длину берём из самого файла.
  length(id, m) { const f = this.audio(id); if (f) { try { return Math.max(0, Math.round((fs.statSync(f).size - 44) / BPS)); } catch (_) {} } const l = m.lines.at(-1); return l ? Math.round(l.t) : 0; }
  get(id, { busy = false } = {}) {
    const m = this.read(id), f = this.audio(id);
    if (f && !m.done && !busy) fixHeader(f);
    return { id, title: m.title, startedAt: m.startedAt, seconds: m.done ? m.seconds : this.length(id, m), lines: m.lines, file: f };
  }
  rename(id, title) { const m = this.read(id); m.title = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120) || m.title; fs.writeFileSync(path.join(this.dir(id), 'meta.json'), JSON.stringify(m)); return m.title; }
  remove(id) { fs.rmSync(this.dir(id), { recursive: true, force: true }); }
  text(id) {
    const m = this.read(id);
    return `${m.title}\r\n${new Date(m.startedAt).toLocaleString('ru')}\r\n\r\n` + m.lines.map((l) => `[${clock(l.t)}] ${l.who === 'them' ? 'Собеседник' : 'Вы'}: ${l.text}` + (l.tr ? `\r\n    ${l.tr}` : '')).join('\r\n\r\n') + '\r\n';
  }
}

module.exports = { ListenStore, Session, mix, header, fixHeader, clock };
