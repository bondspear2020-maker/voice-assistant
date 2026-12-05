// Локальный обработчик команд: разбор по основам слов, поиск получателя, диалог с подтверждением.
const assert = require('assert');
const APP = process.argv[2];
const I = require(APP + '/src/intents.js');

// --- дерево: действие + объект ---
const p = (t) => I.parse(t);
for (const t of ['Отправь письмо маме', 'отправлю письмо маме', 'отправить письмо маме', 'отправим письмо маме', 'отправишь маме письмо?',
  'пошли маме письмо', 'напиши письмо маме', 'скинь маме имейл', 'отправь маме по почте'])
  assert.deepStrictEqual(p(t) && p(t).recipient, ['маме'], t);
for (const t of ['какая погода', 'отправь сообщение маме', 'ты отправила письмо маме?', 'отправь ответ на письмо',
  'перешли это письмо маме', 'прочитай последнее письмо', 'письма от мамы', 'я написал письмо'])
  assert.strictEqual(p(t), null, t);
assert.strictEqual(p('отправь письмо Татьяне что я задержусь').text, 'я задержусь');
assert.strictEqual(p('Отправим имейл Игорю: встреча в пять, не опаздывай!').text, '');
assert.strictEqual(p('пошли по почте bob@mail.com что всё готово').email, 'bob@mail.com');
assert.deepStrictEqual(p('скинь письмо').recipient, []);

// --- имена в падежах ---
for (const [a, b] of [['Татьяна', 'татьяне'], ['мама', 'маме'], ['Игорь', 'игорю'], ['Павел', 'павлу'], ['Иванов', 'иванову'], ['Серёжа', 'сереже']])
  assert.ok(I.sameName(a, b), a + '/' + b);
for (const [a, b] of [['мама', 'маша'], ['оля', 'олег'], ['таня', 'тоня']]) assert.ok(!I.sameName(a, b), a + '/' + b);

const C = [{ name: 'Мама', email: 'mom@x.ru' }, { name: 'Татьяна Иванова', email: 'tanya@x.ru' }, { name: 'Татьяна Петрова', email: 'tp@x.ru' },
  { name: 'Игорь, Гоша', email: 'igor@x.ru' }, { name: 'Павел Иванов', email: 'pav@x.ru' }];
const emails = (r) => I.matchContacts(r, C).map((c) => c.email);
assert.deepStrictEqual(emails(['гоше']), ['igor@x.ru']);
assert.deepStrictEqual(emails(['татьяне']), ['tanya@x.ru', 'tp@x.ru']);
assert.deepStrictEqual(emails(['татьяне', 'петровой']), ['tp@x.ru']);
assert.deepStrictEqual(emails(['маше']), []);

// --- диалог ---
(async () => {
  let t = 0;
  const sent = [];
  const mk = (extra = {}) => new I.IntentHandler({
    contacts: () => C, mailReady: () => true, gender: () => 'female',
    findContact: async (v) => (v[0] === 'сережа' ? [{ name: 'Сергей', email: 'serg@x.ru', count: 4 }] : []),
    sendEmail: async (m) => { sent.push(m); }, ...extra
  }, { ttl: 1000, now: () => t });
  const talk = async (h, lines) => { const out = []; for (const l of lines) { const r = await h.handle(l); out.push(r && r.reply); } return out; };

  let h = mk();
  let o = await talk(h, ['Отправим имейл Игорю: встреча в пять, не опаздывай!', 'да']);
  assert.match(o[0], /Игорь \(igor@x\.ru\).*Встреча в пять, не опаздывай!/);
  assert.match(o[1], /^Отправила/);
  assert.deepStrictEqual(sent.pop(), { to: 'igor@x.ru', subject: 'Встреча в пять, не опаздывай', text: 'Встреча в пять, не опаздывай!' });

  o = await talk(h, ['напиши письмо Павлу Иванову привет как дела', 'ага']);
  assert.match(o[0], /Павел Иванов.*«Привет как дела»/);
  assert.strictEqual(sent.pop().to, 'pav@x.ru');

  o = await talk(h, ['отправь письмо Татьяне', 'второй', 'Завтра созвон в 10', 'давай']);
  assert.match(o[0], /Кому именно/); assert.match(o[1], /Что написать/);
  assert.strictEqual(sent.pop().to, 'tp@x.ru');

  o = await talk(h, ['отправь письмо', 'маме', 'Нет хлеба, купи', 'отправляй']);
  assert.match(o[0], /Кому/);
  assert.deepStrictEqual(sent.pop(), { to: 'mom@x.ru', subject: 'Нет хлеба, купи', text: 'Нет хлеба, купи' }); // «нет» в тексте — не отказ

  o = await talk(h, ['отправь письмо маме я задержусь на час', 'нет', 'какая погода']);
  assert.match(o[0], /«Я задержусь на час»/); assert.match(o[1], /не отправляю/); assert.strictEqual(o[2], null);

  o = await talk(h, ['отправь письмо Серёже что всё ок', 'да']); // из переписки Gmail
  assert.strictEqual(sent.pop().to, 'serg@x.ru');

  o = await talk(h, ['отправь письмо Маше']);
  assert.match(o[0], /Не нашла адрес/); assert.strictEqual(h.pending, false);

  // ожидание ответа истекло — фраза снова идёт как новая команда
  o = await talk(h, ['отправь письмо маме']); t += 5000;
  assert.strictEqual(await h.handle('какая погода'), null);

  // почта не настроена
  h = mk({ mailReady: () => false });
  assert.match((await h.handle('отправь письмо маме')).reply, /не настроена/);

  assert.strictEqual(sent.length, 0);
  console.log('intents: ok');
})().catch((e) => { console.error(e); process.exit(1); });
