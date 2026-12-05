// Запланированные напоминания: свои названия и время, каждый день помощник говорит их голосом.
// Настройки в settings.json → daily: [{ id, name, time: 'HH:MM', on, speech? }].
// Заменяют старые «Напоминания о еде» (settings.meals переносятся сюда один раз).
// Если компьютер спал в нужную минуту, напоминание ещё звучит в течение GRACE_MIN минут; позже — пропускается.
const crypto = require('crypto');

const GRACE_MIN = 15;
const MAX_ITEMS = 50;
const TIME_RE = /^([01]?\d|2[0-3])[:.](\d{2})$/;
const MEALS_OLD = {
  breakfast: { name: 'Завтрак', speech: 'Пора завтракать.', def: '08:00' },
  lunch: { name: 'Обед', speech: 'Время обеда. Пора пообедать.', def: '13:00' },
  dinner: { name: 'Ужин', speech: 'Пора ужинать.', def: '19:00' }
};

function normTime(t, fallback) {
  const m = String(t || '').trim().match(TIME_RE);
  if (!m || +m[2] > 59) return fallback;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

const newId = () => crypto.randomBytes(3).toString('hex');

function normItem(r = {}) {
  const name = String(r.name || '').trim().slice(0, 80);
  const time = normTime(r.time, null);
  if (!name || !time) return null;
  const speech = String(r.speech || '').trim().slice(0, 200);
  return { id: /^[\w-]{1,20}$/.test(String(r.id || '')) ? String(r.id) : newId(), name, time, on: r.on !== false, ...(speech ? { speech } : {}) };
}

function normDaily(list) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(list) ? list : []) {
    const it = normItem(r);
    if (!it) continue;
    if (seen.has(it.id)) it.id = newId();
    seen.add(it.id);
    out.push(it);
    if (out.length >= MAX_ITEMS) break;
  }
  return out.sort((a, b) => a.time.localeCompare(b.time));
}

// Однократный перенос settings.meals → settings.daily. Возвращает true, если settings изменились.
function migrateMeals(s) {
  if (Array.isArray(s.daily)) return false;
  const m = s.meals || {};
  s.daily = normDaily(Object.entries(MEALS_OLD).map(([k, d]) => ({
    name: d.name, speech: d.speech, time: normTime((m[k] || {}).time, d.def), on: !!(m[k] || {}).on
  })));
  delete s.meals;
  return true;
}

// «Таблетки» → «Напоминаю: таблетки.» (аббревиатуры вроде «ДР» не трогаем)
const speechOf = (it) => it.speech || `Напоминаю: ${/^\p{Lu}\p{Ll}/u.test(it.name) ? it.name[0].toLowerCase() + it.name.slice(1) : it.name}.`;
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

class DailyReminders {
  // getList() -> нормализованный массив; onDue({ id, name, speech, time, at })
  constructor(getList, onDue) {
    this.getList = getList;
    this.onDue = onDue;
    this.fired = {}; // `${id}@${time}` -> dayKey последнего срабатывания
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 15000);
    setTimeout(() => this.tick(), 5000);
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  tick(now = new Date()) {
    for (const it of this.getList()) {
      if (!it.on) continue;
      const [h, mi] = it.time.split(':').map(Number);
      const at = new Date(now); at.setHours(h, mi, 0, 0);
      const diff = now - at;
      if (diff < 0 || diff > GRACE_MIN * 60000) continue;
      const key = `${it.id}@${it.time}`; // новое время — новый ключ: сработает и по нему
      const today = dayKey(now);
      if (this.fired[key] === today) continue;
      this.fired[key] = today;
      try { this.onDue({ id: it.id, name: it.name, speech: speechOf(it), time: it.time, at: at.toISOString() }); } catch (_) {}
    }
  }

  reset() { this.fired = {}; }
}

module.exports = { DailyReminders, normDaily, normItem, normTime, migrateMeals, speechOf, MAX_ITEMS };
