// Облачное распознавание: ElevenLabs Scribe v2 Realtime (WebSocket).
//   wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v2_realtime&audio_format=pcm_16000&commit_strategy=manual
//   заголовок xi-api-key; звук — сообщения input_audio_chunk (base64 PCM 16 бит), в конце — commit.
// Соединение открывается в главном процессе (пакет ws), поэтому ключ не попадает в окна.
// Звук начинаем писать сразу при нажатии, пока соединение устанавливается — куски копятся в очереди.
const WebSocket = require('ws');
const mic = require('./mic');

const BASE = process.env.VA_STT_WS_URL || 'wss://api.elevenlabs.io';
const MODEL = 'scribe_v2_realtime';
const RATE = 16000;

const ERRORS = {
  auth_error: 'ElevenLabs отклонил ключ (нужно право «Speech to Text»).',
  quota_exceeded: 'ElevenLabs: закончился лимит на распознавание.',
  rate_limited: 'ElevenLabs: слишком много запросов, попробуйте через минуту.',
  unaccepted_terms: 'ElevenLabs: нужно принять условия использования в личном кабинете.',
  resource_exhausted: 'ElevenLabs сейчас перегружен, попробуйте ещё раз.',
  queue_overflow: 'ElevenLabs сейчас перегружен, попробуйте ещё раз.',
  session_time_limit_exceeded: 'Слишком длинная запись.'
};

let s = null; // текущая сессия
let keytermsOff = ''; // если ElevenLabs отверг подсказки — больше их не шлём (до перезапуска), здесь причина

// ElevenLabs принимает термины не длиннее 20 символов. Адрес сайта сокращаем до домена
// (https://www.youtube.com/... -> youtube.com), остальное длиннее лимита пропускаем.
const KEYTERM_MAX = 20;
function keytermsFrom(list) {
  const out = new Set();
  for (const raw of list || []) {
    let t = String(raw || '').trim();
    if (/^[a-z]+:\/\//i.test(t) || /^www\./i.test(t)) {
      try { t = new URL(/^[a-z]+:\/\//i.test(t) ? t : 'https://' + t).hostname.replace(/^www\./i, ''); } catch (_) { continue; }
    }
    t = t.replace(/\s+/g, ' ');
    if (t && t.length <= KEYTERM_MAX) out.add(t);
  }
  return [...out].slice(0, 100);
}

function buildUrl({ keyterms = [], languageCode = '' }) {
  const p = new URLSearchParams();
  p.append('model_id', MODEL);
  p.append('audio_format', 'pcm_16000');
  p.append('commit_strategy', 'manual'); // фразу завершаем сами — когда отпущены клавиши
  if (languageCode) p.append('language_code', languageCode);
  for (const t of keyterms) p.append('keyterms', t);
  return `${BASE}/v1/speech-to-text/realtime?${p}`;
}

function chunkMsg(buf, commit = false) {
  return JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: buf ? buf.toString('base64') : '', commit, sample_rate: RATE });
}

// Прогрев: поднять окно микрофона заранее.
function init() { return mic.init(); }

async function start({ apiKey, keyterms = [], languageCode = '', onPartial = () => {}, onError = () => {} }) {
  if (s) throw new Error('запись уже идёт');
  if (!apiKey) throw new Error('Не задан ключ ElevenLabs.');

  const cur = {
    queue: [], started: false, failed: null, committed: [], partial: '', sentBytes: 0,
    waitCommit: null, waitStart: null, closed: false
  };
  s = cur;

  const fail = (msg) => {
    if (cur.failed) return;
    cur.failed = new Error(msg);
    if (cur.waitStart) cur.waitStart.reject(cur.failed);
    if (cur.waitCommit) cur.waitCommit.reject(cur.failed);
    if (s === cur && !cur.stopping) onError(cur.failed); // ошибка во время записи — сразу сообщаем
  };

  if (keytermsOff) keyterms = [];
  cur.connect = (terms) => connect(cur, { apiKey, keyterms: terms, languageCode, onPartial, fail });
  cur.connect(keyterms);

  try {
    await mic.start((buf) => {
      if (cur.failed) return;
      const ws = cur.ws;
      if (cur.started && ws.readyState === WebSocket.OPEN) { ws.send(chunkMsg(buf)); cur.sentBytes += buf.length; } else cur.queue.push(buf);
    });
  } catch (e) {
    s = null;
    cur.done = true;
    try { cur.ws.terminate(); } catch (_) {}
    throw e;
  }
}

