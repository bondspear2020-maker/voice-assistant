// «Живой помощник»: время от времени (в случайный момент) сам заговаривает с пользователем —
// предлагает улучшение приложения или спрашивает о цели и о том, как лучше сделать функцию.
// Фразу придумывает Claude (дешёвая модель), опираясь на список возможностей, заметки и уже заданные вопросы.
const API_URL = process.env.VA_API_URL || 'https://api.anthropic.com/v1/messages';

// Частота: среднее число обращений в час → случайный интервал в минутах.
const FREQ = {
  often: [30, 60], // 1–2 раза в час
  hourly: [50, 80], // примерно раз в час
  rare: [100, 160] // раз в 2 часа
};

const SYSTEM =
  'Ты — голосовой помощник для Windows, который сам заговаривает с владельцем, чтобы вместе развивать приложение. ' +
  'Скажи ОДНУ короткую реплику (1–2 предложения, максимум ~35 слов), по-русски, живо и по-дружески, от своего лица. ' +
  'Чередуй: (а) конкретное предложение улучшения (новая функция, удобство, экономия, надёжность), опирающееся на то, что уже умеет приложение, ' +
  'и вопрос, нравится ли идея; (б) вопрос о цели приложения или о том, как лучше сделать какую-то функцию. ' +
  'Не повторяй прошлые реплики и уже записанные идеи. Не предлагай то, что уже есть. Без markdown, без списков, без приветствия, без «Кстати,» в начале каждый раз.';

class Proactive {
  // opts: getConfig() -> { on, freq, quietFrom, quietTo }, canTalk() -> bool, context() -> string, apiKey(), model, onSay(text, usage)
  constructor(opts) {
    this.o = opts;
    this.timer = null;
    this.history = []; // последние реплики, чтобы не повторяться
  }

  start() { this.schedule(); }

  stop() { clearTimeout(this.timer); this.timer = null; }

  schedule(minutes) {
    clearTimeout(this.timer);
    const cfg = this.o.getConfig();
    if (!cfg.on) return;
    const [a, b] = FREQ[cfg.freq] || FREQ.often;
    const min = minutes || a + Math.random() * (b - a);
    this.nextAt = Date.now() + min * 60000;
    this.timer = setTimeout(() => this.fire(), min * 60000);
  }

  quiet(cfg, d = new Date()) {
    const toMin = (t) => { const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : null; };
    const f = toMin(cfg.quietFrom); const t = toMin(cfg.quietTo);
    if (f == null || t == null || f === t) return false;
    const n = d.getHours() * 60 + d.getMinutes();
    return f < t ? n >= f && n < t : n >= f || n < t;
  }

  async fire(force = false) {
    const cfg = this.o.getConfig();
    if (!force && !cfg.on) return;
    if (!force && (this.quiet(cfg) || !this.o.canTalk())) { this.schedule(10 + Math.random() * 10); return; } // занят / не у компьютера / тихие часы — позже
    try {
      const text = await this.generate();
      if (text) {
        this.history.push(text);
        while (this.history.length > 12) this.history.shift();
        this.o.onSay(text);
      }
    } catch (e) {
      this.o.log && this.o.log('proactive: ' + e.message);
    }
    if (!force) this.schedule();
  }

  async generate() {
    const key = this.o.apiKey();
    if (!key) throw new Error('нет ключа Claude');
    const ctx = this.o.context();
    const prev = this.history.length ? '\n\nТвои прошлые реплики (не повторяй):\n' + this.history.map((h) => '- ' + h).join('\n') : '';
    const res = await fetch(API_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(30000),
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: this.o.model,
        max_tokens: 160,
        temperature: 1,
        system: SYSTEM,
        messages: [{ role: 'user', content: ctx + prev + '\n\nТвоя реплика:' }]
      })
    });
    if (!res.ok) {
      let d = '';
      try { d = (await res.json()).error?.message || ''; } catch (_) {}
      throw new Error(`API ${res.status}: ${d || res.statusText}`);
    }
    const j = await res.json();
    this.o.onUsage && this.o.onUsage(j.usage || {});
    return (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(' ').replace(/\s+/g, ' ').trim().replace(/^["«]|["»]$/g, '');
  }
}

module.exports = { Proactive, FREQ };
