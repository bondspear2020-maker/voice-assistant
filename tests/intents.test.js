// Локальный обработчик команд: разбор по основам слов, поиск получателя, диалог с подтверждением.
const assert = require('assert');
const APP = process.argv[2];
const I = require(APP + '/src/intents.js');

// --- дерево: действие + объект ---
const p = (t) => I.parse(t);
for (const t of ['Отправь письмо маме', 'Слушай, напиши письмо маме', 'напиши маме письмо', 'Напишите письмо маме', 'отправлю письмо маме', 'отправить письмо маме', 'отправим письмо маме', 'отправишь маме письмо?',
  'пошли маме письмо', 'напиши письмо маме', 'скинь маме имейл', 'отправь маме по почте'])
  assert.deepStrictEqual(p(t) && p(t).recipient, ['маме'], t);
for (const t of ['какая погода', 'отправь сообщение маме', 'ты отправила письмо маме?', 'отправь ответ на письмо',
  'перешли это письмо маме', 'прочитай последнее письмо', 'какая погода завтра, если что напиши письмо маме', 'письма от мамы', 'я написал письмо'])
  assert.strictEqual(p(t), null, t);
assert.strictEqual(p('отправь письмо Татьяне что я задержусь').text, 'я задержусь');
assert.strictEqual(p('Отправь письмо Тане. Напиши, что я её люблю очень.').text, 'я её люблю очень.');
assert.strictEqual(I.cleanBody('Напиши, что текст важный'), 'текст важный');
{ // стоп-слова в тексте письма не мешают («вот это всё», «прочитай», «ответь» — внутри текста)
  const r = p('Напиши письмо Тане, скажи, что я её очень люблю. Приглашаю её на вот это всё действие, ответь скорее');
  assert.deepStrictEqual(r.recipient, ['тане']); assert.match(r.text, /^я её очень люблю\. Приглашаю её на вот это всё/);
  assert.strictEqual(p('отправь письмо маме я задержусь, прочитай это вечером').recipient[0], 'маме');
}
assert.strictEqual(p('Отправим имейл Игорю: встреча в пять, не опаздывай!').text, 'встреча в пять, не опаздывай!');
{ // «э-э-э» в речи, текст в кавычках, «потому что» внутри текста не режет письмо
  const r = p('Напиши, э-э-э, Тане письмо, э-э-э, любимое: «Давай пойдем попьем чаёсик или чего-нибудь вкусненького сделаем, потому что еще чай закупка, час закупка, блин».');
  assert.strictEqual(r.recipient[0], 'тане');
  assert.strictEqual(r.text, 'Давай пойдем попьем чаёсик или чего-нибудь вкусненького сделаем, потому что еще чай закупка, час закупка, блин.');
  assert.strictEqual(p('напиши письмо маме "купи хлеба"').text, 'купи хлеба');
  assert.strictEqual(p('отправь письмо маме, э-э, что я задержусь').text, 'я задержусь');
}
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
  // «Отправь письмо» — утверждение: уходит сразу, без «Да или нет?»; «напиши, что» в письмо не попадает
  let o = await talk(h, ['Отправим имейл Игорю: встреча в пять, не опаздывай!']);
  assert.match(o[0], /^Отправила письмо — Игорь \(igor@x\.ru\)/);
  assert.deepStrictEqual(sent.pop(), { to: 'igor@x.ru', subject: 'Встреча в пять, не опаздывай', text: 'Встреча в пять, не опаздывай!' });
  assert.strictEqual(h.pending, false);

  o = await talk(h, ['отправь письмо маме, напиши, что я её люблю очень.']);
  assert.deepStrictEqual(sent.pop(), { to: 'mom@x.ru', subject: 'Я её люблю очень', text: 'Я её люблю очень.' });

  o = await talk(h, ['напиши письмо Павлу Иванову привет как дела']);
  assert.match(o[0], /Павел Иванов.*«Привет как дела»/);
  assert.strictEqual(sent.pop().to, 'pav@x.ru');

  o = await talk(h, ['отправь письмо Татьяне', 'второй', 'Напиши, что завтра созвон в 10']);
  assert.match(o[0], /Кому именно/); assert.match(o[1], /Что написать/); assert.match(o[2], /^Отправила/);
  assert.deepStrictEqual(sent.pop(), { to: 'tp@x.ru', subject: 'Завтра созвон в 10', text: 'Завтра созвон в 10' });

  o = await talk(h, ['отправь письмо', 'маме', 'Нет хлеба, купи']);
  assert.match(o[0], /Кому/);
  assert.deepStrictEqual(sent.pop(), { to: 'mom@x.ru', subject: 'Нет хлеба, купи', text: 'Нет хлеба, купи' }); // «нет» в тексте — не отказ

  o = await talk(h, ['отправь письмо маме что-то случилось']);
  assert.strictEqual(sent.pop().text, 'Что-то случилось');

  o = await talk(h, ['отправь письмо маме', 'отмена', 'какая погода']);
  assert.match(o[1], /не отправляю|отменено/); assert.strictEqual(o[2], null);

  o = await talk(h, ['отправь письмо Серёже что всё ок']); // из переписки Gmail
  assert.strictEqual(sent.pop().to, 'serg@x.ru');

  o = await talk(h, ['отправь письмо Маше']);
  assert.match(o[0], /Не нашла адрес/); assert.strictEqual(h.pending, false);

  // подтверждение можно вернуть (deps.confirm)
  h = mk({ confirm: () => true });
  o = await talk(h, ['отправь письмо маме что я задержусь', 'нет']);
  assert.match(o[0], /Да или нет/); assert.match(o[1], /не отправляю/);
  o = await talk(h, ['отправь письмо маме что я задержусь', 'да']);
  assert.strictEqual(sent.pop().text, 'Я задержусь');
  h = mk();

  // текст оформляет локальная LLM; окно подтверждения
  {
    const seen = [];
    const hc = mk({
      compose: async ({ text, toName }) => ({ subject: 'Приглашение на чай', body: `${toName}, приходи сегодня на чай!` }),
      approve: async (d) => { seen.push(d); return seen.length === 1; }
    });
    o = await talk(hc, ['напиши письмо маме с таким текстом: пригласи её на чай']);
    assert.deepStrictEqual(sent.pop(), { to: 'mom@x.ru', subject: 'Приглашение на чай', text: 'Мама, приходи сегодня на чай!' });
    assert.strictEqual(seen[0].composed, true); assert.strictEqual(seen[0].name, 'Мама');
    o = await talk(hc, ['напиши письмо маме что я задержусь']); // во втором окне — «Отмена»
    assert.match(o[0], /не отправляю/); assert.strictEqual(sent.length, 0);
    const hf = mk({ compose: async () => { throw new Error('timeout'); } }); // LLM не ответила — как продиктовано
    await talk(hf, ['напиши письмо маме что я задержусь']);
    assert.strictEqual(sent.pop().text, 'Я задержусь');
  }

  // «Открой / закрой …» — вызывает настоящие инструменты
  {
    const ran = [];
    const ha = mk({ runTool: async (name, input) => { ran.push({ name, input }); return name === 'close_app' ? 'Закрыто: chrome' : 'ok'; } });
    assert.strictEqual((await ha.handle('Открой проводник.')).reply, 'Проводник открыт.');
    assert.strictEqual((await ha.handle('Закрой проводник')).reply, 'Проводник закрыт.');
    assert.strictEqual((await ha.handle('открой загрузки')).reply, 'Папка «Загрузки» открыта.');
    assert.strictEqual((await ha.handle('запусти блокнот')).reply, 'Блокнот открыт.');
    assert.strictEqual((await ha.handle('закрой хром')).reply, 'Chrome закрыт.');
    assert.deepStrictEqual(ran, [{ name: 'open_explorer', input: {} }, { name: 'close_folder', input: { all: true } },
      { name: 'open_explorer', input: { location: 'downloads' } }, { name: 'open_app', input: { target: 'notepad' } }, { name: 'close_app', input: { name: 'chrome' } }]);
    for (const t of ['открой проводник и найди файл', 'открой сайт ютуб', 'закрой его', 'Як ви проводник?']) assert.strictEqual(await ha.handle(t), null, t);
    const hb = mk({ runTool: async () => { throw new Error('нет доступа'); } });
    assert.match((await hb.handle('открой блокнот')).reply, /Не получилось: нет доступа/);
  }

  // Zoho Cliq: «напиши в клик Виктории …» — имя по-русски, чат латиницей; окно подтверждения; без «клик» — не Cliq
  {
    const sentQ = []; let asked = null;
    const hq = mk({ cliqChats: async () => [{ id: 'CT_v', name: 'Viktoria Ivanova' }, { id: 'CT_a', name: 'Atmology' }],
      cliqSend: async (id, t) => { sentQ.push([id, t]); }, cliqApprove: async (d) => { asked = d; return true; } });
    let r = await hq.handle('Напиши в клик Виктории, что созвон переносится на три');
    assert.match(r.reply, /^Отправила в Клик — Viktoria Ivanova: «Созвон переносится на три»/);
    assert.deepStrictEqual(sentQ.pop(), ['CT_v', 'Созвон переносится на три']); assert.strictEqual(asked.chat, 'Viktoria Ivanova');
    r = await hq.handle('напиши в клик Атмология: релиз сегодня в пять');
    assert.deepStrictEqual(sentQ.pop(), ['CT_a', 'Релиз сегодня в пять']);
    r = await hq.handle('напиши в клик Виктории');
    assert.match(r.reply, /Что написать в Клик — Viktoria Ivanova/);
    await hq.handle('Буду через десять минут'); assert.deepStrictEqual(sentQ.pop(), ['CT_v', 'Буду через десять минут']);
    assert.strictEqual(await hq.handle('напиши Виктории привет'), null); // без «клик» — не Cliq
    r = await hq.handle('Напиши в клик: «Виктория Максимова, проверяю MCP»');
    assert.match(r.reply, /^Отправила в Клик — Viktoria Ivanova/); sentQ.pop();
    assert.match((await hq.handle('напиши в клик Олегу привет')).reply, /Не нашла в Клике чат «олегу привет»|Не нашла в Клике чат «олегу/);
    assert.match((await mk({ cliqChats: async () => [] }).handle('напиши в клик Олегу привет')).reply, /Не вижу чатов Cliq/);
    // модуль Zoho Cliq не подключён — подсказка, чаты не запрашиваются
    assert.match((await mk({ cliqOff: () => true, cliqChats: async () => { throw new Error('не должен'); } }).handle('напиши в клик Олегу привет')).reply, /Модуль Zoho Cliq не подключён/);
    // алиас по-русски и «напиши в чат …» без слова «клик» (в Телеграме такого чата нет)
    const ha = mk({ cliqChats: async () => [], cliqCached: () => [{ id: 'CT_m', name: 'Victoria Maksymova', title: 'Виктория Максимова, Вика' }],
      tgChats: () => [{ id: 't1', name: 'Мама' }], tgSend: async () => {}, cliqSend: async (id, t) => { sentQ.push([id, t]); }, cliqApprove: async () => true });
    await ha.handle('Напиши в чат Виктория Максимова: проверяю MCP'); assert.deepStrictEqual(sentQ.pop(), ['CT_m', 'Проверяю MCP']);
    await ha.handle('напиши Вике привет'); assert.deepStrictEqual(sentQ.pop(), ['CT_m', 'Привет']);
    assert.ok(I.nameLike('Victoria', 'Виктории') && I.nameLike('Maksymova', 'Максимовой'));
    const hn = mk({ cliqChats: async () => [{ id: 'CT_v', name: 'Viktoria' }], cliqSend: async () => {}, cliqApprove: async () => false });
    assert.match((await hn.handle('напиши в клик Виктории привет')).reply, /не отправляю/);
  }

  // ожидание ответа истекло — фраза снова идёт как новая команда
  o = await talk(h, ['отправь письмо маме']); t += 5000;
  assert.strictEqual(await h.handle('какая погода'), null);

  // почта не настроена
  h = mk({ mailReady: () => false });
  assert.match((await h.handle('отправь письмо маме')).reply, /не настроена/);

  assert.strictEqual(sent.length, 0);

  // --- Telegram: «напиши в чат <имя> <текст>» — сразу, без подтверждения ---
  const chats = [{ id: '1', name: 'Таня', title: 'Татьяна Иванова' }, { id: '2', name: 'мама', title: 'Мама' }, { id: '3', name: '', title: 'Семья' }, { id: '4', name: '', title: 'Работа Офис' }];
  const pt = (t) => { const r = I.parseTg(t, chats); return r && [r.chats.map((c) => c.id).join(','), r.text]; };
  assert.deepStrictEqual(pt('напиши в чат семья едем в восемь'), ['3', 'едем в восемь']);
  assert.deepStrictEqual(pt('Напиши в чат Семья: едем'), ['3', 'едем']);
  assert.deepStrictEqual(pt('напиши в чат работа офис буду в десять'), ['4', 'буду в десять']);
  assert.deepStrictEqual(pt('Напиши Тане привет, как дела?'), ['1', 'привет, как дела?']);
  assert.deepStrictEqual(pt('напиши маме в телеграм: я задержусь'), ['2', 'я задержусь']);
  assert.deepStrictEqual(pt('отправь маме сообщение что я скоро буду'), ['2', 'я скоро буду']);
  // живая речь: паузы, связка «и сообщение», обращение к помощнику перед командой
  assert.deepStrictEqual(pt('Напиши в чат, э-э, Семья, и сообщение: едем в восемь.'), ['3', 'едем в восемь.']);
  assert.deepStrictEqual(pt('Напиши в чат Семья, а, и сообщение: а, едем.'), ['3', 'едем.']);
  assert.deepStrictEqual(pt('напиши в чат семья и текст привет всем'), ['3', 'привет всем']);
  assert.deepStrictEqual(pt('Квинн, напиши в чат Семья привет'), ['3', 'привет']);
  assert.deepStrictEqual(pt('напиши в чат семья и петя придут'), ['3', 'и петя придут']);
  for (const t of ['Таня, привет!', 'Квинн напиши письмо маме', 'напиши письмо маме привет', 'напиши в чат Петя привет', 'я написал маме', 'какая погода'])
    assert.strictEqual(I.parseTg(t, chats), null, t);
  const tgSent = [];
  const th = new I.IntentHandler({ contacts: () => [], tgChats: () => chats, tgSend: async (id, text) => { tgSent.push([id, text]); } });
  let tr = await th.handle('напиши в чат семья едем в восемь');
  assert.ok(tr.tg && tr.done && tr.sent, 'отправлено сразу');
  assert.deepStrictEqual(tgSent, [['3', 'Едем в восемь']]);
  assert.match(tr.reply, /Телеграм — Семья: «Едем в восемь»/);
  tr = await th.handle('напиши маме');
  assert.match(tr.reply, /Что написать в Телеграм — мама/);
  tr = await th.handle('скоро буду');
  assert.ok(tr.sent);
  assert.deepStrictEqual(tgSent[1], ['2', 'Скоро буду']);
  const th2 = new I.IntentHandler({ contacts: () => [], tgChats: () => [], tgSend: async () => {} });
  assert.strictEqual(await th2.handle('напиши в чат семья привет'), null, 'Telegram не подключён — решает Claude');
  console.log('intents: ok');
})().catch((e) => { console.error(e); process.exit(1); });