function connect(cur, { apiKey, keyterms, languageCode, onPartial, fail }) {
  const ws = new WebSocket(buildUrl({ keyterms, languageCode }), { headers: { 'xi-api-key': apiKey }, handshakeTimeout: 8000 });
  cur.ws = ws;
  const mine = () => cur.ws === ws; // события старого (отброшенного) соединения игнорируем

  ws.on('unexpected-response', (_req, res) => {
    const code = res.statusCode;
    fail(code === 401 || code === 403 ? ERRORS.auth_error : `ElevenLabs не принял соединение (HTTP ${code}).`);
    try { ws.terminate(); } catch (_) {}
  });
  ws.on('error', (e) => { if (mine()) fail('Нет связи с ElevenLabs: ' + e.message); });
  ws.on('close', (code, reason) => {
    if (!mine()) return;
    cur.closed = true;
    if (cur.done || cur.failed) return;
    const why = reason && reason.toString();
    fail('ElevenLabs закрыл соединение' + (why ? ': ' + why : '') + '.');
  });
  ws.on('message', (raw) => {
    if (!mine()) return;
    let m;
    try { m = JSON.parse(raw.toString()); } catch (_) { return; }
    // Сервер отверг подсказки (keyterms) — переподключаемся без них; звук ещё в очереди, ничего не теряется.
    if (m.message_type === 'invalid_request' && keyterms.length && !cur.started && /keyterm/i.test(m.error || '')) {
      keytermsOff = m.error || 'invalid keyterms';
      console.warn('scribe: keyterms rejected, retrying without them:', m.error);
      try { ws.terminate(); } catch (_) {}
      cur.connect([]);
      return;
    }
    switch (m.message_type) {
      case 'session_started':
        cur.started = true;
        for (const b of cur.queue) { ws.send(chunkMsg(b)); cur.sentBytes += b.length; }
        cur.queue = [];
        if (cur.waitStart) cur.waitStart.resolve();
        break;
      case 'partial_transcript':
        cur.partial = m.text || '';
        onPartial([...cur.committed, cur.partial].join(' ').trim());
        break;
      case 'committed_transcript':
        if (m.text) cur.committed.push(m.text.trim());
        cur.partial = '';
        if (cur.waitCommit) cur.waitCommit.resolve();
        break;
      case 'warning':
        console.warn('scribe warning:', m.warning);
        break;
      case 'insufficient_audio_activity': // тишина — просто пустой результат
        if (cur.waitCommit) cur.waitCommit.resolve();
        break;
      default:
        if (m.error || ERRORS[m.message_type]) fail(ERRORS[m.message_type] || `ElevenLabs: ${m.message_type}: ${m.error}`);
    }
  });
}

function deferred(ms, msg) {
  let resolve, reject;
  const p = new Promise((res, rej) => { resolve = res; reject = rej; });
  const t = setTimeout(() => reject(new Error(msg)), ms);
  return { promise: p.finally(() => clearTimeout(t)), resolve, reject };
}

async function stop() {
  const cur = s;
  if (!cur) return '';
  cur.stopping = true;
  try {
    await mic.stop(); // все куски уже в очереди или отправлены
    if (cur.failed) throw cur.failed;
    if (!cur.started) {
      cur.waitStart = deferred(8000, 'ElevenLabs не ответил вовремя.');
      await cur.waitStart.promise;
    }
    if (!cur.sentBytes) return '';
    cur.waitCommit = deferred(10000, 'ElevenLabs не вернул текст вовремя.');
    cur.ws.send(chunkMsg(null, true)); // зафиксировать фразу
    await cur.waitCommit.promise;
    return cur.committed.join(' ').replace(/\s+/g, ' ').trim();
  } finally {
    cur.done = true;
    s = null;
    try { cur.ws.close(); } catch (_) {}
  }
}

// Прервать без результата (например, после ошибки соединения во время записи).
async function abort() {
  const cur = s;
  if (!cur) return;
  cur.done = true;
  s = null;
  try { cur.ws.terminate(); } catch (_) {}
  try { await mic.stop(); } catch (_) {}
}

module.exports = { init, start, stop, abort, buildUrl, keytermsFrom, ERRORS };
