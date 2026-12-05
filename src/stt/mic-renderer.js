// Захват микрофона: 16 кГц, моно, PCM 16 бит, куски по 100 мс -> главный процесс.
'use strict';

const RATE = 16000;
const CHUNK = 1600; // 100 мс при 16 кГц
let ctx = null;
let s = null; // текущая запись

async function ensureAudio() {
  if (ctx && ctx.state !== 'closed') return;
  try { ctx = new AudioContext({ sampleRate: RATE }); } catch (_) { ctx = new AudioContext(); }
  await ctx.audioWorklet.addModule('capture-worklet.js');
}

// Если устройство не дало 16 кГц — простое линейное пересэмплирование.
function resample(f32, from) {
  if (from === RATE) return f32;
  const ratio = from / RATE;
  const out = new Float32Array(Math.floor(f32.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, f32.length - 1);
    out[i] = f32[i0] + (f32[i1] - f32[i0]) * (x - i0);
  }
  return out;
}

function toPcm16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const v = Math.max(-1, Math.min(1, f32[i]));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out.buffer;
}

async function start() {
  if (s) throw new Error('запись уже идёт');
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
  const chunk = Math.round(CHUNK * ctx.sampleRate / RATE);
  const cur = { stream, source: ctx.createMediaStreamSource(stream), node: new AudioWorkletNode(ctx, 'capture', { processorOptions: { chunk } }) };
  cur.node.port.onmessage = (e) => {
    if (e.data === 'flushed') { if (cur.onFlushed) cur.onFlushed(); return; }
    window.mic.chunk(toPcm16(resample(e.data, ctx.sampleRate)));
  };
  cur.source.connect(cur.node);
  cur.node.connect(ctx.destination);
  s = cur;
  return { sampleRate: RATE };
}

async function stop() {
  const cur = s;
  if (!cur) return true;
  s = null;
  await Promise.race([
    new Promise((r) => { cur.onFlushed = r; cur.node.port.postMessage('flush'); }),
    new Promise((r) => setTimeout(r, 800))
  ]);
  try { cur.source.disconnect(); cur.node.disconnect(); } catch (_) {}
  cur.stream.getTracks().forEach((t) => t.stop());
  return true;
}

const handlers = { init: ensureAudio, start, stop };

window.mic.onCommand(async (msg) => {
  try {
    const result = await handlers[msg.cmd](msg);
    window.mic.reply({ id: msg.id, ok: true, result: result === undefined ? true : result });
  } catch (e) {
    window.mic.reply({ id: msg.id, ok: false, error: (e && e.message) || String(e || 'ошибка') });
  }
});
