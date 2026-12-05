// Встроенное офлайн-распознавание речи: vosk-browser (Vosk/Kaldi, собранный в WebAssembly).
// Микрофон и распознаватель живут в отдельном скрытом окне (engine.html), чтобы не ослаблять
// защиту чат-окна: WASM-сборке Vosk нужны 'unsafe-eval' и blob-воркеры.
// Файлы движка и модель отдаются по своему протоколу va://app/... — у file:// нет нормального origin,
// а воркеру Vosk нужны fetch и IndexedDB (туда он кэширует распакованную модель).
//
// Интерфейс как у whispaste.js: start() — начать запись, stop() — остановить и получить текст.
const { BrowserWindow, ipcMain, protocol } = require('electron');
const fs = require('fs');
const path = require('path');

const SCHEME = 'va';
const ROOT = path.join(__dirname, '..'); // папка src
const MODEL_FILE = 'vosk-model-small-ru-0.4.tar.gz';
// Модель речи (40 МБ) в обновления не входит — если её нет рядом с кодом, берём из установленной программы.
const MODELS = fs.existsSync(path.join(ROOT, 'models', MODEL_FILE)) ? path.join(ROOT, 'models') : require('../runtime').resolve(global.__vaRuntime, path.join('src', 'models'));
const MODEL_URL = `${SCHEME}://app/models/${MODEL_FILE}`;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.gz': 'application/gzip',
  '.json': 'application/json'
};

class VoskError extends Error {}

let win = null;
let loadPromise = null; // загрузка модели (одна на всю жизнь программы)
let state = 'off'; // off | loading | ready | error
let lastError = '';
let seq = 0;
const pending = new Map(); // id -> { resolve, reject, timer }
let onPartial = () => {};

// Вызывать ДО app.whenReady().
function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
  ]);
}

function serveFiles() {
  protocol.handle(SCHEME, async (req) => {
    const u = new URL(req.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const full = rel.startsWith('models/') ? path.resolve(MODELS, rel.slice(7)) : path.resolve(ROOT, rel);
    // Отдаём только файлы движка, библиотеку и модель — не весь каталог программы.
    const allowed = ['stt', 'vendor'].some((d) => full.startsWith(path.join(ROOT, d) + path.sep)) || full.startsWith(MODELS + path.sep);
    if (u.host !== 'app' || !allowed) return new Response('Forbidden', { status: 403 });
    try {
      const buf = await fs.promises.readFile(full);
      return new Response(buf, {
        headers: {
          'content-type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
          'content-length': String(buf.length)
        }
      });
    } catch (_) {
      return new Response('Not found', { status: 404 });
    }
  });
}

function call(cmd, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!win || win.isDestroyed()) return reject(new VoskError('Движок распознавания не запущен.'));
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new VoskError('Движок распознавания не ответил вовремя.'));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    win.webContents.send('vosk:cmd', { id, cmd, modelUrl: MODEL_URL });
  });
}

function onReply(_e, { id, ok, result, error }) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  clearTimeout(p.timer);
  if (ok) p.resolve(result);
  else p.reject(new VoskError(error || 'неизвестная ошибка'));
}

function createEngineWindow() {
  win = new BrowserWindow({
    show: false,
    width: 200,
    height: 100,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, 'engine-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // окно всегда скрыто, а звук должен обрабатываться без задержек
      autoplayPolicy: 'no-user-gesture-required' // иначе AudioContext стартует «приостановленным»
    }
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    state = 'error';
    lastError = 'Движок распознавания аварийно завершился (' + d.reason + ').';
    loadPromise = null;
    win = null;
    for (const [id, p] of pending) { clearTimeout(p.timer); p.reject(new VoskError(lastError)); pending.delete(id); }
  });
  return win.loadURL(`${SCHEME}://app/stt/engine.html`);
}

// Запустить движок и загрузить модель. Повторные вызовы возвращают тот же промис.
// Первый запуск: модель распаковывается и кэшируется (~10–20 с), дальше — несколько секунд.
function init({ onPartial: partialCb } = {}) {
  if (partialCb) onPartial = partialCb;
  if (loadPromise) return loadPromise;
  state = 'loading';
  loadPromise = (async () => {
    if (!fs.existsSync(path.join(MODELS, MODEL_FILE))) throw new VoskError('Не найден файл модели ' + MODEL_FILE);
    await createEngineWindow();
    await call('load', 180000);
    state = 'ready';
  })().catch((e) => {
    state = 'error';
    lastError = e.message;
    loadPromise = null; // при следующем нажатии попробуем снова
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
    throw new VoskError('Не удалось загрузить модель распознавания: ' + e.message);
  });
  return loadPromise;
}

function setup() {
  serveFiles();
  ipcMain.on('vosk:reply', onReply);
  ipcMain.on('vosk:partial', (_e, text) => onPartial(text));
}

async function start() {
  await init();
  await call('start', 10000);
}

async function stop() {
  const text = await call('stop', 15000);
  return String(text || '').trim();
}

function status() {
  return { state, error: lastError, model: MODEL_FILE.replace(/\.tar\.gz$/, '') };
}

module.exports = { registerScheme, setup, init, start, stop, status, VoskError };
