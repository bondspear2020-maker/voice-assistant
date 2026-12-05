// Озвучка ответов через ElevenLabs Text to Speech:
//   POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128
//   заголовок xi-api-key, тело { text, model_id } -> mp3.
// Запрос делается из главного процесса (ключ не попадает в окно); mp3 проигрывает окно чата.
const API_BASE = process.env.VA_TTS_URL || 'https://api.elevenlabs.io';
const MODELS = ['eleven_flash_v2_5', 'eleven_multilingual_v2', 'eleven_v3'];
const DEFAULT_MODEL = 'eleven_flash_v2_5'; // самая быстрая, русский поддерживается
const MAX_CHARS = 2500;

class TtsError extends Error {}

function describe(status, detail) {
  if (status === 401) return 'ElevenLabs отклонил ключ API (проверьте ключ и права «Text to Speech»).';
  if (status === 404) return 'ElevenLabs: голос с таким ID не найден.';
  if (status === 422) return 'ElevenLabs не принял запрос (проверьте ID голоса и модель).' + (detail ? ' ' + detail : '');
  if (status === 429) return 'ElevenLabs: слишком много запросов или закончился лимит символов.';
  return `ElevenLabs: ошибка ${status}${detail ? ' — ' + detail : ''}.`;
}

// Возвращает Buffer с mp3.
async function synthesize(text, { apiKey, voiceId, model, signal }) {
  if (!apiKey) throw new TtsError('Не задан ключ ElevenLabs.');
  if (!voiceId) throw new TtsError('Не задан ID голоса ElevenLabs.');
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
  if (!clean) return null;

  let res;
  try {
    res = await fetch(`${API_BASE}/v1/text-to-speech/${encodeURIComponent(voiceId.trim())}?output_format=mp3_44100_128`, {
      method: 'POST',
      signal: signal || AbortSignal.timeout(30000),
      headers: { 'xi-api-key': apiKey, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text: clean, model_id: MODELS.includes(model) ? model : DEFAULT_MODEL })
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new TtsError('Нет связи с ElevenLabs: ' + e.message);
  }
  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json();
      const d = j && j.detail;
      detail = typeof d === 'string' ? d : (d && (d.message || d.status)) || '';
    } catch (_) {}
    throw new TtsError(describe(res.status, detail));
  }
  return Buffer.from(await res.arrayBuffer());
}

module.exports = { synthesize, MODELS, DEFAULT_MODEL, TtsError };
