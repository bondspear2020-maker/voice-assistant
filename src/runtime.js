'use strict';
// Какую версию кода запускать. Установленная программа лежит в Program Files (писать туда без администратора нельзя),
// поэтому обновления скачиваются в папку пользователя: %APPDATA%\<программа>\updates\<версия>\ — там те же src и package.json.
// При запуске берём самую свежую подходящую версию; если она не стартует (не подтвердила запуск дважды подряд
// или упала при загрузке) — помечаем плохой и возвращаемся к установленной.
// Этот файл выполняется из установленной копии, поэтому должен оставаться простым и надёжным.
const fs = require('fs');
const path = require('path');

const BASE_APP = path.join(__dirname, '..'); // resources/app установленной программы
const MAX_TRIES = 2; // столько запусков без подтверждения — и версия считается плохой

const cmp = (a, b) => {
  const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  return 0;
};
const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return dflt; } };
const sameDeps = (a, b) => JSON.stringify(Object.entries(a || {}).sort()) === JSON.stringify(Object.entries(b || {}).sort());

function paths(userData) {
  const dir = path.join(userData, 'updates');
  return { dir, state: path.join(dir, 'state.json') };
}
function loadState(userData) {
  const s = readJson(paths(userData).state, {});
  return { active: s.active || null, confirmed: !!s.confirmed, tries: s.tries || 0, bad: Array.isArray(s.bad) ? s.bad : [], prev: s.prev || null };
}
function saveState(userData, st) {
  const p = paths(userData);
  try { fs.mkdirSync(p.dir, { recursive: true }); fs.writeFileSync(p.state + '.tmp', JSON.stringify(st, null, 2)); fs.renameSync(p.state + '.tmp', p.state); } catch (_) {}
}

// Вместо плохой версии — предыдущая рабочая скачанная (если есть), иначе установленная.
function fallBack(userData, st) {
  const prev = st.prev;
  st.prev = null;
  if (prev && prev !== st.active && !st.bad.includes(prev) && fs.existsSync(path.join(paths(userData).dir, prev, 'src', 'app-mode.js'))) {
    st.active = prev; st.confirmed = true; st.tries = 0;
  } else { st.active = null; st.confirmed = false; st.tries = 0; }
}

const basePkg = () => readJson(path.join(BASE_APP, 'package.json'), {});

// Подходит ли скачанная версия к установленной оболочке: та же основная версия Electron и те же библиотеки (node_modules берутся из установки).
function compatible(manifest, electronVersion = process.versions.electron) {
  const base = basePkg();
  const major = String(electronVersion || '').split('.')[0];
  if (!manifest) return { ok: false, why: 'нет описания версии' };
  if (String(manifest.electron) !== major) return { ok: false, why: `нужна другая версия оболочки (Electron ${manifest.electron}, установлена ${major})` };
  if (!sameDeps(manifest.deps, base.dependencies)) return { ok: false, why: 'изменились библиотеки программы' };
  return { ok: true };
}

// Вызывается при запуске. Возвращает, откуда грузить код.
function pick(userData, electronVersion) {
  const base = basePkg();
  const rt = { updated: false, version: base.version, src: path.join(BASE_APP, 'src'), app: BASE_APP, baseApp: BASE_APP, baseVersion: base.version, userData };
  const st = loadState(userData);
  if (!st.active) return rt;
  const dir = path.join(paths(userData).dir, st.active);
  const manifest = readJson(path.join(dir, 'manifest.json'), null);
  const drop = (bad) => {
    if (bad && !st.bad.includes(st.active)) st.bad.push(st.active);
    if (bad) fallBack(userData, st); else { st.active = null; st.confirmed = false; st.tries = 0; }
    saveState(userData, st);
  };
  // Установили полный установщик той же или более новой версии — скачанная больше не нужна.
  if (cmp(st.active, base.version) <= 0) { drop(false); return rt; }
  if (st.bad.includes(st.active) || !fs.existsSync(path.join(dir, 'src', 'app-mode.js')) || !compatible(manifest, electronVersion).ok) { drop(false); return rt; }
  if (!st.confirmed) {
    if (st.tries >= MAX_TRIES) { drop(true); return st.active ? pick(userData, electronVersion) : rt; }
    st.tries++;
    saveState(userData, st);
  }
  return { ...rt, updated: true, version: st.active, src: path.join(dir, 'src'), app: dir };
}

// Программа запустилась нормально — версию больше не откатываем.
function confirm(userData, version) {
  const st = loadState(userData);
  if (st.active && st.active === version && !st.confirmed) { st.confirmed = true; st.tries = 0; saveState(userData, st); }
}
// Версия упала при загрузке — больше её не берём.
function markBad(userData, version) {
  const st = loadState(userData);
  if (version && !st.bad.includes(version)) st.bad.push(version);
  if (st.active === version) fallBack(userData, st);
  saveState(userData, st);
}
// Новая скачанная версия становится активной со следующего запуска.
function activate(userData, version) {
  const st = loadState(userData);
  st.prev = st.active && st.confirmed ? st.active : st.prev;
  st.active = version; st.confirmed = false; st.tries = 0;
  st.bad = st.bad.filter((v) => v !== version);
  saveState(userData, st);
}

// Файл из скачанной версии, а если его там нет (модель речи, аватары) — из установленной.
function resolve(rt, rel) {
  if (rt && rt.updated) { const p = path.join(rt.app, rel); if (fs.existsSync(p)) return p; }
  return path.join((rt && rt.baseApp) || BASE_APP, rel);
}

module.exports = { pick, confirm, markBad, activate, compatible, resolve, cmp, paths, loadState, saveState, basePkg, BASE_APP };
