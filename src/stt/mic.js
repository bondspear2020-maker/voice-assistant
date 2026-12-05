// Главный процесс: скрытое окно захвата микрофона (mic.html). Отдаёт PCM 16 кГц кусками по 100 мс.
// Страница грузится по протоколу va:// (его регистрирует stt/vosk.js), чтобы работал AudioWorklet.
const { BrowserWindow, ipcMain } = require('electron');
const path = require('path');

let win = null;
let ready = null;
let seq = 0;
const pending = new Map();
let onChunk = null;

function call(cmd, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (!win || win.isDestroyed()) return reject(new Error('Окно микрофона не запущено.'));
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Микрофон не ответил вовремя.')); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    win.webContents.send('mic:cmd', { id, cmd });
  });
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  ipcMain.on('mic:reply', (_e, { id, ok, result, error }) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    ok ? p.resolve(result) : p.reject(new Error(error || 'ошибка микрофона'));
  });
  ipcMain.on('mic:chunk', (_e, buf) => { if (onChunk) onChunk(Buffer.from(buf)); });
}

// Заранее поднимаем окно и аудиоконтекст, чтобы запись начиналась мгновенно.
function init() {
  if (ready) return ready;
  wire();
  ready = (async () => {
    win = new BrowserWindow({
      show: false, width: 200, height: 100, skipTaskbar: true,
      webPreferences: {
        preload: path.join(__dirname, 'mic-preload.js'),
        contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required'
      }
    });
    win.webContents.on('render-process-gone', () => { win = null; ready = null; });
    await win.loadURL('va://app/stt/mic.html');
    await call('init');
  })().catch((e) => {
    ready = null;
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
    throw e;
  });
  return ready;
}

async function start(chunkCb) {
  await init();
  onChunk = chunkCb;
  try {
    await call('start');
  } catch (e) {
    onChunk = null;
    throw e;
  }
}

// Останавливает запись; к моменту возврата все куски уже переданы в chunkCb.
async function stop() {
  try { await call('stop'); } finally { onChunk = null; }
}

module.exports = { init, start, stop };
