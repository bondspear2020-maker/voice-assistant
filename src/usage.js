// Учёт расхода Claude API: токены из ответа (usage) -> примерная стоимость в $.
// Цены за 1 млн токенов (ориентир по прайсу Anthropic, ноябрь 2026); для неизвестной модели — как у Sonnet.
const fs = require('fs');

const PRICES = {
  'claude-haiku-5-5': { in: 0.10, out: 0.50, cacheWrite: 0.125, cacheRead: 0.01 },
  'claude-sonnet-5-5': { in: 2, out: 10, cacheWrite: 2.5, cacheRead: 0.10 },
  'claude-opus-5-5': { in: 4, out: 20, cacheWrite: 5, cacheRead: 0.20 },
  'claude-fable-5-2': { in: 8, out: 40, cacheWrite: 10, cacheRead: 0.20 },
  'claude-mythos-5-2': { in: 8, out: 40, cacheWrite: 10, cacheRead: 0.20 },
  'claude-fable-5-1': { in: 10, out: 50, cacheWrite: 12.5, cacheRead: 0.25 }
};
// Неизвестная версия — берём цену по семейству (fable/mythos/opus/sonnet/haiku), иначе как у Sonnet.
const FAMILY = [[/fable|mythos/, 'claude-fable-5-2'], [/opus/, 'claude-opus-5-5'], [/haiku/, 'claude-haiku-5-5'], [/sonnet/, 'claude-sonnet-5-5']];
function priceOf(model) {
  if (PRICES[model]) return PRICES[model];
  const f = FAMILY.find(([re]) => re.test(String(model || '')));
  return PRICES[f ? f[1] : 'claude-sonnet-5-5'];
}

function cost(model, u = {}) {
  const p = priceOf(model);
  return ((u.input_tokens || 0) * p.in + (u.output_tokens || 0) * p.out +
    (u.cache_creation_input_tokens || 0) * p.cacheWrite + (u.cache_read_input_tokens || 0) * p.cacheRead) / 1e6;
}

class UsageLog {
  constructor(file) {
    this.file = file;
    try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { this.data = { days: {} }; }
  }

  add(model, u) {
    const c = cost(model, u);
    const day = new Date().toISOString().slice(0, 10);
    const d = (this.data.days[day] = this.data.days[day] || { cost: 0, requests: 0, input: 0, cached: 0, output: 0 });
    d.cost += c;
    d.requests += 1;
    d.input += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    d.cached += u.cache_read_input_tokens || 0;
    d.output += u.output_tokens || 0;
    // храним 62 дня
    const keys = Object.keys(this.data.days).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - 62))) delete this.data.days[k];
    try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch (_) {}
    return c;
  }

  summary() {
    const today = new Date().toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    const t = this.data.days[today] || { cost: 0, requests: 0 };
    let m = 0;
    for (const [k, v] of Object.entries(this.data.days)) if (k.startsWith(month)) m += v.cost;
    return { today: t.cost, todayRequests: t.requests, month: m };
  }
}

module.exports = { UsageLog, cost, PRICES };
