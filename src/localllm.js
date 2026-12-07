'use strict';
// Локальная языковая модель через Ollama (ollama.com): бесплатно, без интернета, на этом компьютере.
// Ollama — отдельная программа; общаемся с ней по HTTP на 127.0.0.1:11434 — новых библиотек не нужно.

const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const HOST = process.env.VA_OLLAMA_HOST || 'http://127.0.0.1:11434';
const INSTALLER_URL = 'https://ollama.com/download/OllamaSetup.exe';
const DOWNLOAD_PAGE = 'https://ollama.com/download/windows';

// Модели на выбор (размер — как в каталоге Ollama).
// qwen3:4b в каталоге Ollama — «думающая» версия: перед каждым ответом рассуждает минутами, и выключить это нельзя.
// Для голоса нужна qwen3:4b-instruct — тот же размер, отвечает сразу.
const THINKING_ONLY = new Set(['qwen3:4b', 'qwen3:4b-thinking', 'qwen3:4b-thinking-2507-q4_K_M']);
const MODELS = [
  { id: 'qwen3:1.7b', label: 'Qwen3 1.7B — 1,4 ГБ (старый компьютер — в 2–3 раза быстрее 4B, попроще)', gb: 1.4, needGb: 3 },
  { id: 'qwen3:4b-instruct', label: 'Qwen3 4B Instruct — 2,5 ГБ (отвечает сразу, без рассуждений)', gb: 2.5, needGb: 4 },
  { id: 'qwen3:8b', label: 'Qwen3 8B — 5,2 ГБ (видеокарта от 6 ГБ)', gb: 5.2, needGb: 7 },
  { id: 'qwen3:14b', label: 'Qwen3 14B — 9,3 ГБ (видеокарта от 12 ГБ)', gb: 9.3, needGb: 11 }
];

