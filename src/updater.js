'use strict';
// Обновление программы с GitHub. Версия = метка (тег) в репозитории: v1.48.0, v1.49.0 …
// Программа смотрит список меток, берёт самую новую, читает её package.json (версия, Electron, библиотеки)
// и скачивает архив кода этой метки, который GitHub собирает сам (codeload.github.com). Из архива берутся
// только package.json и src/ (модель речи и библиотеки — из установленной программы).
// Скачанная версия распаковывается в %APPDATA%\VoiceAssistant\updates\1.48.0 и включается со следующего запуска
// (см. runtime.js). Если новой версии нужна другая оболочка Electron или другие библиотеки — сама не ставится:
// нужен полный установщик.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const runtime = require('./runtime');

const UA = 'VoiceAssistant-Updater';
const MAX_SIZE = 100 * 1024 * 1024;
const TAG = /^v(\d+\.\d+\.\d+)$/;

// ---------- tar — своя маленькая распаковка, без сторонних библиотек (ustar + pax/GNU длинные имена) ----------
function untar(buf) {
  const files = [];
  const str = (b, s, l) => b.toString('utf8', s, s + l).replace(/\0[\s\S]*$/, '');
  let nextPath = null;
  for (let off = 0; off + 512 <= buf.length;) {
    const h = buf.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (sum !== parseInt(str(h, 148, 8).trim(), 8)) throw new Error('архив повреждён');
    const size = parseInt(str(h, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    const data = buf.subarray(off + 512, off + 512 + size);
    const name = nextPath || ((str(h, 345, 155) ? str(h, 345, 155) + '/' : '') + str(h, 0, 100));
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') { // pax: длинное имя следующего файла
      const m = data.toString('utf8').match(/(?:^|\n)\d+ path=([^\n]*)\n/);
      nextPath = m ? m[1] : null; continue;
    }
    if (type === 'L') { nextPath = data.toString('utf8').replace(/\0[\s\S]*$/, ''); continue; } // GNU длинное имя
    nextPath = null;
    if (type === 'g') continue; // pax global (git archive кладёт туда id коммита)
    if (type === '0' || type === '\0') files.push({ name, data });
    else if (type === '5') files.push({ name, dir: true });
  }
  return files;
}
function safeRel(name) {
  const rel = path.normalize(String(name).replace(/^\.\//, '')).replace(/^[\\/]+/, '');
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) return null;
  return rel;
}
// Из package.json метки — то, что нужно для проверки совместимости.
const manifestOf = (pkg) => ({
  version: pkg.version,
  electron: String((pkg.devDependencies && pkg.devDependencies.electron) || '').replace(/^[^\d]*/, '').split('.')[0],
  deps: pkg.dependencies || {}
});

class Updater {
  constructor({ repo, userData, rt, fetchImpl, electronVersion } = {}) {
    this.repo = repo;
    this.userData = userData;
    this.rt = rt || { version: runtime.basePkg().version };
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.electron = electronVersion || process.versions.electron;
    this.last = null; // результат последней проверки
  }
  get current() { return this.rt.version; }
  dir() { return runtime.paths(this.userData).dir; }

  async _get(url, as = 'json', timeout = 20000) {
    let res;
    try {
      res = await this.fetch(url, { headers: { 'user-agent': UA, accept: as === 'json' && url.includes('api.github.com') ? 'application/vnd.github+json' : '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      throw new Error('Нет связи с GitHub: ' + (e.cause && e.cause.code ? e.cause.code : e.name === 'TimeoutError' ? 'не ответил вовремя' : e.message));
    }
    if (res.status === 404) { const e = new Error('Не найдено на GitHub.'); e.notFound = true; throw e; }
    if (res.status === 403 || res.status === 429) throw new Error('GitHub временно ограничил запросы — попробуйте позже.');
    if (!res.ok) throw new Error('GitHub ответил ' + res.status + '.');
    return as === 'json' ? res.json() : Buffer.from(await res.arrayBuffer());
  }

  // Есть ли новая версия. Ничего не скачивает, кроме списка меток и package.json.
  async check() {
    if (!this.repo) return (this.last = { status: 'off', current: this.current, text: 'Репозиторий обновлений не задан.' });
    const tags = await this._get(`https://api.github.com/repos/${this.repo}/tags?per_page=100`);
    const versions = (Array.isArray(tags) ? tags : []).map((t) => (String(t && t.name).match(TAG) || [])[1]).filter(Boolean).sort((a, b) => runtime.cmp(b, a));
    const latest = versions[0];
    const base = { current: this.current, latest: latest || null, url: `https://github.com/${this.repo}`, checkedAt: Date.now() };
    if (!latest) return (this.last = { ...base, status: 'none', text: 'Выпущенных версий пока нет.' });
    if (runtime.cmp(latest, this.current) <= 0) return (this.last = { ...base, status: 'none', text: `Установлена последняя версия (${this.current}).` });
    const st = runtime.loadState(this.userData);
    if (st.active === latest && fs.existsSync(path.join(this.dir(), latest, 'src', 'app-mode.js'))) return (this.last = { ...base, status: 'ready', text: `Версия ${latest} скачана — применится после перезапуска.` });
    if (st.bad.includes(latest)) return (this.last = { ...base, status: 'bad', text: `Версия ${latest} не запустилась на этом компьютере и отключена.` });
    const pkg = await this._get(`https://raw.githubusercontent.com/${this.repo}/v${latest}/package.json`);
    const manifest = manifestOf(pkg || {});
    if (manifest.version !== latest) return (this.last = { ...base, status: 'error', text: `Метка v${latest} не совпадает с версией в package.json (${manifest.version}).` });
    const comp = runtime.compatible(manifest, this.electron);
    if (!comp.ok) return (this.last = { ...base, status: 'incompatible', why: comp.why, text: `Есть версия ${latest}: ${comp.why} — её нужно поставить полным установщиком.` });
    return (this.last = { ...base, status: 'available', manifest, packageUrl: `https://codeload.github.com/${this.repo}/tar.gz/refs/tags/v${latest}`, text: `Доступна версия ${latest}.` });
  }

  // Скачать, проверить и подготовить. Включится со следующего запуска.
  async install(info = this.last) {
    if (!info || info.status !== 'available') throw new Error('Нечего устанавливать.');
    const v = info.latest, mf = info.manifest || {};
    if (mf.version !== v) throw new Error('Описание версии не совпадает.');
    const tgz = await this._get(info.packageUrl, 'buffer', 120000);
    if (!tgz.length || tgz.length > MAX_SIZE) throw new Error('Странный размер обновления.');
    let all;
    try { all = untar(zlib.gunzipSync(tgz)); } catch (e) { throw new Error('Архив обновления повреждён: ' + e.message); }
    // GitHub кладёт всё в папку «репозиторий-коммит/» — снимаем её; берём только package.json и src/
    const files = [];
    for (const f of all) {
      const rel = String(f.name).split('/').slice(1).join('/');
      if (rel === 'package.json' || (rel.startsWith('src/') && !rel.startsWith('src/models/'))) files.push({ ...f, name: rel });
    }

    const root = this.dir();
    const target = path.join(root, v), tmp = path.join(root, v + '.part');
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    for (const f of files) {
      const rel = safeRel(f.name);
      if (!rel) continue;
      const out = path.join(tmp, rel);
      if (f.dir) { fs.mkdirSync(out, { recursive: true }); continue; }
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, f.data);
    }
    let pkg = null; try { pkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')); } catch (_) {}
    if (!pkg || pkg.version !== v || !fs.existsSync(path.join(tmp, 'src', 'app-mode.js')) || !fs.existsSync(path.join(tmp, 'src', 'index.html'))) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw new Error('В обновлении не хватает файлов — не устанавливаю.');
    }
    const comp = runtime.compatible(manifestOf(pkg), this.electron);
    if (!comp.ok) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error(comp.why + ' — нужен полный установщик.'); }
    fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifestOf(pkg), null, 2));
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(tmp, target);
    runtime.activate(this.userData, v);
    this._cleanup();
    this.last = { ...info, status: 'ready', text: `Версия ${v} скачана — применится после перезапуска.` };
    return { ok: true, version: v };
  }

  // Оставляем запущенную, активную и предыдущую рабочую — остальные папки версий удаляем.
  _cleanup() {
    const st = runtime.loadState(this.userData);
    const keep = new Set([st.active, st.prev, this.rt.updated ? this.rt.version : null].filter(Boolean));
    let names = [];
    try { names = fs.readdirSync(this.dir()); } catch (_) { return; }
    for (const n of names) {
      if (n === 'state.json' || keep.has(n)) continue;
      if (!/^\d+\.\d+\.\d+(\.part)?$/.test(n)) continue;
      try { fs.rmSync(path.join(this.dir(), n), { recursive: true, force: true }); } catch (_) {}
    }
  }
}

module.exports = { Updater, untar, safeRel, manifestOf };
