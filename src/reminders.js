// Напоминания: в указанное время помощник говорит фразу голосом и показывает уведомление.
// Хранятся в reminders.json в папке настроек и срабатывают, пока программа запущена.
// Если время пропущено больше чем на LATE_MS (компьютер спал или был выключен), напоминание не
// произносится как «сейчас», а сообщается как пропущенное: «в 15:30 нужно было разбудить Таню».
const fs = require('fs');
const crypto = require('crypto');

const LATE_MS = 15 * 60 * 1000;
const TICK_MS = 5000;
const KEEP_DONE = 30;
const REPEATS = ['none', 'daily', 'weekdays', 'weekly'];
const ACTIVE = ['pending'];

// at — местное время «2026-11-13T15:30» (или Date); inMinutes — «через N минут» (точнее, чем считать вручную).
function parseWhen({ at, inMinutes } = {}, now = Date.now()) {
  if (Number.isFinite(inMinutes) && inMinutes > 0) {
    if (inMinutes > 60 * 24 * 365) throw new Error('Слишком далеко: не больше года вперёд.');
    return new Date(now + Math.round(inMinutes * 60000));
  }
  if (!at) throw new Error('Не указано время напоминания.');
  const s = String(at).trim();
  const d = at instanceof Date ? at : new Date(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s) ? s : s.replace(' ', 'T'));
  if (isNaN(d)) throw new Error(`Не понял время «${at}». Нужен формат ГГГГ-ММ-ДДTЧЧ:ММ.`);
  if (d.getTime() < now - 60000) throw new Error('Это время уже прошло.');
  if (d.getTime() - now > 365 * 864e5) throw new Error('Слишком далеко: не больше года вперёд.');
  return d;
}

// Следующее срабатывание повторяющегося напоминания (то же время суток).
function nextOccurrence(iso, repeat, now = Date.now()) {
  const d = new Date(iso);
  const step = () => {
    d.setDate(d.getDate() + (repeat === 'weekly' ? 7 : 1));
    if (repeat === 'weekdays') while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  };
  do step(); while (d.getTime() <= now);
  return d.toISOString();
}

class Reminders {
  constructor(file, notify = () => {}) {
    this.file = file;
    this.notify = notify; // (event: 'due'|'missed', job, extra)
    this.jobs = this._load();
    this.timer = null;
  }

  _load() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(j) ? j : [];
    } catch (_) { return []; }
  }

  _save() {
    const active = this.jobs.filter((j) => ACTIVE.includes(j.status));
    const done = this.jobs.filter((j) => !ACTIVE.includes(j.status)).slice(-KEEP_DONE);
    this.jobs = [...active, ...done];
    try { fs.writeFileSync(this.file, JSON.stringify(this.jobs, null, 2)); } catch (_) {}
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    setTimeout(() => this.tick(), 3000);
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  add({ text, speech, at, inMinutes, repeat }) {
    const what = String(text || '').trim();
    if (!what) throw new Error('Не указано, о чём напомнить.');
    const when = parseWhen({ at, inMinutes });
    const job = {
      id: crypto.randomBytes(3).toString('hex'),
      text: what,
      speech: String(speech || '').trim() || `Напоминаю: ${what}.`,
      at: when.toISOString(),
      repeat: REPEATS.includes(repeat) ? repeat : 'none',
      createdAt: new Date().toISOString(),
      status: 'pending'
    };
    this.jobs.push(job);
    this._save();
    return job;
  }

  active() { return this.jobs.filter((j) => ACTIVE.includes(j.status)).sort((a, b) => a.at.localeCompare(b.at)); }

  get(id) { return this.jobs.find((j) => j.id === String(id || '').trim()); }

  cancel(id) {
    const j = this.get(id);
    if (!j || !ACTIVE.includes(j.status)) return null;
    j.status = 'cancelled';
    this._save();
    return j;
  }

  tick() {
    const now = Date.now();
    let changed = false;
    for (const j of this.jobs) {
      if (j.status !== 'pending') continue;
      const due = new Date(j.at).getTime();
      if (due > now) continue;
      const late = now - due > LATE_MS;
      const fired = { ...j };
      if (j.repeat && j.repeat !== 'none') {
        j.at = nextOccurrence(j.at, j.repeat, now); // повторяющееся остаётся активным
        j.lastFired = new Date(now).toISOString();
      } else {
        j.status = late ? 'missed' : 'done';
        j.firedAt = new Date(now).toISOString();
      }
      changed = true;
      try { this.notify(late ? 'missed' : 'due', fired); } catch (_) {}
    }
    if (changed) this._save();
  }
}

module.exports = { Reminders, parseWhen, nextOccurrence, REPEATS, LATE_MS };
