'use strict';
// Расписания (раздел «Напоминания»): план дня из пунктов «время — дело», который работает в выбранные дни —
// один день, неделя, месяц, свой период или каждый день (можно только по выбранным дням недели).
// Загружается JSON-файлом или собирается в приложении; в нужное время помощник напоминает голосом.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_PLANS = 50;
const MAX_ITEMS = 60;
const GRACE_MIN = 10; // программу открыли чуть позже — всё равно напомнить, но не старше 10 минут
const BEFORE = [0, 5, 10, 15, 30];
const WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

const uid = () => crypto.randomBytes(5).toString('hex');
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!m) return null; const d = new Date(+m[1], +m[2] - 1, +m[3]); return d.getMonth() === +m[2] - 1 ? d : null; };
const isoDay = (d) => ((d.getDay() + 6) % 7) + 1; // пн = 1 … вс = 7
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

// «8:30», «08.30», «830», «8» → «08:30»
function normTime(v) {
  const s = String(v ?? '').trim().replace(/[.\-ч]/g, ':').replace(/\s+/g, '');
  let m = s.match(/^(\d{1,2}):(\d{2})$/) || s.match(/^(\d{1,2})(\d{2})$/);
  if (!m && /^\d{1,2}$/.test(s)) m = [s, s, '00'];
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  return h < 24 && mi < 60 ? `${pad(h)}:${pad(mi)}` : null;
}
// Дни недели: [1,2,3], ["пн","вт"], ["mon"], "будни", "выходные"
function normDays(v) {
  if (v === 'будни' || v === 'weekdays') return [1, 2, 3, 4, 5];
  if (v === 'выходные' || v === 'weekend') return [6, 7];
  const en = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const out = (Array.isArray(v) ? v : []).map((x) => {
    if (Number.isInteger(+x) && +x >= 1 && +x <= 7) return +x;
    const s = String(x).toLowerCase().slice(0, 3);
    const i = WD.indexOf(s.slice(0, 2)); if (i >= 0) return i + 1;
    const j = en.indexOf(s); return j >= 0 ? j + 1 : null;
  }).filter(Boolean);
  const u = [...new Set(out)].sort();
  return u.length ? u : [1, 2, 3, 4, 5, 6, 7];
}
function normItem(it) {
  if (!it || typeof it !== 'object') return null;
  const time = normTime(it.time ?? it.start ?? it.at ?? it['время']);
  const text = String(it.text ?? it.title ?? it.task ?? it.name ?? it['дело'] ?? '').trim().slice(0, 200);
  if (!time || !text) return null;
  const end = normTime(it.end ?? it.until ?? '') || '';
  return { id: String(it.id || uid()).slice(0, 20), time, end: end && end > time ? end : '', text, note: String(it.note ?? it['заметка'] ?? '').trim().slice(0, 300) };
}
function normPlan(p, { today = new Date() } = {}) {
  if (Array.isArray(p)) p = { items: p };
  if (!p || typeof p !== 'object') return null;
  if (p.schedule && typeof p.schedule === 'object') p = { ...p.schedule, ...p, schedule: undefined };
  const items = (Array.isArray(p.items) ? p.items : []).map(normItem).filter(Boolean)
    .sort((a, b) => a.time.localeCompare(b.time)).slice(0, MAX_ITEMS);
  const w = p.when || p;
  const from = parseYmd(w.from || w.date || w.start_date) ? ymd(parseYmd(w.from || w.date || w.start_date)) : ymd(today);
  let to = w.forever || w.to === '' || w.to === null ? '' : parseYmd(w.to || w.end_date) ? ymd(parseYmd(w.to || w.end_date)) : from; // без «to» — один день
  if (to && to < from) to = from;
  const before = BEFORE.includes(Number(p.before ?? p.remind_before)) ? Number(p.before ?? p.remind_before) : 0;
  return {
    id: String(p.id || uid()).slice(0, 20),
    title: String(p.title || p.name || 'Расписание').trim().slice(0, 80),
    items,
    when: { from, to, days: normDays(w.days ?? w.weekdays) },
    before,
    on: p.on !== false,
  };
}
// Импорт файла: один план, массив пунктов или { plans: [...] }
function parseImport(text, opts) {
  let data;
  try { data = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { throw new Error('Файл не похож на JSON: ' + e.message); }
  const list = data && Array.isArray(data.plans) ? data.plans : [data];
  const plans = list.map((p) => normPlan(p, opts)).filter((p) => p && p.items.length);
  if (!plans.length) throw new Error('В файле нет пунктов расписания. Нужен список items: [{ "time": "09:00", "text": "…" }].');
  return plans;
}
// Для выгрузки и правки «снаружи» — понятный JSON
function exportPlan(p) {
  return { id: p.id, title: p.title, from: p.when.from, to: p.when.to, days: p.when.days.length === 7 ? undefined : p.when.days.map((d) => WD[d - 1]), before: p.before || undefined, items: p.items.map(({ time, end, text, note }) => ({ time, end: end || undefined, text, note: note || undefined })) };
}

function activeOn(p, date) {
  const d = ymd(date);
  if (!p.on || d < p.when.from || (p.when.to && d > p.when.to)) return false;
  return p.when.days.includes(isoDay(date));
}
// «вт, 22 декабря» · «22–28 декабря» · «с 22 декабря, каждый день» · «… по будням»
function whenText(p) {
  const f = parseYmd(p.when.from), t = parseYmd(p.when.to);
  const dm = (d) => `${d.getDate()} ${MONTHS_GEN[d.getMonth()]}`;
  let s;
  if (!t) s = `с ${dm(f)}, без конца`;
  else if (p.when.from === p.when.to) s = `${WD[isoDay(f) - 1]}, ${dm(f)}`;
  else if (f.getMonth() === t.getMonth() && f.getFullYear() === t.getFullYear()) s = `${f.getDate()}–${dm(t)}`;
  else s = `${dm(f)} – ${dm(t)}`;
  const days = p.when.days;
  if (p.when.from !== p.when.to && days.length < 7) s += days.join() === '1,2,3,4,5' ? ', по будням' : days.join() === '6,7' ? ', по выходным' : ', ' + days.map((d) => WD[d - 1]).join(', ');
  return s;
}
const plural = (n, a, b, c) => { const d = n % 10, dd = n % 100; return `${n} ${d === 1 && dd !== 11 ? a : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? b : c}`; };
const points = (n) => plural(n, 'пункт', 'пункта', 'пунктов');
const speechOf = (p, it) => (p.before ? `Через ${p.before} минут по расписанию: ${it.text}.` : `По расписанию: ${it.text}.`);

class Schedules {
  constructor(file, onDue = () => {}, { now = () => new Date() } = {}) {
    this.file = file;
    this.onDue = onDue;
    this.now = now;
    this.data = { plans: [], fired: {} };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (_) {}
    if (!Array.isArray(this.data.plans)) this.data.plans = [];
    this.data.plans = this.data.plans.map((p) => normPlan(p)).filter(Boolean);
    this.timer = null;
  }
  save() { try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.data, null, 1)); } catch (_) {} }
  list() { return this.data.plans.map((p) => ({ ...p, whenText: whenText(p) })); }
  get(id) { return this.data.plans.find((p) => p.id === id) || null; }
  upsert(raw) {
    const p = normPlan(raw, { today: this.now() });
    if (!p) throw new Error('Пустое расписание.');
    if (!p.items.length) throw new Error('В расписании нет ни одного пункта с временем и делом.');
    const i = this.data.plans.findIndex((x) => x.id === p.id);
    if (i >= 0) this.data.plans[i] = p;
    else { if (this.data.plans.length >= MAX_PLANS) throw new Error(`Не больше ${MAX_PLANS} расписаний.`); this.data.plans.push(p); }
    this.save();
    return { ...p, whenText: whenText(p) };
  }
  remove(id) { const n = this.data.plans.length; this.data.plans = this.data.plans.filter((p) => p.id !== id); this.save(); return this.data.plans.length < n; }
  findByTitle(q) { q = String(q || '').toLowerCase().trim(); return this.data.plans.filter((p) => p.title.toLowerCase() === q || (q.length >= 3 && p.title.toLowerCase().includes(q))); }
  // Пункты на дату из всех действующих расписаний, по времени
  dayItems(date = this.now()) {
    return this.data.plans.filter((p) => activeOn(p, date))
      .flatMap((p) => p.items.map((it) => ({ ...it, plan: p.title, planId: p.id })))
      .sort((a, b) => a.time.localeCompare(b.time));
  }
  start() { if (this.timer) return; this.timer = setInterval(() => this.tick(), 15000); setTimeout(() => this.tick(), 5000); }
  stop() { clearInterval(this.timer); this.timer = null; }
  tick(now = this.now()) {
    const day = ymd(now);
    let changed = false;
    for (const p of this.data.plans) {
      if (!activeOn(p, now)) continue;
      for (const it of p.items) {
        const [h, mi] = it.time.split(':').map(Number);
        const start = new Date(now); start.setHours(h, mi, 0, 0);
        const at = new Date(start.getTime() - p.before * 60000);
        const diff = now - at;
        if (diff < 0 || diff > GRACE_MIN * 60000) continue;
        const key = `${p.id}|${it.id}|${it.time}|${p.before}`;
        if (this.data.fired[key] === day) continue;
        this.data.fired[key] = day; changed = true;
        try { this.onDue({ plan: p, item: it, at: start.toISOString(), speech: speechOf(p, it) }); } catch (_) {}
      }
    }
    if (changed) { // старые отметки не копим
      const old = ymd(addDays(now, -2));
      for (const [k, v] of Object.entries(this.data.fired)) if (v < old) delete this.data.fired[k];
      this.save();
    }
  }
}

// Голосом: «что у меня по расписанию», «расписание на завтра», «покажи расписание на сегодня»
function parseScheduleCmd(text) {
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е').replace(/[.,!?…]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/расписани/.test(t) || t.length > 120) return null;
  if (/(составь|создай|сделай|добавь|запиши|поставь|измени|удали|перенеси|напиши)/.test(t)) return null; // это — к Claude
  const day = /послезавтра/.test(t) ? 2 : /завтра/.test(t) ? 1 : 0;
  if (/(что|какое|покажи|расскажи|озвучь|прочитай|мое|моё|план|^расписание( на (сегодня|завтра|послезавтра))?$)/.test(t)) return { action: 'show', day };
  return null;
}

module.exports = { points, Schedules, normPlan, normItem, normTime, normDays, parseImport, exportPlan, activeOn, whenText, parseScheduleCmd, ymd, parseYmd, isoDay, BEFORE, WD, MONTHS_GEN };