// Что умеет компьютер: оперативная память и видеокарта.
function hardware(exec = cp.execFileSync) {
  const ramGb = Math.round(os.totalmem() / 1073741824);
  let gpu = '', vramGb = 0;
  try { // NVIDIA: точный объём памяти
    const out = String(exec('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { timeout: 5000, windowsHide: true })).trim().split('\n')[0];
    const [name, mb] = out.split(',').map((s) => s.trim());
    if (name) { gpu = name; vramGb = Math.round(Number(mb) / 1024) || 0; }
  } catch (_) {}
  if (!gpu && process.platform === 'win32') {
    try {
      const out = String(exec('powershell', ['-NoProfile', '-Command',
        'Get-CimInstance Win32_VideoController | Sort-Object AdapterRAM -Descending | Select-Object -First 1 | ForEach-Object { $_.Name + "|" + $_.AdapterRAM }'],
      { timeout: 8000, windowsHide: true })).trim();
      const [name, bytes] = out.split('|');
      gpu = (name || '').trim();
      vramGb = Math.round(Number(bytes) / 1073741824) || 0; // Windows показывает не больше 4 ГБ — это нижняя оценка
    } catch (_) {}
  }
  // Процессор: ядра и AVX2 (без AVX2 — компьютеры до ~2013 года — модели считаются в разы медленнее).
  const cores = os.cpus().length;
  const cpu = (os.cpus()[0] || {}).model || '';
  let avx2 = null;
  if (process.platform === 'linux') { try { avx2 = /\bavx2\b/.test(fs.readFileSync('/proc/cpuinfo', 'utf8')); } catch (_) {} }
  return { ramGb, gpu, vramGb, cores, cpu: cpu.replace(/\s+/g, ' ').trim(), avx2 };
}

// Без видеокарты от 6 ГБ модель работает на процессоре — там 8B отвечает слишком долго для голоса, берём 4B.
function recommend({ vramGb = 0, avx2 = null, cores = 8 } = {}) {
  if (vramGb >= 12) return 'qwen3:14b';
  if (vramGb >= 6) return 'qwen3:8b';
  if (avx2 === false || cores <= 2) return 'qwen3:1.7b'; // старый процессор: 4B пишет 2–3 слова в секунду
  return 'qwen3:4b-instruct';
}
const isThinkingOnly = (model) => THINKING_ONLY.has(String(model || ''));

const CRASH_RE = /forcibly closed|wsarecv|connection reset|EOF|exit status|llama runner|runner process|terminated|0xc0000/i;
const CRASH_HINT = 'процесс модели в Ollama падает даже без видеокарты. Проверьте: откройте «Командную строку» и выполните «ollama run qwen3:4b» — если и там ошибка, процессор, вероятно, слишком старый (нужен AVX); подробности в файле %LOCALAPPDATA%\\Ollama\\server.log';

const CHAT_OPTS = { temperature: 0.4, num_ctx: 4096, repeat_penalty: 1.15 };

class Ollama {
  // cpuOnly — не трогать видеокарту (num_gpu: 0). Старые видеокарты (GTX 650 и т.п.) роняют процесс модели Ollama.
  // onCpuFallback() — вызывается, когда мы сами перешли на процессор после такого падения.
  constructor({ host = HOST, fetchImpl = globalThis.fetch, cpuOnly = false, onCpuFallback = null } = {}) {
    this.host = host; this.fetch = fetchImpl; this.cpuOnly = cpuOnly; this.onCpuFallback = onCpuFallback;
  }
  opts(extra = {}) { return this.cpuOnly ? { ...extra, num_gpu: 0 } : extra; }

  async req(p, opts = {}, timeout = 5000) {
    let r;
    try {
      r = await this.fetch(this.host + p, { ...opts, signal: opts.signal || (timeout ? AbortSignal.timeout(timeout) : undefined) });
    } catch (e) {
      if (e.name === 'TimeoutError') throw new Error(`модель не ответила за ${Math.round((opts.timeoutMs || timeout) / 1000)} с`);
      if (opts.signal && opts.signal.aborted && opts.signal.reason instanceof Error) throw opts.signal.reason;
      if (e.name === 'AbortError') throw e;
      throw new Error('Ollama не запущена (' + ((e.cause && e.cause.code) || e.message) + ')');
    }
    if (!r.ok) {
      let msg = '';
      try { msg = (await r.json()).error || ''; } catch (_) {}
      throw new Error(msg || `Ollama ответила ${r.status}`);
    }
    return r;
  }

  // null — Ollama не запущена или не установлена
  async version() {
    try { return (await (await this.req('/api/version', {}, 2500)).json()).version || '?'; } catch (_) { return null; }
  }

  async models() {
    const j = await (await this.req('/api/tags')).json();
    return (j.models || []).map((m) => ({ id: m.name, gb: Math.round((m.size || 0) / 1e8) / 10 }));
  }

  // Скачать модель; onProgress({ status, percent, doneGb, totalGb })
  async pull(model, onProgress = () => {}, signal) {
    const r = await this.req('/api/pull', { method: 'POST', body: JSON.stringify({ model, stream: true }), signal }, 0);
    const dec = new TextDecoder();
    let buf = '', last = null;
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line) continue;
        const j = JSON.parse(line);
        if (j.error) throw new Error(j.error);
        last = j;
        const percent = j.total ? Math.floor((j.completed || 0) * 100 / j.total) : null;
        onProgress({ status: j.status, percent, doneGb: j.completed ? j.completed / 1e9 : 0, totalGb: j.total ? j.total / 1e9 : 0 });
      }
    }
    if (!last || last.status !== 'success') throw new Error('Загрузка модели прервалась.');
    return true;
  }

  // Загрузить модель в память заранее: первый ответ на процессоре иначе ждёт загрузку 2–5 ГБ с диска.
  // system — подсказка, которую модель прочитает заранее (тогда первый настоящий ответ не ждёт её чтения).
  // Параметры (num_ctx) — те же, что в chat: иначе Ollama перезагрузит модель при первом же вопросе.
  async warmup(model, system) {
    const options = this.opts({ ...CHAT_OPTS, num_predict: 1 });
    if (system) {
      await this.withCpuFallback(() => this.req('/api/chat', { method: 'POST', body: JSON.stringify({ model, stream: false, think: false, keep_alive: '60m', options,
        messages: [{ role: 'system', content: system }, { role: 'user', content: 'привет /no_think' }] }) }, 300000));
    } else {
      await this.withCpuFallback(() => this.req('/api/generate', { method: 'POST', body: JSON.stringify({ model, keep_alive: '60m', options }) }, 300000));
    }
    return true;
  }

  async remove(model) {
    await this.req('/api/delete', { method: 'DELETE', body: JSON.stringify({ model }) });
    return true;
  }

  // Процесс модели упал («connection was forcibly closed», «EOF», «exit status») — обычно из-за старой видеокарты.
  // Пробуем ещё раз только на процессоре и запоминаем это.
  async withCpuFallback(fn) {
    try { return await fn(); } catch (e) {
      if (this.cpuOnly || !CRASH_RE.test(e.message)) throw e;
      this.cpuOnly = true;
      if (this.onCpuFallback) try { this.onCpuFallback(); } catch (_) {}
      try { return await fn(); } catch (e2) {
        throw new Error(CRASH_RE.test(e2.message) ? CRASH_HINT : e2.message);
      }
    }
  }

  // maxTokens — потолок длины ответа: Qwen3 иногда «заговаривается» и пишет без остановки, а без потолка мы ждём до тайм-аута.
  // Потоковый ответ: onDelta(кусочек текста) — сразу, по мере того как модель пишет. → весь текст.
  async chatStream(model, messages, { onDelta = () => {}, signal, timeout = 120000, maxTokens = 300 } = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`модель не ответила за ${Math.round(timeout / 1000)} с`)), timeout);
    if (signal) signal.addEventListener('abort', () => ac.abort(signal.reason), { once: true });
    try {
      const r = await this.withCpuFallback(() => {
        const body = { model, messages, stream: true, think: false, keep_alive: '60m', options: this.opts({ ...CHAT_OPTS, num_predict: maxTokens }) };
        return this.req('/api/chat', { method: 'POST', body: JSON.stringify(body), signal: ac.signal }, 0);
      });
      const dec = new TextDecoder();
      let buf = '', full = '';
      try {
        for await (const chunk of r.body) {
          buf += dec.decode(chunk, { stream: true });
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
            if (!line) continue;
            const j = JSON.parse(line);
            if (j.error) throw new Error(j.error);
            const d = (j.message && j.message.content) || '';
            if (d) { full += d; onDelta(d); }
          }
        }
      } catch (e) {
        if (ac.signal.aborted && ac.signal.reason instanceof Error) throw ac.signal.reason;
        throw e;
      }
      return full.replace(/^[\s\S]*<\/think>/, '').trim();
    } finally { clearTimeout(timer); }
  }

  async chat(model, messages, { signal, timeout = 120000, maxTokens = 300 } = {}) {
    const r = await this.withCpuFallback(() => {
      const body = { model, messages, stream: false, think: false, keep_alive: '60m', options: this.opts({ ...CHAT_OPTS, num_predict: maxTokens }) };
      return this.req('/api/chat', { method: 'POST', body: JSON.stringify(body), signal, timeoutMs: timeout }, signal ? 0 : timeout);
    });
    const j = await r.json();
    return String((j.message && j.message.content) || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
  }
}

