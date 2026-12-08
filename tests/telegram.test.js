// Telegram: картинки из сообщений, «все личные чаты», подпись «кто и откуда», инструменты агента.
// Сеть и настоящий Telegram не нужны: клиент GramJS заменён заглушкой.
const Module = require('module'); const orig = Module._load;
const opened = [];
Module._load = function (req, ...a) { if (req === 'electron') return { app: { getPath: () => '/tmp' }, shell: { openExternal: async (u) => opened.push(u) } }; return orig.call(this, req, ...a); };
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const APP = process.argv[2];
const { TelegramService, messageText, spokenText, spokenBatch } = require(APP + '/src/telegram.js');
const tools = require(APP + '/src/tools.js');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'va-tg-'));
  const media = path.join(dir, 'telegram-media');
  const tg = new TelegramService({ getConfig: () => ({}), saveSession: () => {}, mediaDir: () => media });
  // Модуль YouTube не подключён — его инструменты отвечают подсказкой и ничего не делают
  {
    let called = false;
    const r = await tools.get('yt_list_channels').run({}, { moduleOn: () => false, youtube: { list: () => { called = true; return []; } }, ytWatchEnabled: () => true });
    assert.ok(/Модуль YouTube не подключён/.test(r) && !called);
  }
  // Модуль Open-Meteo не подключён — погода не запрашивается
  {
    let called = false;
    const r = await tools.get('get_weather').run({}, { moduleOn: (id) => id !== 'weather', getWeather: async () => { called = true; return { ok: true, text: '+5' }; } });
    assert.ok(/Модуль Open-Meteo не подключён/.test(r) && !called);
  }
  // Модуль IMDb не подключён — подборка не ищется
  {
    let called = false;
    const r = await tools.get('what_to_watch').run({}, { moduleOn: (id) => id !== 'imdb', watch: { suggest: async () => { called = true; return {}; } } });
    assert.ok(/Модуль IMDb не подключён/.test(r) && !called);
  }
  // Модуль Twitch не подключён — его инструменты отвечают подсказкой
  assert.ok(/Модуль Twitch не подключён/.test(await tools.get('tw_list_channels').run({}, { moduleOn: (id) => id !== 'twitch' })));
  // Модуль Telegram отключён (Настройки → Модули): программа считает его ненастроенным и подсказывает, где подключить.
  {
    let on = false;
    const m = new TelegramService({ getConfig: () => ({ apiId: '1', apiHash: 'h', session: 's' }), saveSession: () => {}, isEnabled: () => on });
    assert.strictEqual(m.configured(), false);
    await assert.rejects(m.ensure(), /Модуль Telegram не подключён/);
    on = true;
    assert.strictEqual(m.configured(), true);
  }
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  let handler = null;
  tg.client = { downloadMedia: async () => jpeg, addEventHandler: (fn) => { handler = fn; } };
  tg.me = { id: 1 };

  // 1) картинки: фото и картинка-файл скачиваются, видео и голосовые — нет
  const photo = { id: 7, photo: {}, message: 'кот' };
  const img = await tg.downloadImage(photo, '42');
  assert.ok(img.dataUrl.startsWith('data:image/jpeg;base64,'), 'dataUrl для чата');
  assert.ok(fs.existsSync(img.file) && img.file.startsWith(media), 'картинка сохранена в папку Telegram');
  assert.ok(tg.isMediaFile(img.file), 'свой файл открывается');
  assert.ok(!tg.isMediaFile(path.join(dir, '..', 'etc.txt')) && !tg.isMediaFile('C:/Windows/notepad.exe'), 'чужие пути не открываются');
  assert.strictEqual(await tg.downloadImage({ id: 8, video: {}, document: { mimeType: 'video/mp4' } }), null);
  assert.strictEqual(await tg.downloadImage({ id: 9, voice: {}, document: { mimeType: 'audio/ogg' } }), null);
  const png = await tg.downloadImage({ id: 10, document: { mimeType: 'image/png', size: 100 } }, '42');
  assert.ok(png.dataUrl.startsWith('data:image/png;'));
  assert.strictEqual(await tg.downloadImage({ id: 11, document: { mimeType: 'image/png', size: 50 * 1024 * 1024 } }), null, 'огромные файлы не качаем');
  assert.strictEqual(messageText(photo), '[фото] кот');
  // старые картинки чистятся
  assert.strictEqual(tg.cleanMedia(Date.now() + 8 * 864e5), 2);

  // 2) слежение: отслеживаемый чат, «все личные», боты и чужие группы
  const batches = [];
  let allPrivate = false;
  tg.startWatch(() => [{ id: '-100', title: 'Работа', name: 'Работа' }], (b) => batches.push(b), { allPrivate: () => allPrivate });
  assert.ok(handler, 'обработчик новых сообщений подключён');
  const msg = (chatId, text, sender, extra = {}) => ({ id: Math.floor(Math.random() * 1e6), chatId: { toString: () => chatId }, message: text, date: 1700000000, sender, ...extra });
  await handler({ isPrivate: false, message: msg('-100', 'Созвон в 15:00', { firstName: 'Пётр' }, { photo: {} }) });
  await handler({ isPrivate: true, message: msg('555', 'Привет', { firstName: 'Таня' }) }); // не в списке, allPrivate выключен
  allPrivate = true;
  await handler({ isPrivate: true, message: msg('555', 'Привет', { firstName: 'Таня' }) });
  await handler({ isPrivate: true, message: msg('777', 'Реклама', { firstName: 'Бот', bot: true }) });
  await handler({ isPrivate: false, message: msg('-200', 'Чужая группа', { firstName: 'Кто-то' }) });
  for (const id of [...tg.batches.keys()]) tg._flush(id);
  assert.strictEqual(batches.length, 2, 'сообщения: группа из списка + личное от человека');
  const g = batches.find((b) => b.chatId === '-100');
  assert.strictEqual(g.title, 'Работа'); assert.strictEqual(g.isPrivate, false);
  assert.strictEqual(g.messages[0].who, 'Пётр', 'в группе видно, кто написал');
  assert.ok(g.messages[0].image && g.messages[0].image.dataUrl, 'картинка дошла до пачки');
  const p = batches.find((b) => b.chatId === '555');
  assert.strictEqual(p.name, 'Таня'); assert.strictEqual(p.isPrivate, true);
  tg.stopWatch();

  // 3) инструменты агента
  const names = tools.schemas().map((s) => s.name);
  for (const n of ['tg_list_chats', 'tg_read_messages', 'tg_send_message', 'tg_watch_chat', 'tg_unwatch_chat', 'tg_watched_list', 'tg_open_chat']) assert.ok(names.includes(n), n);
  assert.strictEqual(tools.get('tg_send_message').confirm, false, 'отправка — сразу (подтверждение только после чужого текста)');
  assert.ok(tools.get('tg_read_messages').taints, 'тексты сообщений — чужие данные');
  let sent = null;
  let watched = [];
  const ctx = {
    tg: {
      send: async (chat, text, o) => { sent = { chat, text, o }; return { chat: { title: 'Таня' } }; },
      resolve: async (chat) => ({ id: '555', title: 'Таня Иванова', type: 'user' }),
      readMessages: async () => ({ chat: { id: '555', title: 'Таня', type: 'user' }, items: [{ id: 3, date: 0, who: 'Таня', text: '[фото] смотри' }] }),
      listChats: async () => [{ id: '555', title: 'Таня', type: 'user', unread: 2, lastText: 'смотри' }],
      chatLink: async () => ({ url: 'tg://user?id=555', d: { title: 'Таня' } })
    },
    getTgWatched: () => watched,
    addTgWatched: (c) => { const ex = watched.find((x) => x.id === c.id); if (ex) return { ...ex, existed: true }; watched.push(c); return { ...c, existed: false }; },
    removeTgWatched: (k) => { const i = watched.findIndex((x) => x.id === k || x.name === k); return i < 0 ? null : watched.splice(i, 1)[0]; },
    tgWatchEnabled: () => true
  };
  assert.match(await tools.get('tg_send_message').run({ chat: '555', text: 'Привет', reply_to: 3 }, ctx), /отправлено.*Таня/);
  assert.deepStrictEqual([sent.chat, sent.text, sent.o.replyTo], ['555', 'Привет', 3]);
  assert.match(tools.get('tg_send_message').confirmText({ chat: '555', text: 'Привет' }), /Привет/);
  assert.match(await tools.get('tg_watch_chat').run({ chat: 'Таня', name: 'Таня' }, ctx), /Теперь слежу.*Таня Иванова.*имя для голоса: Таня/);
  assert.match(await tools.get('tg_watched_list').run({}, ctx), /id 555 \| Таня/);
  assert.match(await tools.get('tg_read_messages').run({ chat: '555' }, ctx), /\[msg 3\].*Таня: \[фото\] смотри[\s\S]*КОНЕЦ/);
  assert.match(await tools.get('tg_list_chats').run({ unread: true }, ctx), /id 555 \| Таня \| личный чат \| непрочитанных: 2 \| отслеживается/);
  assert.match(await tools.get('tg_unwatch_chat').run({ chat: 'Таня' }, ctx), /Больше не слежу/);
  assert.match(await tools.get('tg_open_chat').run({ chat: 'Таня' }, ctx), /Открыл чат/);
  assert.deepStrictEqual(opened, ['tg://user?id=555']);

  // озвучка: из какого чата, само сообщение, картинка — «новая картинка»
  assert.strictEqual(spokenText({ text: '[фото]' }), 'новая картинка');
  assert.strictEqual(spokenText({ text: '[фото] смотри, кот' }), 'новая картинка, подпись: смотри, кот');
  assert.strictEqual(spokenText({ text: '[файл: a.png]', image: { dataUrl: 'x' } }), 'новая картинка');
  assert.strictEqual(spokenText({ text: '[стикер]', image: { dataUrl: 'x' } }), 'стикер');
  assert.strictEqual(spokenText({ text: '[видео] гол' }), 'видео: гол');
  assert.strictEqual(spokenBatch({ name: 'Таня', isPrivate: true, messages: [{ who: 'Таня', text: 'Привет' }, { who: 'Таня', text: '[фото]' }] }),
    'Телеграм, Таня: Привет. новая картинка.');
  assert.strictEqual(spokenBatch({ title: 'Семья', isPrivate: false, messages: [{ who: 'Пётр', text: 'Едем?' }] }), 'Телеграм, чат «Семья». Пётр: Едем?');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('telegram: ок');
})().catch((e) => { console.error(e); process.exit(1); });
