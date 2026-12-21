// Видео на вечер: ссылки, голосовые команды, список с названиями от YouTube, напоминание вечером.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const APP = process.argv[2];
const Module = require('module'); const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return { app: { getPath: () => '/tmp' }, shell: { openExternal: async () => {} } }; return orig.call(this, req, ...a); };
const e = require(APP + '/src/evening.js');

(async () => {
  const ID = 'dQw4w9WgXcQ';
  for (const u of [`https://youtu.be/${ID}`, `https://www.youtube.com/watch?v=${ID}&list=PL1`, `https://m.youtube.com/watch?feature=share&v=${ID}`, `https://youtube.com/shorts/${ID}`, `https://www.youtube.com/live/${ID}?si=x`]) {
    assert.strictEqual(e.parseVideoUrl(u).id, ID, u);
  }
  assert.strictEqual(e.parseVideoUrl(`https://youtu.be/${ID}?t=95`).url, `https://www.youtube.com/watch?v=${ID}&t=95s`, 'время сохраняется');
  assert.strictEqual(e.parseVideoUrl('https://www.youtube.com/@channel'), null);
  assert.strictEqual(e.parseVideoUrl('просто текст'), null);

  const P = (t) => e.parseEvening(t);
  assert.deepStrictEqual(P('видео на вечер'), { action: 'show' });
  assert.deepStrictEqual(P('Что я отложил?'), { action: 'show' });
  assert.deepStrictEqual(P('отложи на вечер'), { action: 'add', url: null });
  assert.deepStrictEqual(P(`добавь на вечер https://youtu.be/${ID}`), { action: 'add', url: `https://www.youtube.com/watch?v=${ID}` });
  assert.deepStrictEqual(P('очисти список на вечер'), { action: 'clear' });
  for (const t of ['что глянуть вечером', 'что посмотреть вечером', 'отложи встречу на вечер', 'добавь задачу на вечер', 'напомни вечером позвонить маме']) assert.strictEqual(P(t), null, t);

  // список: название и канал из oEmbed, длительность со страницы
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('/oembed')) {
      if (url.includes('GONEGONE123')) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ title: 'Как устроен Docker', author_name: 'Канал Про' }) };
    }
    if (url.includes('watch?v=')) return { ok: true, status: 200, text: async () => '<html>"lengthSeconds":"3725"</html>' };
    throw new Error('unexpected ' + url);
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-'));
  const file = path.join(dir, 'evening.json');
  let now = new Date(2026, 11, 21, 12, 0).getTime();
  const L = new e.EveningList(file, { fetchImpl, now: () => now });
  assert.ok(/ничего не отложено/.test(L.summary().text));
  const r1 = await L.add(`https://youtu.be/${ID}?si=abc`);
  assert.ok(r1.ok && r1.item.title === 'Как устроен Docker' && r1.item.channel === 'Канал Про' && r1.item.length === 3725, JSON.stringify(r1));
  assert.ok(/Отложил на вечер/.test(r1.text));
  const r2 = await L.add(`https://www.youtube.com/watch?v=${ID}`);
  assert.ok(r2.ok && r2.dup, 'повтор не добавляется');
  assert.strictEqual(L.list().length, 1);
  assert.strictEqual((await L.add('https://youtu.be/GONEGONE123')).ok, false, 'удалённое видео');
  assert.strictEqual((await L.add('https://example.com')).ok, false);
  await L.add('https://youtu.be/abcdefghijk');
  assert.strictEqual(L.list()[0].id, 'abcdefghijk', 'новое — сверху');
  assert.ok(/На вечер 2 видео, всего 2 часа 4 минуты/.test(L.summary().text), L.summary().text);
  // сохраняется на диск
  assert.strictEqual(new e.EveningList(file, { fetchImpl }).list().length, 2);
  // напоминание: выключено — молчит; включено — раз в день после заданного времени
  assert.strictEqual(L.dueReminder(), false);
  L.setConfig({ remind: true, remindAt: '20:00' });
  assert.strictEqual(L.dueReminder(new Date(2026, 11, 21, 19, 59)), false, 'рано');
  assert.strictEqual(L.dueReminder(new Date(2026, 11, 21, 20, 0)), true, 'пора');
  assert.strictEqual(L.dueReminder(new Date(2026, 11, 21, 21, 0)), false, 'сегодня уже напомнили');
  assert.strictEqual(L.dueReminder(new Date(2026, 11, 22, 20, 5)), true, 'на следующий день снова');
  assert.deepStrictEqual(L.setConfig({ remindAt: '25:99' }), { remind: true, remindAt: '20:00' }, 'плохое время не сохраняется');
  // посмотрел — убрали
  assert.ok(L.remove(ID)); assert.strictEqual(L.list().length, 1);
  assert.strictEqual(L.clear(), 1); assert.strictEqual(L.dueReminder(new Date(2026, 11, 23, 21, 0)), false, 'пусто — не напоминаем');

  // голосом через обработчик команд
  const { IntentHandler } = require(APP + '/src/intents.js');
  const got = [];
  const evening = { show: async () => 'На вечер 2 видео', add: async (u) => { got.push(u); return 'Отложил'; }, clear: async () => 'очищен' };
  const h = new IntentHandler({ evening });
  const a = await h.handle('видео на вечер', { only: 'reminder' });
  assert.ok(a.evening && a.reply === 'На вечер 2 видео');
  assert.strictEqual((await h.handle('отложи на вечер')).reply, 'Отложил');
  assert.deepStrictEqual(got, [null], 'без ссылки — из буфера обмена');
  assert.strictEqual(await new IntentHandler({ evening, sportOff: () => true }).handle('видео на вечер', { only: 'reminder' }), null, 'модуль выключен');
  const fail = new IntentHandler({ evening: { add: async () => { throw new Error('В буфере обмена нет ссылки'); } } });
  const f = await fail.handle('отложи на вечер');
  assert.ok(f.error && /буфере/.test(f.reply));
  // инструмент для Claude
  const tools = require(APP + '/src/tools.js');
  const t = tools.get('yt_evening');
  assert.ok(t && /Модуль YouTube не подключён/.test(await t.run({ action: 'show' }, { moduleOn: () => false })));
  assert.strictEqual(await t.run({ action: 'show' }, { moduleOn: () => true, evening }), 'На вечер 2 видео');
  console.log('evening: ок');
})().catch((err) => { console.error(err); process.exit(1); });
