// Скинпаки аватара.
// Встроенные — папки <app>/avatars/default и src/avatar-packs/* (эти приходят с обновлениями программы). Остальные — ZIP-файлы в папке пользователя (<userData>/avatars: не трогается при обновлении).
// Внутри ZIP — GIF «<состояние>_<1..4>.gif» (можно в одной вложенной папке) и необязательный pack.json. Ничего не распаковывается на диск.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const STATES = ['idle', 'talk', 'laugh', 'sad', 'read', 'search', 'mail', 'curious'];
const MAX_FILE = 6 * 1024 * 1024;
const MAX_ZIP = 120 * 1024 * 1024;

// Минимальное чтение ZIP: центральный каталог → записи → содержимое (stored/deflate).
function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('не ZIP');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const flags = buf.readUInt16LE(p + 8);
    const name = buf.slice(p + 46, p + 46 + nl).toString(flags & 0x800 ? 'utf8' : 'latin1');
    out.push({ name, method, csize, usize, off });
    p += 46 + nl + el + cl;
  }
  return out;
}
function zipRead(buf, e) {
  if (e.usize > MAX_FILE) return null;
  const nl = buf.readUInt16LE(e.off + 26), el = buf.readUInt16LE(e.off + 28);
  const start = e.off + 30 + nl + el;
  const raw = buf.slice(start, start + e.csize);
  if (e.method === 0) return raw;
  if (e.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: MAX_FILE });
  return null;
}

const zipCache = new Map(); // путь → { key, pack }
function readZipPack(file) {
  const st = fs.statSync(file);
  const key = st.mtimeMs + ':' + st.size;
  const c = zipCache.get(file);
  if (c && c.key === key) return c.pack;
  let pack = null;
  if (st.size <= MAX_ZIP) {
    try {
      const buf = fs.readFileSync(file);
      const states = {};
      let meta = {};
      for (const e of zipEntries(buf)) {
        if (e.name.endsWith('/')) continue;
        const base = e.name.split('/').pop().toLowerCase();
        const m = base.match(/^([a-z]+)_([1-9])\.gif$/);
        if (m && STATES.includes(m[1])) (states[m[1]] = states[m[1]] || []).push({ base, e });
        else if (base === 'pack.json') { try { meta = JSON.parse(zipRead(buf, e).toString('utf8')); } catch (_) {} }
      }
      if (states.idle) {
        for (const k of Object.keys(states)) states[k].sort((a, b) => a.base.localeCompare(b.base));
        const id = 'user:' + path.basename(file);
        pack = { id, name: String(meta.name || path.basename(file, path.extname(file))), author: String(meta.author || ''), source: 'user', file, states };
      }
    } catch (_) { pack = null; }
  }
  zipCache.set(file, { key, pack });
  return pack;
}

function scanBuiltin(root) {
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return []; }
  const out = [];
  for (const d of dirs) {
    const dir = path.join(root, d.name);
    let files = [];
    try { files = fs.readdirSync(dir); } catch (_) { continue; }
    const states = {};
    for (const f of files) {
      const m = f.toLowerCase().match(/^([a-z]+)_([1-9])\.gif$/);
      if (m && STATES.includes(m[1])) (states[m[1]] = states[m[1]] || []).push({ base: f, path: path.join(dir, f) });
    }
    if (!states.idle) continue;
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'pack.json'), 'utf8')); } catch (_) {}
    for (const k of Object.keys(states)) states[k].sort((a, b) => a.base.localeCompare(b.base));
    out.push({ id: d.name, name: String(meta.name || d.name), author: String(meta.author || ''), source: 'builtin', states });
  }
  return out;
}

function scanZips(root) {
  let files = [];
  try { files = fs.readdirSync(root).filter((f) => /\.zip$/i.test(f)); } catch (_) { return []; }
  return files.map((f) => readZipPack(path.join(root, f))).filter(Boolean);
}

class AvatarPacks {
  constructor(builtinRoot, userRoot) {
    this.builtinRoots = Array.isArray(builtinRoot) ? builtinRoot : [builtinRoot];
    this.userRoot = userRoot;
    try { fs.mkdirSync(userRoot, { recursive: true }); } catch (_) {}
  }

  _all() {
    const seen = new Set();
    const builtin = this.builtinRoots.flatMap((r) => scanBuiltin(r)).filter((p) => !seen.has(p.id) && seen.add(p.id));
    return [...builtin, ...scanZips(this.userRoot)];
  }

  list() {
    return this._all()
      .sort((a, b) => (b.id === 'default') - (a.id === 'default')) // встроенный по умолчанию — первым
      .map(({ id, name, author, source, states }) => ({ id, name, author, source, counts: Object.fromEntries(STATES.map((s) => [s, (states[s] || []).length])) }));
  }

  // Все GIF скинпака как data:-URL (окну так проще: не нужен доступ к файлам).
  load(id) {
    const all = this._all();
    const p = all.find((x) => x.id === id) || all.find((x) => x.id === 'default') || all[0];
    if (!p) return null;
    const states = {};
    let zbuf = null;
    if (p.source === 'user') { try { zbuf = fs.readFileSync(p.file); } catch (_) { return null; } }
    for (const [st, items] of Object.entries(p.states)) {
      states[st] = items.map((it) => {
        try {
          let data;
          if (p.source === 'user') data = zipRead(zbuf, it.e);
          else { if (fs.statSync(it.path).size > MAX_FILE) return null; data = fs.readFileSync(it.path); }
          return data ? 'data:image/gif;base64,' + data.toString('base64') : null;
        } catch (_) { return null; }
      }).filter(Boolean);
    }
    return { id: p.id, name: p.name, states };
  }
}

module.exports = { AvatarPacks, STATES };
