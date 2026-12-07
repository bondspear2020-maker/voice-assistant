// Напоминания без Claude: разбор времени по-русски (цифрами и словами) и диалог в локальном обработчике.
const assert = require('assert');
const APP = process.argv[2];
const R = require(APP + '/src/reminder-intent.js');
const I = require(APP + '/src/intents.js');
const { isCommand } = require(APP + '/src/command-cache.js');

const now = new Date(2026, 11, 7, 14, 0); // понедельник, 14:00
const p = (t) => { const r = R.parseReminder(t, now); return r && { ...r, at: r.at && R.localIso(r.at) }; };
const eq = (t, text, at, extra = {}) => {
  const r = p(t);
  assert.ok(r && r.op === 'add', t);
  assert.strictEqual(r.text, text, t);
  assert.strictEqual(r.at, at, t);
  for (const k of Object.keys(extra)) assert.strictEqual(r[k], extra[k], t + ' / ' + k);
};
eq('Напомни через 20 минут выключить плиту', 'выключить плиту', '2026-12-07T14:20', { inMinutes: 20 });
eq('напомни в 15:30 разбудить Таню', 'разбудить Таню', '2026-12-07T15:30');
eq('Добавь напоминание завтра в девять утра позвонить маме', 'позвонить маме', '2026-12-08T09:00');
eq('поставь напоминание на пятнадцать тридцать встреча с врачом', 'встреча с врачом', '2026-12-07T15:30');
eq('напоминание через полчаса проверить духовку', 'проверить духовку', '2026-12-07T14:30');
eq('через час напомни мне, что нужно забрать посылку', 'забрать посылку', '2026-12-07T15:00');
eq('напомни через два часа тридцать минут выпить воды', 'выпить воды', '2026-12-07T16:30', { inMinutes: 150 });
eq('напомни в пятницу в 10 про отчёт', 'отчёт', '2026-12-11T10:00');
eq('напомни в 3 позвонить', 'позвонить', '2026-12-07T15:00'); // «в 3» днём — это 15:00
eq('напомни в 9 полить цветы', 'полить цветы', '2026-12-07T21:00');
eq('напомни в 9 утра полить цветы', 'полить цветы', '2026-12-08T09:00');
eq('напомни в половине шестого забрать сына', 'забрать сына', '2026-12-07T17:30');
eq('напомни в час дня пообедать', 'пообедать', '2026-12-08T13:00');
eq('напомни в семь вечера про ужин', 'ужин', '2026-12-07T19:00');
eq('а-а-а, напомни, э-э, через 5 минут чай', 'чай', '2026-12-07T14:05');
eq('напомни по будням в 8 30 сделать зарядку', 'сделать зарядку', '2026-12-08T08:30', { repeat: 'weekdays' });
eq('напоминай каждый понедельник в 9 вынести мусор', 'вынести мусор', '2026-12-14T09:00', { repeat: 'weekly' });
eq('каждый день в 9 напоминай про таблетки', 'таблетки', '2026-12-08T09:00', { daily: true });
eq('запланируй напоминание прогулка в 18:00', 'прогулка', '2026-12-07T18:00', { daily: true });
eq('напомни позвонить маме', 'позвонить маме', null);
eq('напомни ещё раз через 10 минут', '', '2026-12-07T14:10', { again: true });
assert.strictEqual(p('какие у меня напоминания').op, 'list');
assert.strictEqual(p('отмени напоминание про плиту').query, 'плиту');
for (const t of ['напомни, кто написал Войну и мир', 'что ты мне напомнила', 'как дела', 'отложи письмо']) assert.strictEqual(p(t), null, t);
// к локальной модели «напоминание …» не попадает (иначе она отвечает «напомню», а ничего не ставится)
assert.ok(isCommand('напоминание через 5 минут чай'));
assert.ok(!isCommand('напомни, кто написал Войну и мир'));
// ответ локальной модели
assert.strictEqual(R.localIso(R.parseLlm('{"at":"2026-12-07T19:00","text":"ужин"}', now).at), '2026-12-07T19:00');
assert.strictEqual(R.parseLlm('{"at":"2026-12-01T19:00","text":"ужин"}', now).at, null, 'прошедшее время — нет');
assert.strictEqual(R.parseLlm('не знаю', now), null);
assert.strictEqual(R.speechOf('выключить плиту'), 'Напоминаю: пора выключить плиту.');
assert.strictEqual(R.sayIn(90), 'через полтора часа');

