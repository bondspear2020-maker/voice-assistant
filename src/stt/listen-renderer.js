// «Прослушивание»: захват звука компьютера (them) и микрофона (me) — два отдельных потока.
// 16 кГц, моно, PCM 16 бит, куски по 100 мс -> главный процесс (stt/listen.js).
// Функции вызывает главный процесс через executeJavaScript с «жестом пользователя»: без него getDisplayMedia не работает.
'use strict';

const RATE = 16000;
const CHUNK = 1600; // 100 мс при 16 кГц
const parts = new Map(); // who -> { stream, source, node }
let ctx = null;

async function ensureAudio() {
  if (!ctx || ctx.state === 'closed') {
    try { ctx = new AudioContext({ sampleRate: RATE }); } catch (_) { ctx = new AudioContext(); }
    await ctx.audioWorklet.addModule('capture-worklet.js');
  }
  if (ctx.state === 'suspended') await ctx.resume();
}

function resample(f32, from) {
  if (from === RATE) return f32;
  const ratio = from / RATE;
  const out = new Float32Array(Math.floor(f32.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio, i0 = Math.floor(x), i1 = Math.min(i0 + 1, f32.length - 1);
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

async function attach(who, stream) {
  await ensureAudio();
  const chunk = Math.round(CHUNK * ctx.sampleRate / RATE);
  // channelCount 1 + explicit: стерео сводится в моно, а не берётся один левый канал
  const node = new AudioWorkletNode(ctx, 'capture', { channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers', processorOptions: { chunk } });
  const source = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
  node.port.onmessage = (e) => { if (e.data !== 'flushed') window.listen.chunk(who, toPcm16(resample(e.data, ctx.sampleRate))); };
  source.connect(node);
  node.connect(ctx.destination); // узел выдаёт тишину; подключение нужно, чтобы граф обрабатывался
  parts.set(who, { stream, source, node });
  stream.getAudioTracks()[0].onended = () => { if (parts.has(who)) { drop(who); window.listen.ended(who); } };
}

function drop(who) {
  const p = parts.get(who);
  if (!p) return;
  parts.delete(who);
  try { p.source.disconnect(); p.node.disconnect(); } catch (_) {}
  p.stream.getTracks().forEach((t) => t.stop());
}

// Картинка экрана не нужна: видеодорожку сразу выключаем, наружу идёт только звук.
function audioOnly(stream) {
  stream.getVideoTracks().forEach((t) => { t.stop(); stream.removeTrack(t); });
  if (!stream.getAudioTracks().length) throw new Error('Windows не отдала звук компьютера');
  return stream;
}

const api = {
  async mic() {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      throw new Error(e.name === 'NotAllowedError' ? 'нет доступа к микрофону (проверьте «Конфиденциальность → Микрофон» в Windows)'
        : e.name === 'NotFoundError' ? 'микрофон не найден' : 'микрофон недоступен: ' + e.message);
    }
    await attach('me', stream);
  },
  async system(sourceId) {
    let stream;
    try {
      stream = audioOnly(await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }));
    } catch (first) { // запасной, более старый способ
      try {
        stream = audioOnly(await navigator.mediaDevices.getUserMedia({
          audio: { mandatory: { chromeMediaSource: 'desktop' } },
          video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxWidth: 16, maxHeight: 16, maxFrameRate: 1 } }
        }));
      } catch (_) { throw new Error('не удалось взять звук компьютера: ' + ((first && first.message) || first)); }
    }
    await attach('them', stream);
  },
  stop() { for (const who of [...parts.keys()]) drop(who); }
};

// Ошибку возвращаем строкой: из executeJavaScript исключения приходят без текста.
window.listenCall = async (cmd, arg) => {
  try { await api[cmd](arg); return ''; } catch (e) { return (e && e.message) || String(e || 'ошибка'); }
};
