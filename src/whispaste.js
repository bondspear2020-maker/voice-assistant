// Клиент локального Automation API программы WhisPaste (https://github.com/whispaste/whispaste, MIT).
// WhisPaste сам пишет звук и распознаёт речь (Whisper), наша программа только управляет им и получает текст.
//   POST /v1/dictation/trigger              — переключатель: 1-й вызов начинает запись, 2-й останавливает
//   POST /v1/dictation/trigger {"wait":true}— остановить и дождаться готового текста (transcript)
//   GET  /v1/dictation/status               — {phase, busy}
// Каждый запрос требует заголовок Authorization: Bearer <токен из настроек WhisPaste>.
const BASE_PORT = Number(process.env.VA_WP_PORT) || 8765;
const PORT_SPAN = 20; // при занятом порте WhisPaste сам берёт следующий (8765–8784)
let cachedPort = null;

class WhisPasteError extends Error {}

async function req(port, token, method, pathname, body, timeoutMs) {
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs)
  });
  let json = null;
  try { json = await res.json(); } catch (_) {}
  return { status: res.status, json };
}

function failure(r, what) {
  const code = r.json && r.json.error;
  if (r.status === 401) return new WhisPasteError('WhisPaste отклонил токен. Скопируйте актуальный токен из его настроек.');
  if (r.status === 400) return new WhisPasteError('WhisPaste не принял запрос (проверьте код языка в настройках).');
  return new WhisPasteError(`WhisPaste: ${what} не удалось (${code || r.status}).`);
}

async function findPort(token) {
  const order = cachedPort ? [cachedPort] : [];
  for (let p = BASE_PORT; p < BASE_PORT + PORT_SPAN; p++) if (p !== cachedPort) order.push(p);
  let unauthorized = false;
  for (const p of order) {
    try {
      const r = await req(p, token, 'GET', '/v1/dictation/status', null, 700);
      if (r.status === 200) { cachedPort = p; return p; }
      if (r.status === 401) unauthorized = true;
    } catch (_) { /* порт не слушает — пробуем следующий */ }
  }
  cachedPort = null;
  throw new WhisPasteError(
    unauthorized
      ? 'WhisPaste отклонил токен. Скопируйте актуальный токен из его настроек.'
      : 'Не удалось связаться с WhisPaste. Запустите его и включите «Local Automation API» в его настройках.'
  );
}

// Проверка подключения (для кнопки в настройках).
async function testConnection(token) {
  const port = await findPort(token);
  const r = await req(port, token, 'GET', '/v1/dictation/status', null, 2000);
  return { port, phase: r.json && r.json.phase };
}

// Начать запись. Возвращает { alreadyRecording }.
async function start(token, language) {
  const port = await findPort(token);
  const st = (await req(port, token, 'GET', '/v1/dictation/status', null, 2000)).json || {};
  if (st.phase === 'recording') return { alreadyRecording: true }; // запись уже идёт — просто остановим её потом
  if (st.busy) throw new WhisPasteError(`WhisPaste занят (${st.phase}). Подождите секунду и повторите.`);
  const r = await req(port, token, 'POST', '/v1/dictation/trigger', language ? { language } : null, 5000);
  if (r.status !== 200) throw failure(r, 'начать запись');
  if (!r.json || r.json.recording !== true) throw new WhisPasteError('WhisPaste не начал запись.');
  return { alreadyRecording: false };
}

// Остановить запись и получить текст (ждёт, пока WhisPaste закончит распознавание).
async function stop(token) {
  const port = cachedPort || (await findPort(token));
  const r = await req(port, token, 'POST', '/v1/dictation/trigger', { wait: true }, 180000);
  if (r.status !== 200) throw failure(r, 'остановить запись');
  if (r.json && r.json.recording === true) {
    // Запись уже была завершена самим WhisPaste, и наш вызов начал новую. Гасим её.
    await req(port, token, 'POST', '/v1/dictation/trigger', { wait: true }, 30000).catch(() => {});
    return '';
  }
  return String((r.json && r.json.transcript) || '').trim();
}

module.exports = { start, stop, testConnection, WhisPasteError };