// Скачать установщик Ollama и запустить его (права администратора не нужны). onProgress(percent)
async function downloadInstaller(onProgress = () => {}, { fetchImpl = globalThis.fetch, dir = os.tmpdir(), url = INSTALLER_URL, signal } = {}) {
  const r = await fetchImpl(url, { signal, redirect: 'follow' });
  if (!r.ok) throw new Error(`Не удалось скачать установщик Ollama (${r.status}).`);
  const total = Number(r.headers.get('content-length')) || 0;
  const file = path.join(dir, 'OllamaSetup.exe');
  const out = fs.createWriteStream(file);
  let done = 0, lastPct = -1;
  try {
    for await (const chunk of r.body) {
      done += chunk.length;
      if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
      const pct = total ? Math.floor(done * 100 / total) : null;
      if (pct !== lastPct) { lastPct = pct; onProgress(pct, done / 1e6); }
    }
  } finally {
    await new Promise((res) => out.end(res));
  }
  if (done < 1e6) throw new Error('Установщик Ollama скачался не полностью.');
  return file;
}

function runInstaller(file) {
  const child = cp.spawn(file, [], { detached: true, stdio: 'ignore' });
  child.unref();
}

// Подсказка для локальной модели: отвечает сама только на то, что не требует действий и свежих данных.
const PASS = 'CLAUDE';
// Подсказка не меняется от запроса к запросу (без текущего времени!) — тогда Ollama держит её уже прочитанной в памяти
// и не перечитывает каждый раз: на процессоре это десятки секунд. Время — в конце сообщения пользователя (withNow).
function systemPrompt({ gender = 'female' } = {}) {
  const f = gender === 'female';
  return [
    `Ты — голосовой помощник на компьютере пользователя, говоришь по-русски, о себе — в ${f ? 'женском' : 'мужском'} роде.`,
    'Отвечай коротко: 1–3 предложения, без markdown, без списков и эмодзи — ответ прочитают вслух.',
    'Ты работаешь на локальной языковой модели Qwen прямо на этом компьютере. Если спросят, кто ты или какая ты модель, — так и скажи.',
    'Ты НИЧЕГО не умеешь делать на компьютере: не открываешь и не закрываешь программы и папки, не отправляешь письма. Никогда не пиши, что что-то открыто, закрыто или сделано.',
    `Если для ответа нужно что-то СДЕЛАТЬ (открыть программу или сайт, отправить или прочитать письмо, напомнить, включить музыку, найти файл,`,
    `поменять настройку, запустить что-то) или нужны свежие данные (погода, курс, новости, расписание, цены, поиск в интернете), или ты не уверен в ответе —`,
    `ответь ровно одним словом: ${PASS}. Ничего больше не пиши. Это служебное слово — в обычных ответах его не упоминай.`,
    'Иначе (вопросы на знания, объяснить, посчитать, перевести, придумать текст, поздравление, совет, поболтать) — ответь сам.'
  ].join('\n');
}
// Время добавляем, только если вопрос о нём: каждое лишнее слово на медленном процессоре — лишняя секунда.
const TIME_Q = /(врем|час|сегодня|завтра|вчера|сейчас|дат|числ|день|дня|недел|месяц|год|лет|сколько осталось|когда)/i;
const withNow = (text, now = new Date()) => !TIME_Q.test(text) ? `${text} /no_think` :
  `${text}\n\n(Сейчас ${now.toLocaleString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}.) /no_think`;
