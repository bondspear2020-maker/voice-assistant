// «Прослушивание», главный процесс: откуда берётся звук.
//   them — всё, что звучит на компьютере (Zoom, Telegram, браузер…): Windows — системный звук через Electron (loopback),
//          Linux — монитор динамиков через parec (PulseAudio / PipeWire);
//   me   — микрофон.
const { BrowserWindow, ipcMain, session, desktopCapturer } = require('electron');
const { spawn } = require('child_process');
const path = require('path');

const PAGE = 'va://app/stt/listen.html';
let win = null;
let parec = null;
let cb = null; // { onChunk(who, buf), onEnded(who) }
let wired = false;
let gen = 0; // номер запуска: если остановили, пока запускалось, — дальше не продолжаем

const owns = (wc) => !!(wc && win && !win.isDestroyed() && wc === win.webContents);
const fromUs = (e) => owns(e.sender);

function wire() {
  if (wired) return;
  wired = true;
  ipcMain.on('listen:chunk', (e, who, buf) => { if (cb && fromUs(e)) cb.onChunk(who === 'me' ? 'me' : 'them', Buffer.from(buf)); });
  ipcMain.on('listen:ended', (e, who) => { if (cb && fromUs(e)) cb.onEnded(who === 'me' ? 'me' : 'them'); });
}

const screens = () => desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });

async function openWindow() {
  wire();
  win = new BrowserWindow({
    show: false, width: 200, height: 100, skipTaskbar: true,
    webPreferences: { preload: path.join(__dirname, 'listen-preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
  });
  const mine = win;
  win.webContents.on('render-process-gone', () => { if (win === mine && cb) { cb.onEnded('them'); } });
  // Запрос «показа экрана» от нашего скрытого окна: отвечаем сами, без выбора окна; нужен только системный звук.
  session.defaultSession.setDisplayMediaRequestHandler((req, done) => {
    const ok = req.frame && String(req.frame.url || '').startsWith(PAGE);
    if (!ok) { done({}); return; }
    screens().then((s) => done(s.length ? { video: s[0], audio: 'loopback' } : {})).catch(() => done({}));
  });
  await win.loadURL(PAGE);
}

async function call(cmd, arg) {
  const js = `window.listenCall(${JSON.stringify(cmd)}, ${JSON.stringify(arg === undefined ? null : arg)})`;
  let timer;
  const err = await Promise.race([
    win.webContents.executeJavaScript(js, true),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('захват звука не ответил вовремя')), 20000); })
  ]).finally(() => clearTimeout(timer));
  if (err) throw new Error(err);
}

function startParec() {
  return new Promise((resolve, reject) => {
    const p = spawn('parec', ['--device=@DEFAULT_MONITOR@', '--format=s16le', '--rate=16000', '--channels=1', '--latency-msec=100'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '', settled = false;
    parec = p;
    p.stderr.on('data', (d) => { err = (err + d).slice(-400); });
    p.stdout.on('data', (d) => { if (cb && parec === p) cb.onChunk('them', d); });
    p.on('error', (e) => {
      if (settled) return; settled = true; parec = null;
      reject(new Error(e.code === 'ENOENT' ? 'нет программы parec — установите её: sudo apt install pulseaudio-utils' : 'не удалось взять звук компьютера: ' + e.message));
    });
    p.on('exit', () => {
      if (parec !== p) return;
      parec = null;
      if (!settled) { settled = true; reject(new Error('не удалось взять звук компьютера: ' + (err.trim() || 'parec закрылась'))); } else if (cb) cb.onEnded('them');
    });
    setTimeout(() => { if (!settled) { settled = true; resolve(); } }, 400);
  });
}

// Возвращает { micError }: без микрофона прослушивание идёт дальше, без звука компьютера — нет смысла.
async function start(callbacks) {
  await stop();
  cb = callbacks;
  const my = gen;
  const alive = () => { if (my !== gen) throw new Error('прослушивание остановлено'); };
  let micError = '';
  try {
    await openWindow(); alive();
    if (process.platform === 'linux') await startParec();
    else { const s = await screens().catch(() => []); alive(); await call('system', s.length ? s[0].id : ''); }
    alive();
    try { await call('mic'); } catch (e) { micError = e.message; }
    alive();
  } catch (e) {
    if (my === gen) await stop(); else if (parec && !cb) { try { parec.kill(); } catch (_) {} parec = null; }
    throw e;
  }
  return { micError };
}

async function stop() {
  gen++;
  cb = null;
  const p = parec; parec = null;
  if (p) { try { p.kill(); } catch (_) {} }
  const w = win; win = null;
  if (w && !w.isDestroyed()) {
    try { session.defaultSession.setDisplayMediaRequestHandler(null); } catch (_) {}
    w.destroy(); // вместе с окном закрываются микрофон и системный звук
  }
}

module.exports = { start, stop, owns };
