// Расписание: формат JSON, дни (день/неделя/месяц/дни недели/без конца), срабатывание с «за N минут», без повторов, голос и инструмент.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const APP = process.argv[2];
const Module = require('module'); const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return { app: { getPath: () => '/tmp' }, shell: { openExternal: async () => {} } }; return orig.call(this, req, ...a); };
const S = require(APP + '/src/schedule.js');

(async () => {
  // формат
  const [p] = S.parseImport(JSON.stringify({ title: 'План на 22 декабря', date: '2026-12-22', before: 5, items: [{ time: '9:00', text: 'Квиз' }, { time: '08:30', end: '09:00', text: 'Вакансии' }, { time: 'потом', text: 'плохо' }] }));
  assert.deepStrictEqual(p.items.map((x) => x.time), ['08:30', '09:00'], 'сортировка и отбор');
  assert.deepStrictEqual(p.when, { from: '2026-12-22', to: '2026-12-22', days: [1, 2, 3, 4, 5, 6, 7] });
  assert.strictEqual(S.whenText(p), 'вт, 22 декабря');
  assert.strictEqual(S.parseImport('[{"time":"10:00","text":"x"}]')[0].items.length, 1, 'просто массив пунктов');
  assert.strictEqual(S.parseImport('{"plans":[{"items":[{"time":"10:00","text":"a"}]},{"items":[{"time":"11:00","text":"b"}]}]}').length, 2);
  assert.throws(() => S.parseImport('не json'), /JSON/);
  assert.throws(() => S.parseImport('{"items":[]}'), /нет пунктов/);
  const wk = S.normPlan({ from: '2026-12-21', to: '2026-12-27', days: 'будни', items: [{ time: '9:00', text: 'x' }] });
  assert.strictEqual(S.whenText(wk), '21–27 декабря, по будням');
  assert.ok(S.activeOn(wk, new Date(2026, 11, 22)) && !S.activeOn(wk, new Date(2026, 11, 26)) && !S.activeOn(wk, new Date(2026, 11, 28)), 'будни недели');
  const ever = S.normPlan({ from: '2026-12-21', to: '', days: ['сб', 'вс'], items: [{ time: '10:00', text: 'x' }] });
  assert.ok(S.activeOn(ever, new Date(2027, 5, 5)) && !S.activeOn(ever, new Date(2027, 5, 7)), 'без конца, только выходные');
  // выгрузка → загрузка: тот же id, те же пункты
  const back = S.parseImport(JSON.stringify(S.exportPlan(wk)))[0];
  assert.strictEqual(back.id, wk.id); assert.deepStrictEqual(back.when, wk.when); assert.deepStrictEqual(back.items.map((x) => x.text), ['x']);

  // срабатывание
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sch-'));
  const file = path.join(dir, 'schedules.json');
  const due = [];
  let now = new Date(2026, 11, 22, 8, 0);
  const sc = new S.Schedules(file, (e) => due.push(e), { now: () => now });
  sc.upsert(p);
  assert.strictEqual(sc.dayItems(new Date(2026, 11, 22)).length, 2);
  assert.strictEqual(sc.dayItems(new Date(2026, 11, 23)).length, 0);
  sc.tick(new Date(2026, 11, 22, 8, 24)); assert.strictEqual(due.length, 0, 'рано');
  sc.tick(new Date(2026, 11, 22, 8, 25)); assert.strictEqual(due.length, 1, 'за 5 минут до 08:30');
  assert.strictEqual(due[0].speech, 'Через 5 минут по расписанию: Вакансии.');
  assert.strictEqual(new Date(due[0].at).getHours(), 8); assert.strictEqual(new Date(due[0].at).getMinutes(), 30);
  sc.tick(new Date(2026, 11, 22, 8, 27)); assert.strictEqual(due.length, 1, 'не повторяет');
  // перезапуск программы — отметки сохранены, повторов нет
  const sc2 = new S.Schedules(file, (e) => due.push(e));
  sc2.tick(new Date(2026, 11, 22, 8, 28)); assert.strictEqual(due.length, 1, 'после перезапуска не повторяет');
  // открыли программу через 20 минут — старое не напоминает
  sc2.tick(new Date(2026, 11, 22, 9, 20)); assert.strictEqual(due.length, 1, 'слишком поздно — молчит');
  // выключенное — молчит
  sc.upsert({ ...p, on: false });
  const sc3 = new S.Schedules(file, (e) => due.push(e));
  sc3.tick(new Date(2026, 11, 22, 8, 55)); assert.strictEqual(due.length, 1);
  assert.strictEqual(sc3.list().length, 1, 'с тем же id — замена, а не второе расписание');
  assert.ok(sc3.remove(p.id)); assert.strictEqual(sc3.list().length, 0);

  // голос
  assert.deepStrictEqual(S.parseScheduleCmd('Что у меня по расписанию?'), { action: 'show', day: 0 });
  assert.deepStrictEqual(S.parseScheduleCmd('расписание на завтра'), { action: 'show', day: 1 });
  assert.strictEqual(S.parseScheduleCmd('составь расписание на завтра: в 9 собеседование'), null, 'составить — к Claude');
  const { IntentHandler } = require(APP + '/src/intents.js');
  const h = new IntentHandler({ schedule: { show: async (d) => 'день ' + d } });
  const r = await h.handle('расписание на завтра', { only: 'reminder' });
  assert.ok(r.schedule && r.reply === 'день 1');
  // инструмент Claude: создать по голосовой просьбе
  const tools = require(APP + '/src/tools.js');
  let made = null;
  const ctx = { schedule: { create: (pl) => { made = S.normPlan(pl); return { ...made, whenText: S.whenText(made) }; }, list: () => [], show: async () => 'ok', remove: () => 'ok' } };
  const out = await tools.get('schedule_plan').run({ action: 'create', title: 'Завтра', from: '2026-12-22', items: [{ time: '9:00', text: 'Собеседование' }, { time: '11:00', text: 'Регистрация' }], before: 10 }, ctx);
  assert.ok(/сохранено: вт, 22 декабря, пунктов: 2, напоминание за 10 мин/.test(out), out);
  assert.strictEqual(made.when.to, '2026-12-22', 'без to — один день');
  console.log('schedule: ок');
})().catch((err) => { console.error(err); process.exit(1); });
