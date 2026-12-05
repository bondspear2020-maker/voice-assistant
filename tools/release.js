#!/usr/bin/env node
'use strict';
// Сборка обновления для GitHub-релиза:
//   node tools/release.js [папка-вывода]
// Делает dist/app-<версия>.tar.gz (package.json + src без модели речи) и dist/app-<версия>.json (описание с sha256),
// и dist/notes-<версия>.md — текст релиза из changelog.js. Публикация: gh release create v<версия> dist/app-<версия>.* …
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const APP = path.join(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(APP, 'dist'));
const SKIP = [/^src[\\/]models([\\/]|$)/, /(^|[\\/])\.DS_Store$/, /(^|[\\/])Thumbs\.db$/];

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (SKIP.some((re) => re.test(r))) continue;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

// ustar: имя до 100 байт, длиннее — делим на prefix (до 155) и name.
function header(name, size) {
  const h = Buffer.alloc(512);
  let prefix = '', nm = name;
  if (Buffer.byteLength(name) > 100) {
    const i = name.lastIndexOf('/', name.length - 1);
    let cut = -1;
    for (let j = i; j > 0; j = name.lastIndexOf('/', j - 1)) {
      if (Buffer.byteLength(name.slice(j + 1)) <= 100 && Buffer.byteLength(name.slice(0, j)) <= 155) { cut = j; break; }
    }
    if (cut < 0) throw new Error('Слишком длинный путь: ' + name);
    prefix = name.slice(0, cut); nm = name.slice(cut + 1);
  }
  h.write(nm, 0, 100, 'utf8');
  h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136); // mtime 0 — архив одинаковый при одинаковых файлах
  h.write('        ', 148); h.write('0', 156);
  h.write('ustar\0', 257); h.write('00', 263);
  h.write(prefix, 345, 155, 'utf8');
  let sum = 0; for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
function tar(files) {
  const parts = [];
  for (const [name, data] of files) {
    parts.push(header(name, data.length), data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
  const v = pkg.version;
  const electron = String((pkg.devDependencies && pkg.devDependencies.electron) || '').replace(/^[^\d]*/, '').split('.')[0];
  if (!/^\d+\.\d+\.\d+$/.test(v) || !electron) throw new Error('Нет версии или Electron в package.json');
  const files = [['package.json', fs.readFileSync(path.join(APP, 'package.json'))]];
  for (const r of walk(APP, 'src')) files.push([r, fs.readFileSync(path.join(APP, r))]);
  for (const need of ['src/main.js', 'src/app-mode.js', 'src/index.html', 'src/runtime.js', 'src/updater.js']) {
    if (!files.some(([n]) => n === need)) throw new Error('Нет файла ' + need);
  }
  const tgz = zlib.gzipSync(tar(files), { level: 9 });
  const manifest = {
    version: v, electron, deps: pkg.dependencies || {}, size: tgz.length,
    sha256: crypto.createHash('sha256').update(tgz).digest('hex'), files: files.length, date: new Date().toISOString()
  };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `app-${v}.tar.gz`), tgz);
  fs.writeFileSync(path.join(OUT, `app-${v}.json`), JSON.stringify(manifest, null, 2));
  // Текст релиза — из журнала версий
  let notes = '';
  try {
    const log = require(path.join(APP, 'src', 'changelog.js'));
    const e = log.find((x) => x.version === v);
    const T = { new: 'Новое', change: 'Изменено', fix: 'Исправлено', remove: 'Убрано' };
    if (e) notes = e.items.map(([t, text]) => `- **${T[t] || t}:** ${text}`).join('\n');
  } catch (_) {}
  fs.writeFileSync(path.join(OUT, `notes-${v}.md`), notes || `Версия ${v}`);
  console.log(JSON.stringify({ version: v, dir: OUT, size: tgz.length, files: files.length, sha256: manifest.sha256 }));
}

if (require.main === module) main();
module.exports = { tar, walk };
