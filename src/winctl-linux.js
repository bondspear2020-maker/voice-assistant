'use strict';
// Окна на Linux (X11): список, закрыть программу, закрыть окна файлового менеджера — через wmctrl.
// Тот же интерфейс, что у winctl.js (Windows): listOpen, closeApp, closeFolders.
// На Wayland wmctrl видит только окна XWayland — об этом говорим в ошибке.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const plat = require('./platform-linux');

// Чужое не закрываем: оболочка рабочего стола, сам помощник и т.п.
const PROTECTED = ['gnome-shell', 'plasmashell', 'kwin_x11', 'kwin_wayland', 'xfwm4', 'xfce4-panel', 'cinnamon', 'mutter', 'xorg', 'xwayland', 'systemd', 'voice-assistant', 'voiceassistant', 'electron'];

function run(cmd, args, timeout = 8000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, out, errOut) => {
      if (err && err.code === 'ENOENT') return reject(new Error(NO_WMCTRL));
      if (err) return reject(new Error(String(errOut || err.message).trim()));
      resolve(String(out));
    });
  });
}
const NO_WMCTRL = 'Для управления окнами нужна программа wmctrl: sudo apt install wmctrl';
const wayland = () => /wayland/i.test(process.env.XDG_SESSION_TYPE || '') || !!process.env.WAYLAND_DISPLAY;

const comm = (pid) => { try { return fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim(); } catch (_) { return ''; } };

// wmctrl -lpx: <id> <desktop> <pid> <class> <host> <title>
async function windows() {
  const out = await run('wmctrl', ['-lpx']);
  const list = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+(\S+)\s+\S+\s?(.*)$/i);
    if (!m || m[2] === '-1') continue; // -1 — панели и рабочий стол
    const pid = Number(m[3]);
    const cls = m[4].toLowerCase();
    list.push({ id: m[1], pid, cls, name: comm(pid) || cls.split('.')[0], title: m[5] || '' });
  }
  return list;
}
const isFm = (w) => plat.FILE_MANAGERS.some((f) => w.cls.includes(f) || w.name.toLowerCase() === f);

async function listOpen() {
  const ws = await windows();
  return {
    apps: ws.filter((w) => !isFm(w)).map((w) => ({ name: w.name, pid: w.pid, title: w.title })),
    folders: ws.filter(isFm).map((w) => ({ title: w.title, path: null }))
  };
}

function listApps(apps) { return apps.map((a) => `${a.name} (PID ${a.pid}): ${a.title}`).join('\n'); }
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function closeApp({ name, pid, force } = {}) {
  let ws;
  try { ws = await windows(); } catch (e) { if (force && name) ws = []; else throw e; }
  let hits;
  if (pid) hits = ws.filter((w) => w.pid === Number(pid));
  else {
    const names = plat.procNames(name).map((n) => n.toLowerCase());
    const n = String(name || '').toLowerCase();
    hits = ws.filter((w) => names.includes(w.name.toLowerCase()) || names.some((x) => w.cls.split('.').includes(x)));
    if (!hits.length && n.length >= 3) hits = ws.filter((w) => w.title.toLowerCase().includes(n));
  }
  hits = hits.filter((w) => !PROTECTED.includes(w.name.toLowerCase()) && w.pid !== process.pid);
  const label = name || (hits[0] && hits[0].name) || `PID ${pid}`;
  if (!hits.length) {
    const apps = ws.filter((w) => !isFm(w));
    throw new Error(`Не нашла открытую программу «${label}».` + (wayland() ? ' (На Wayland видны не все окна — для полного управления выберите сеанс X11.)' : '') +
      (apps.length ? ` Открыто сейчас:\n${listApps(apps)}` : ''));
  }
  const pids = [...new Set(hits.map((w) => w.pid))];
  if (force) {
    for (const p of pids) { try { process.kill(p, 'SIGKILL'); } catch (_) {} }
    await sleep(500);
    const left = pids.filter(alive);
    return left.length ? `Не удалось завершить ${label}.` : `Закрыто принудительно: ${label}`;
  }
  for (const w of hits) { try { await run('wmctrl', ['-ic', w.id]); } catch (_) {} }
  await sleep(900);
  const after = (await windows()).filter((w) => hits.some((h) => h.id === w.id));
  if (after.length) return `${label}: закрыты не все окна — осталось: ${after.map((a) => a.title).join('; ')}. Возможно, программа спрашивает о сохранении.`;
  return `Закрыто: ${label}`;
}

async function closeFolders({ path: p, title, all, resolvedPath } = {}) {
  if (!all && !p && !title && !resolvedPath) throw new Error('Не указано, какую папку закрыть.');
  const fms = (await windows()).filter(isFm);
  const want = (title || path.basename(resolvedPath || p || '')).toLowerCase();
  const hits = all ? fms : fms.filter((w) => w.title.toLowerCase().includes(want));
  if (!hits.length) throw new Error(fms.length ? `Такая папка не открыта. Открыты: ${fms.map((w) => w.title).join(', ')}` : 'Открытых окон файлового менеджера нет.');
  for (const w of hits) { try { await run('wmctrl', ['-ic', w.id]); } catch (_) {} }
  return `Закрыто окон файлового менеджера: ${hits.length} (${hits.map((w) => w.title).join(', ')})`;
}

async function runPs() { throw new Error('PowerShell есть только в Windows.'); }

module.exports = { listOpen, closeApp, closeFolders, runPs, PROTECTED, _parse: windows };
