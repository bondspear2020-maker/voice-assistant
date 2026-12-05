'use strict';
// Обновление программы с GitHub. Каждая версия — релиз в репозитории (тег v1.48.0) с двумя файлами:
//   app-1.48.0.json   — описание: версия, Electron, библиотеки, размер и sha256 архива;
//   app-1.48.0.tar.gz — код программы (src без модели речи, package.json).
// Скачанная версия распаковывается в %APPDATA%\<программа>\updates\1.48.0 и включается со следующего запуска
// (см. runtime.js). Если новой версии нужна другая оболочка Electron или другие библиотеки — сама не ставится,
// предлагаем скачать полный установщик из того же релиза.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const runtime = require('./runtime');

const UA = 'VoiceAssistant-Updater';
const MAX_SIZE = 100 * 1024 * 1024;

// ---------- tar (ustar) — своя маленькая распаковка, без сторонних библиотек ----------
function untar(buf) {
  const files = [];
  const str = (b, s, l) => b.toString('utf8', s, s + l).replace(/\0[\s\S]*$/, '');
  for (let off = 0; off + 512 <= buf.length;) {
    const h = buf.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const name = str(h, 0, 100), prefix = str(h, 345, 155);
    const size = parseInt(str(h, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    // контрольная сумма заголовка
    let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (sum !== parseInt(str(h, 148, 8).trim(), 8)) throw new Error('архив повреждён');
    const full = (prefix ? prefix + '/' : '') + name;
    off += 512;
    if (type === '0' || type === '\0') files.push({ name: full, data: buf.subarray(off, off + size) });
    else if (type === '5') files.push({ name: full, dir: true });
    off += Math.ceil(size / 512) * 512;
  }
  return files;
}
function safeRel(name) {
  const rel = path.normalize(String(name).replace(/^\.\//, '')).replace(/^[\\/]+/, '');
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) return null;
  return rel;
}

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

  // Есть ли новая версия. Ничего не скачивает, кроме описания.
  async check() {
    if (!this.repo) return (this.last = { status: 'off', current: this.current, text: 'Репозиторий обновлений не задан.' });
    let rel;
    try { rel = await this._get(`https://api.github.com/repos/${this.repo}/releases/latest`); } catch (e) {
      if (e.notFound) return (this.last = { status: 'none', current: this.current, text: 'Выпущенных версий пока нет.' });
      throw e;
    }
    const latest = String(rel.tag_name || '').replace(/^v/i, '');
    const base = { current: this.current, latest, url: rel.html_url, notes: String(rel.body || '').slice(0, 2000), checkedAt: Date.now() };
    if (!/^\d+\.\d+\.\d+$/.test(latest) || runtime.cmp(latest, this.current) <= 0) return (this.last = { ...base, status: 'none', text: `Установлена последняя версия (${this.current}).` });
    const st = runtime.loadState(this.userData);
    if (st.active === latest && fs.existsSync(path.join(this.dir(), latest, 'src', 'app-mode.js'))) return (this.last = { ...base, status: 'ready', text: `Версия ${latest} скачана — применится после перезапуска.` });
    const asset = (n) => (rel.assets || []).find((a) => a && a.name === n);
    const mfA = asset(`app-${latest}.json`), pkA = asset(`app-${latest}.tar.gz`);
    const setup = (rel.assets || []).find((a) => a && /setup.*\.(zip|exe)$/i.test(a.name));
    if (!mfA || !pkA) return (this.last = { ...base, status: 'incompatible', setupUrl: setup && setup.browser_download_url, text: `Есть версия ${latest}, но её нужно ставить полным установщиком.` });
    const manifest = await this._get(mfA.browser_download_url);
    const comp = runtime.compatible(manifest, this.electron);
    if (!comp.ok) return (this.last = { ...base, status: 'incompatible', why: comp.why, setupUrl: setup && setup.browser_download_url, text: `Есть версия ${latest}: ${comp.why} — нужен полный установщик.` });
    if (st.bad.includes(latest)) return (this.last = { ...base, status: 'bad', text: `Версия ${latest} не запустилась на этом компьютере и отключена.` });
    return (this.last = { ...base, status: 'available', manifest, packageUrl: pkA.browser_download_url, text: `Доступна версия ${latest}.` });
  }

  // Скачать, проверить и подготовить. Включится со следующего запуска.
  async install(info = this.last) {
    if (!info || info.status !== 'available') throw new Error('Нечего устанавливать.');
    const v = info.latest, mf = info.manifest || {};
    if (mf.version !== v) throw new Error('Описание версии не совпадает с релизом.');
    if (!(mf.size > 0 && mf.size <= MAX_SIZE)) throw new Error('Странный размер обновления.');
    const tgz = await this._get(info.packageUrl, 'buffer', 120000);
    if (tgz.length !== mf.size) throw new Error('Обновление скачалось не полностью.');
    const sha = crypto.createHash('sha256').update(tgz).digest('hex');
    if (sha !== String(mf.sha256).toLowerCase()) throw new Error('Контрольная сумма обновления не сходится — не устанавливаю.');
    const files = untar(zlib.gunzipSync(tgz));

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
    fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(mf, null, 2));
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

module.exports = { Updater, untar, safeRel };
