// Спорт на YouTube: голосовые команды, дайджест, напоминания (подменный fetch со страницей поиска).
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const APP = process.argv[2];
const sport = require(APP + '/src/sport.js');

const page = (videos) => '<html><script>var ytInitialData = ' + JSON.stringify({ contents: videos.map((v) => ({ videoRenderer: {
  videoId: v.id, title: { runs: [{ text: v.title || 'Видео ' + v.id }] },
  ownerText: { runs: [{ text: v.ch || 'Канал ' + v.id, navigationEndpoint: { browseEndpoint: { browseId: 'UC' + (v.ch || v.id) } } }] },
  viewCountText: { simpleText: `${v.views} просмотров` }, lengthText: { simpleText: v.len ?? '35:10' }, publishedTimeText: { simpleText: '3 часа назад' } } })) }) + ';</script></html>';

(async () => {
  // голосовые команды
  const P = sport.parseSportCmd;
  assert.deepStrictEqual(P('Что нового в спорте?'), { sport: null });
  assert.deepStrictEqual(P('что по футболу'), { sport: 'football' });
  assert.deepStrictEqual(P('спортивный дайджест'), { sport: null });
  assert.deepStrictEqual(P('покажи бокс на ютубе'), { sport: 'boxing' });
  assert.deepStrictEqual(P('что нового в UFC'), { sport: 'mma' });
  assert.deepStrictEqual(P('спорт'), { sport: null });
  assert.strictEqual(P('напиши Тане что футбол завтра в семь вечера на стадионе'), null);
  assert.strictEqual(P('открой блокнот'), null);
  assert.strictEqual(P('я люблю футбол'), null);
  // много видов спорта по группам; составные названия не путаются с простыми
  assert.ok(sport.SPORTS.length >= 50);
  for (const g of ['summer', 'winter', 'all']) assert.ok(sport.SPORTS.some((x) => x.group === g), g);
  assert.strictEqual(new Set(sport.SPORTS.map((x) => x.id)).size, sport.SPORTS.length, 'id без повторов');
  const voice = { 'что нового в американском футболе': 'amfootball', 'покажи пляжный волейбол': 'beachvolley', 'что по волейболу': 'volleyball',
    'настольный теннис обзор': 'tabletennis', 'что нового в теннисе': 'tennis', 'что по кикбоксингу': 'kickboxing', 'что по доте': 'dota',
    'покажи фигурное катание': 'figureskating', 'что нового по горным лыжам': 'alpine', 'что по шорт-треку': 'shorttrack', 'что по снукеру': 'snooker' };
  for (const [t, id] of Object.entries(voice)) assert.deepStrictEqual(P(t), { sport: id }, t);
  for (const x of sport.SPORTS) assert.ok(x.q.ru && x.q.uk && x.q.en, 'запросы на трёх языках: ' + x.id);
  // настройки
  assert.deepStrictEqual(sport.normSport({ sports: ['football', 'нет', 'football'], lang: 'xx', minViews: 7 }), { sports: ['football'], lang: 'ru', notify: true, minViews: 5000, minLength: 30 });

  // поиск: без Shorts и трансляций, одно видео на канал, по просмотрам
  let urls = [];
  let pages = { day: [], week: [] };
  const fetchImpl = async (url) => { urls.push(url); const per = /CAMSBggCEAEYAg/.test(decodeURIComponent(url)) ? 'day' : 'week'; return { ok: true, text: async () => page(pages[per]) }; };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sport-')), 'sport.json');
  let cfg = sport.normSport({ sports: ['football', 'boxing'], minViews: 5000 });
  const got = [];
  const w = new sport.SportWatcher(file, { fetchImpl, getConfig: () => cfg, notify: (x) => got.push(x) });
  w.gap = 0; w.retryMs = 0;
  pages.day = [{ id: 'a', views: '12 тыс.' }, { id: 'b', views: '50 тыс.', ch: 'Bch' }, { id: 's', views: '900 тыс.', len: '0:40' }, { id: 'l', views: '1 млн', len: '' }, { id: 'c', views: '3 тыс.', ch: 'Bch' }, { id: 'k', views: '2 млн', len: '12:30', ch: 'Нарезки' }, { id: 'h', views: '7 тыс.', len: '1:30:00', ch: 'H' }];
  const list = await w.search('football', 'ru', 'day');
  assert.deepStrictEqual(list.map((v) => v.id), ['b', 'a', 'h'], 'только от 30 минут: без Shorts, нарезок и трансляций; канал b — один раз');
  assert.deepStrictEqual((await w.search('football', 'ru', 'day', 60)).map((v) => v.id), ['h'], 'порог 60 минут');
  assert.ok(list[0].thumb.includes('/vi/b/') && list[0].sport === 'football');
  assert.ok(decodeURIComponent(urls[0]).includes('футбол обзор матча'));

  // дайджест: мало за сегодня — добавляем неделю
  w.cache.clear();
  pages.day = [{ id: 'd1', views: '20 тыс.' }];
  pages.week = [{ id: 'w1', views: '2 млн' }, { id: 'w2', views: '1 млн' }, { id: 'd1', views: '20 тыс.' }];
  const dg = await w.digest();
  assert.strictEqual(dg.sections.length, 2);
  assert.deepStrictEqual(dg.sections[0].items.map((v) => v.id), ['d1', 'w1', 'w2']);
  assert.ok(/за неделю/.test(dg.sections[0].note));
  assert.strictEqual((await w.digest('boxing')).sections.length, 1);
  cfg = sport.normSport({ sports: [] });
  await assert.rejects(w.digest(), /не выбраны/);

  // напоминания: первая проверка только запоминает; дальше — одно самое популярное новое, с порогом просмотров
  cfg = sport.normSport({ sports: ['football'], minViews: 5000 });
  pages.day = [{ id: 'x1', views: '100 тыс.' }];
  assert.deepStrictEqual(await w.check(), []);
  pages.day = [{ id: 'x1', views: '200 тыс.' }, { id: 'n1', views: '4 тыс.', ch: 'K1' }, { id: 'n2', views: '30 тыс.', ch: 'K2' }, { id: 'n3', views: '80 тыс.', ch: 'K3' }];
  const f = await w.check();
  assert.deepStrictEqual(f.map((v) => v.id), ['n3']);
  assert.strictEqual(got.length, 1); assert.strictEqual(got[0].sport.id, 'football');
  assert.deepStrictEqual(await w.check(), [], 'уже показанные не повторяем');
  // не больше трёх в день
  for (let i = 0; i < 4; i++) { pages.day = [{ id: 'm' + i, views: '90 тыс.', ch: 'M' + i }]; await w.check(); }
  assert.strictEqual(got.length, 3);
  // выключено — не проверяем
  cfg = sport.normSport({ sports: ['football'], notify: false });
  pages.day = [{ id: 'z', views: '1 млн' }];
  assert.deepStrictEqual(await w.check(), []);

  // обработчик: «что по футболу» — без Claude
  const { IntentHandler } = require(APP + '/src/intents.js');
  let asked;
  const h = new IntentHandler({ sportDigest: async (only) => { asked = only; return 'Свежее по футболу: 8 видео'; } });
  const r = await h.handle('что по футболу?');
  assert.ok(r.sport && /8 видео/.test(r.reply)); assert.strictEqual(asked, 'football');
  assert.ok((await h.handle('что нового в спорте', { only: 'reminder' })).sport, 'и при выключенном обработчике');
  assert.strictEqual(await new IntentHandler({ sportOff: () => true, sportDigest: async () => 'x' }).handle('что по футболу', { only: 'reminder' }), null, 'без модуля YouTube — мимо');

  // бережно к YouTube: не больше двух запросов сразу, повтор после обрыва, кэш, ошибки — одной строкой
  {
    let active = 0, peak = 0, calls = 0, failOnce = new Set(['tennis']);
    const slow = async (url) => {
      calls++; active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      const q = decodeURIComponent(url);
      if (/Теннис обзор|теннис/i.test(q) && failOnce.delete('tennis')) throw new TypeError('fetch failed');
      if (/Дартс/.test(q)) throw new TypeError('fetch failed');
      return { ok: true, text: async () => page([{ id: 'v' + calls, views: '10 тыс.', ch: 'C' + calls }, { id: 'u' + calls, views: '9 тыс.', ch: 'D' + calls }, { id: 't' + calls, views: '8 тыс.', ch: 'E' + calls }]) };
    };
    const many = sport.normSport({ sports: ['football', 'tennis', 'darts', 'hockey', 'biathlon', 'golf'] });
    const w2 = new sport.SportWatcher(path.join(path.dirname(file), 's2.json'), { fetchImpl: slow, getConfig: () => many });
    w2.gap = 0; w2.retryMs = 0;
    const d = await w2.digest();
    assert.ok(peak <= 2, 'не больше двух запросов одновременно: ' + peak);
    assert.ok(d.sections.find((x) => x.id === 'tennis').items.length, 'теннис — со второй попытки');
    assert.deepStrictEqual(d.failed, ['🎯 Дартс']);
    assert.ok(/fetch failed/.test(d.failedWhy));
    assert.ok(!d.sections.some((x) => x.id === 'darts'), 'упавший — не отдельной секцией');
    const before = calls;
    await w2.digest();
    assert.strictEqual(calls - before, 2, 'повторный дайджест — из кэша (кроме упавшего дартса: 2 попытки)');
  }
  console.log('sport: ок');
})().catch((e) => { console.error(e); process.exit(1); });
