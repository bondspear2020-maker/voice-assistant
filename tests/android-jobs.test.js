// Список откликов для Android-приложения «Отклики»: ключи вакансий из адресов, отпечатки и шифрование.
const assert = require('assert');
const J = require('../tools/android-jobs.js');

// адреса, которые владелец назвал, в разных видах
const cases = [
  ['https://www.work.ua/jobs/8824840/', 'workua:8824840'],
  ['work.ua/jobs/8824840', 'workua:8824840'],
  ['https://www.work.ua/ru/jobs/8824840/?utm_source=x', 'workua:8824840'],
  ['https://djinni.co/jobs/389539-php-developer/', 'djinni:389539'],
  ['djinni.co/jobs/389539-php-developer/?from=list', 'djinni:389539'],
  ['https://robota.ua/company1592297/vacancy11426233', 'robota:11426233'],
  ['https://robota.ua/ru/company1592297/vacancy11426233?x=1', 'robota:11426233'],
  ['https://ua.jooble.org/jdp/2411706971737534290', 'jooble:2411706971737534290'],
  ['https://ua.jooble.org/jdp/-123456789/Something', 'jooble:-123456789'],
  ['https://jobs.dou.ua/companies/holy-water/vacancies/379390/', 'dou:379390'],
  ['HTTPS://JOBS.DOU.UA/companies/Holy-Water/vacancies/379390/?from=rss', 'dou:379390'],
  ['https://m.work.ua/jobs/8824840/', 'workua:8824840']
];
for (const [u, k] of cases) assert.strictEqual(J.keyOf(u), k, u);
for (const u of ['https://www.work.ua/jobs/', 'https://djinni.co/my/inbox/', 'https://jobs.dou.ua/vacancies/?search=php', 'https://google.com/search?q=work.ua/jobs/1', '', null])
  assert.strictEqual(J.keyOf(u), null, 'не вакансия: ' + u);

const KEY = 'test-key-1234567890';
const rows = [
  ['CCCreations', 'AI Agent Engineer', 'Ожидание', 0, '2026-12-22', 'https://www.work.ua/jobs/8824840/'],
  { company: 'Uptowin', title: 'Junior Backend', status: 'Общение', readiness: 29, date: '2026-12-22', link: 'https://jobs.dou.ua/companies/uptowin/vacancies/380885/' },
  ['SolidBrain', 'Magento 2 Developer', 'Ожидание', 87, '2026-12-24', 'https://solidbrain.net/careers/magento-2-developer'],
  ['Unicore', 'AI Automation Engineer', 'Ожидание', null, '2026-12-29', 'https://djinni.co/jobs/851477-ai-automation-engineer/']
];
const now = new Date('2026-12-30T08:00:00Z');
const res = J.build(rows, KEY, null, now);
assert.strictEqual(res.json.count, 3, 'сайт компании в список не входит');
assert.deepStrictEqual(res.skipped, ['https://solidbrain.net/careers/magento-2-developer']);
assert.strictEqual(res.json.check, J.checkOf(KEY));
const text = JSON.stringify(res.json);
for (const s of ['8824840', 'CCCreations', 'Uptowin', 'work.ua/jobs', 'Ожидание']) assert.ok(!text.includes(s), 'в открытом списке нет: ' + s);

// отпечаток и расшифровка по тому же адресу
const h = J.hashKey(KEY, J.keyOf('work.ua/jobs/8824840/'));
assert.ok(res.json.items[h], 'находится по другому виду адреса');
assert.deepStrictEqual(J.decrypt(KEY, 'workua:8824840', res.json.items[h]), { c: 'CCCreations', t: 'AI Agent Engineer', s: 'Ожидание', d: '2026-12-22', r: 0 });
const u = J.decrypt(KEY, 'djinni:851477', res.json.items[J.hashKey(KEY, 'djinni:851477')]);
assert.strictEqual(u.r, undefined, 'пустая готовность не пишется');
assert.throws(() => J.decrypt('другой-ключ-123456', 'workua:8824840', res.json.items[h]), 'чужой ключ не расшифрует');
assert.notStrictEqual(J.hashKey('другой-ключ-123456', 'workua:8824840'), h);

// повторная сборка без изменений: тот же файл и та же дата
const again = J.build(rows, KEY, res.json, new Date('2027-01-05T00:00:00Z'));
assert.strictEqual(again.changed, false);
assert.strictEqual(JSON.stringify(again.json), JSON.stringify(res.json));
const more = J.build(rows.concat([['X', 'Y', 'Ожидание', 1, '2026-12-30', 'https://www.work.ua/jobs/1/']]), KEY, res.json, new Date('2027-01-05T00:00:00Z'));
assert.strictEqual(more.changed, true);
assert.strictEqual(more.json.updated, '2027-01-05T00:00:00.000Z');
assert.throws(() => J.build(rows, 'short'), /ключ/);

console.log('android-jobs: ok');
