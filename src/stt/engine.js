// Движок распознавания в скрытом окне: микрофон -> AudioWorklet -> Vosk (WASM в Web Worker) -> текст.
// Команды приходят из главного процесса (stt/vosk.js): load, start, stop.
/* global Vosk */
'use strict';

const SAMPLE_RATE = 16000; // родная частота моделей Vosk; Chromium сам пересэмплирует микрофон
let model = null;
let ctx = null;
let session = null;

const withTimeout = (p, ms, msg) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);

async function ensureAudio() {
  if (ctx && ctx.state !== 'closed') return;
  try {
    ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  } catch (_) {
    ctx = new AudioContext(); // если устройство не даёт 16 кГц — работаем на родной частоте
  }
  await ctx.audioWorklet.addModule('capture-worklet.js');
}

async function load(modelUrl) {
  if (model) return true;
  // logLevel -1: только предупреждения и ошибки
  model = await withTimeout(Vosk.createModel(modelUrl, -1), 170000, 'модель не загрузилась за отведённое время');
  model.on('error', (m) => console.error('vosk model error', m && m.error));
  await ensureAudio();
  return true;
}

async function start() {
  if (!model) throw new Error('модель ещё не загружена');
  if (session) throw new Error('запись уже идёт');
  await ensureAudio();
  if (ctx.state === 'suspended') await ctx.resume();

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
  } catch (e) {
    throw new Error(
      e.name === 'NotAllowedError' ? 'нет доступа к микрофону (проверьте «Конфиденциальность → Микрофон» в Windows)'
        : e.name === 'NotFoundError' ? 'микрофон не найден'
          : 'микрофон недоступен: ' + e.message
    );
  }

  const rec = new model.KaldiRecognizer(ctx.sampleRate);
  const s = { rec, stream, texts: [], partial: '', done: null, finishing: false };
  session = s;

  rec.on('result', (m) => {
    const t = m && m.result && m.result.text;
    if (t) s.texts.push(t);
    s.partial = '';
    window.engine.partial(s.texts.join(' '));
  });
  rec.on('partialresult', (m) => {
    const p = (m && m.result && m.result.partial) || '';
    if (p === s.partial) return;
    s.partial = p;
    window.engine.partial([...s.texts, p].join(' ').trim());
  });
  // Сигнальная ошибка: после remove распознавателя просим у него ещё раз результат — воркер отвечает ошибкой.
  // Воркер обрабатывает сообщения строго по порядку, поэтому эта ошибка гарантированно приходит ПОСЛЕ финального текста.
  rec.on('error', (m) => {
    if (s.finishing && s.done) s.done();
    else console.error('vosk recognizer error', m && m.error);
  });

  s.source = ctx.createMediaStreamSource(stream);
  s.node = new AudioWorkletNode(ctx, 'capture');
  s.node.port.onmessage = (e) => {
    if (e.data === 'flushed') { if (s.onFlushed) s.onFlushed(); return; }
    if (!s.finishing || s.flushing) rec.acceptWaveformFloat(e.data, ctx.sampleRate);
  };
  s.source.connect(s.node);
  s.node.connect(ctx.destination); // узел выдаёт тишину; подключение нужно, чтобы граф обрабатывался
  return true;
}

async function stop() {
  const s = session;
  if (!s) return '';
  s.finishing = true;

  // 1. Забираем хвост звука из worklet и отключаем микрофон.
  s.flushing = true;
  await withTimeout(new Promise((r) => { s.onFlushed = r; s.node.port.postMessage('flush'); }), 1000, 'flush').catch(() => {});
  s.flushing = false;
  try { s.source.disconnect(); s.node.disconnect(); } catch (_) {}
  s.stream.getTracks().forEach((t) => t.stop());

  // 2. Финальный результат + сигнал конца.
  const finished = new Promise((r) => { s.done = r; });
  model.postMessage({ action: 'remove', recognizerId: s.rec.id }); // ответ: последний result с хвостом фразы
  model.postMessage({ action: 'retrieveFinalResult', recognizerId: s.rec.id }); // ответ: error = «всё пришло»
  await withTimeout(finished, 10000, 'final').catch(() => {});
  model.unregisterRecognizer(s.rec.id);
  session = null;
  return s.texts.join(' ').replace(/\s+/g, ' ').trim();
}

const handlers = { load: (msg) => load(msg.modelUrl), start, stop };

window.engine.onCommand(async (msg) => {
  try {
    const result = await handlers[msg.cmd](msg);
    window.engine.reply({ id: msg.id, ok: true, result });
  } catch (e) {
    if (msg.cmd === 'start' && session) { // не оставляем микрофон открытым после ошибки
      try { session.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      session = null;
    }
    window.engine.reply({ id: msg.id, ok: false, error: (e && e.message) || String(e || 'ошибка') });
  }
});