// «CLAUDE» целиком (в любом регистре), или заглавными в начале/конце ответа. «Клод Моне…» — обычный ответ.
const isPass = (answer) => {
  const t = String(answer || '').trim();
  const P = '[\\s.,!?:;«»"\'()*`\\-]*'; // знаки вокруг (\W не годится — кириллица для него тоже «не буква»)
  return !t || new RegExp('^' + P + 'claude' + P + '$', 'i').test(t) || new RegExp('^' + P + 'CLAUDE(?![A-Za-zА-Яа-я])').test(t) || new RegExp('(?<![A-Za-zА-Яа-я])CLAUDE' + P + '$').test(t);
};

// Оформить письмо из надиктованного. → { subject, body } или null (ответ модели не похож на письмо).
function composePrompt({ toName = '' } = {}) {
  return [
    'Ты оформляешь электронное письмо, которое пользователь надиктовал голосом. Пиши по-русски, от первого лица пользователя.',
    toName ? `Получатель: ${toName}.` : '',
    'Если продиктован готовый текст — сохрани его слова и смысл: исправь только ошибки распознавания речи, пунктуацию и заглавные буквы,',
    'убери повторы и слова-паразиты («э-э», «ну», «как бы», повторённые слова). Ничего не добавляй от себя.',
    'Письмо читает сам получатель, поэтому если пользователь говорит о нём в третьем лице («её», «ему», «она»),',
    'замени это на «тебя», «тебе», «ты». Других слов не меняй и не добавляй.',
    toName ? `Можно начать с обращения по имени: «${toName}, …».` : '',
    'Если продиктована просьба, что написать («пригласи её на чай», «поздравь с днём рождения», «напомни про встречу»), — напиши короткое тёплое письмо',
    'на 1–4 предложения. Не выдумывай факты, даты, места и подписи, которых нет в тексте.',
    'Ответ строго в таком виде, без пояснений и без markdown:',
    'Тема: <3–6 слов>',
    '',
    '<текст письма>'
  ].filter((l) => l !== null).join('\n');
}
// Защита от отсебятины: в продиктованном тексте модель не должна добавлять новых слов
// (маленькие модели любят вставлять фразы из примеров — «ты молодец»). Если добавила — берём продиктованное.
// Исключение — просьба написать («пригласи её на чай», «поздравь…»): там текст сочиняется.
const REQUEST_RE = /^\s*(пригласи|поздравь|напомни|извинись|поблагодари|спроси|предложи|попроси|расскажи|объясни|узнай|пожелай|сочини|придумай)/i;
const OK_WORDS = new Set(['тебя', 'тебе', 'тобой', 'твой', 'твоя', 'твое', 'твоё', 'твои', 'твоих', 'твоей', 'твоего', 'твоим', 'будешь']);
function addedWords(body, source, toName = '') {
  const pre = (w) => w.toLowerCase().replace(/ё/g, 'е').slice(0, 4);
  const have = new Set(((String(source) + ' ' + toName).match(/[а-яёА-ЯЁ]+/g) || []).map(pre));
  return ((String(body).match(/[а-яёА-ЯЁ]+/g)) || []).filter((w) => w.length >= 4 && !OK_WORDS.has(w.toLowerCase()) && !have.has(pre(w)));
}
function parseComposed(answer, source = '', toName = '') {
  let t = String(answer || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/\*\*/g, '').trim();
  if (!t || isPass(t)) return null;
  let subject = '';
  const m = t.match(/^\s*Тема\s*:\s*(.+)\n+/i);
  if (m) { subject = m[1].trim().replace(/^["«]|["»]$/g, ''); t = t.slice(m[0].length).trim(); }
  t = t.replace(/^(Текст( письма)?|Письмо)\s*:\s*/i, '').trim();
  if (!t) return null;
  // Защита: модель не должна превращать короткую фразу в простыню
  if (source && t.length > Math.max(600, source.length * 4)) return null;
  if (source && !REQUEST_RE.test(source) && addedWords(t, source, toName).length > 0) return null;
  return { subject: subject.slice(0, 80), body: t };
}
async function composeEmail(o, model, { text, toName, timeout = 120000 }) {
  // /no_think — Qwen3 не «рассуждает вслух» перед ответом (дублирует think: false для старых версий Ollama)
  const maxTokens = Math.min(500, 120 + Math.ceil(String(text).length / 2) * 2);
  const answer = await o.chat(model, [{ role: 'system', content: composePrompt({ toName }) }, { role: 'user', content: text + ' /no_think' }], { timeout, maxTokens });
  return parseComposed(answer, text, toName);
}

module.exports = { withNow, addedWords, isThinkingOnly, CRASH_RE, composeEmail, composePrompt, parseComposed, Ollama, MODELS, hardware, recommend, downloadInstaller, runInstaller, systemPrompt, isPass, PASS, DOWNLOAD_PAGE, INSTALLER_URL };