(async () => {
  const calls = [];
  let active = [], daily = [{ name: 'Обед', time: '13:00', on: true }];
  const mk = (extra = {}) => new I.IntentHandler({
    contacts: () => [], gender: () => 'female',
    reminders: { active: () => active }, daily: { list: () => daily },
    runTool: async (name, input) => { calls.push([name, input]); return 'ok'; },
    lastReminder: () => ({ text: 'выключить плиту', speech: 'Пора выключить плиту' }),
    claude: () => false, ...extra
  }, { ttl: 60000, now: () => now.getTime() });
  let h = mk();
  let r = await h.handle('Напомни через 20 минут выключить плиту');
  assert.strictEqual(r.reply, 'Хорошо, через 20 минут напомню: выключить плиту.');
  assert.deepStrictEqual(calls.pop(), ['add_reminder', { text: 'выключить плиту', speech: 'Напоминаю: пора выключить плиту.', repeat: 'none', in_minutes: 20 }]);
  r = await h.handle('добавь напоминание завтра в 9 позвонить маме');
  assert.strictEqual(r.reply, 'Хорошо, завтра в 9:00 напомню: позвонить маме.');
  assert.strictEqual(calls.pop()[1].at, '2026-12-08T09:00');
  // время не названо — переспрашивает
  r = await h.handle('напомни позвонить маме');
  assert.strictEqual(r.reply, 'Когда напомнить — позвонить маме?');
  r = await h.handle('в шесть вечера');
  assert.strictEqual(r.reply, 'Хорошо, в 18:00 напомню: позвонить маме.');
  // только «добавь напоминание» — и время, и суть
  assert.match((await h.handle('добавь напоминание')).reply, /^Когда напомнить\?/);
  assert.strictEqual((await h.handle('через полчаса')).reply, 'О чём напомнить?');
  assert.strictEqual((await h.handle('про духовку')).reply, 'Хорошо, через 30 минут напомню: духовку.');
  calls.length = 0;
  // ежедневное
  r = await h.handle('каждый день в 9 напоминай про таблетки');
  assert.strictEqual(r.reply, 'Хорошо, каждый день в 9:00 напомню: таблетки.');
  assert.deepStrictEqual(calls.pop(), ['scheduled_reminder', { action: 'add', name: 'Таблетки', time: '09:00' }]);
  await h.handle('запланируй напоминание обед в 14:00');
  assert.deepStrictEqual(calls.pop(), ['scheduled_reminder', { action: 'update', name: 'Обед', time: '14:00', on: true }]);
  // ещё раз — то же, что сработало
  r = await h.handle('отложи на 10 минут');
  assert.strictEqual(r.reply, 'Хорошо, через 10 минут напомню: выключить плиту.');
  assert.strictEqual(calls.pop()[1].speech, 'Пора выключить плиту');
  // список и отмена
  active = [{ id: 'a1', text: 'выключить плиту', at: new Date(2026, 11, 7, 14, 20).toISOString(), repeat: 'none' },
    { id: 'b2', text: 'позвонить маме', at: new Date(2026, 11, 8, 9, 0).toISOString(), repeat: 'none' }];
  r = await h.handle('какие у меня напоминания?');
  assert.strictEqual(r.reply, 'Напоминания: в 14:20 — выключить плиту; завтра в 9:00 — позвонить маме. каждый день: 13:00 — Обед.');
  r = await h.handle('отмени напоминание про плиту');
  assert.strictEqual(r.reply, 'Напоминание «выключить плиту» отменено.');
  assert.deepStrictEqual(calls.pop(), ['cancel_reminder', { id: 'a1' }]);
  r = await h.handle('удали напоминание про обед');
  assert.deepStrictEqual(calls.pop(), ['scheduled_reminder', { action: 'remove', name: 'Обед' }]);
  // время непривычное — спрашивает локальную модель
  h = mk({ llm: async (prompt) => { assert.match(prompt, /к обеду/); return '{"at":"2026-12-07T15:00","text":"купить хлеб"}'; } });
  r = await h.handle('напомни к обеду купить хлеб');
  assert.strictEqual(r.reply, 'Хорошо, в 15:00 напомню: купить хлеб.');
  h = mk({ llm: async () => '{"at":"2026-12-07T19:00","text":"купить вкусный торт"}' }); // выдумала слова — суть из фразы
  r = await h.handle('напомни к ужину купить хлеб');
  assert.strictEqual(r.reply, 'Хорошо, в 19:00 напомню: к ужину купить хлеб.');
  h = mk({ llm: async () => 'не знаю' }); // модель не помогла — переспрашиваем
  assert.match((await h.handle('напомни к ужину купить хлеб')).reply, /^Когда напомнить/);
  // нет локальной модели, есть Claude, время не разобрано — решает Claude
  h = mk({ claude: () => true });
  assert.strictEqual(await h.handle('напомни в без пятнадцати семь вечера позвонить'), null);
  // вопрос на знания — не напоминание
  assert.strictEqual(await mk().handle('напомни, кто написал Войну и мир'), null);
  // только напоминания (обработчик команд выключен)
  assert.strictEqual(await mk({ runTool: async () => 'ok' }).handle('открой проводник', { only: 'reminder' }), null);
  console.log('reminders: ok');
})().catch((e) => { console.error(e); process.exit(1); });
