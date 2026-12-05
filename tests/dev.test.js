// Доработки голосом: ключевое слово, письмо-задача, статусы из репозитория.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const APP = process.argv[2];
const { DevRequests } = require(APP + '/src/devrequests.js');
const src = fs.readFileSync(APP + '/src/app-mode.js', 'utf8');
const parseDev = new Function(src.slice(src.indexOf('const DEV_FILLER'), src.indexOf('async function sendDevRequest')) + '\nreturn parseDev;')();
const m = (t) => parseDev(t);
// как записали голосом или набрали
assert.strictEqual(m('Доработка, добавь кнопку погоды'), 'добавь кнопку погоды');
assert.strictEqual(m('доработка сделай тёмную тему'), 'сделай тёмную тему');
assert.strictEqual(m('ДОРАБОТКА: курс доллара'), 'курс доллара');
assert.strictEqual(m('доработка проблема в том что когда закрывается окно чата я не могу его развернуть'), 'проблема в том что когда закрывается окно чата я не могу его развернуть');
assert.strictEqual(m('так доработка когда закрываю окно не могу развернуть'), 'когда закрываю окно не могу развернуть');
assert.strictEqual(m('слушай доработку сделай двойной клик по иконке'), 'сделай двойной клик по иконке');
assert.strictEqual(m('до работка добавь курс валют'), 'добавь курс валют');
assert.strictEqual(m('доработай окно настроек шире'), 'окно настроек шире');
// не задачи
for (const t of ['какие доработки готовы', 'доработки отправлены?', 'расскажи про доработка', 'доработка', 'открой проводник', 'ну доработки какие готовы', 'отправь письмо маме доработка завтра'])
  assert.strictEqual(m(t), null, t);
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-')), 'd.json');
const dr = new DevRequests(file);
const c = dr.compose('Добавь кнопку погоды в шапку чата', '1.53.0', new Date('2026-12-05T14:40:05'));
assert.strictEqual(c.id, 'VA-20261205-144005');
assert.match(c.subject, /^\[VoiceAssistant\] Доработка VA-20261205-144005: Добавь кнопку/);
assert.match(c.text, /VA-REQUEST: VA-20261205-144005/); assert.match(c.text, /Версия программы: 1\.53\.0/);
assert.throws(() => dr.compose('x', '1'), /подробнее/);
dr.add(c.id, 'Добавь кнопку погоды в шапку чата', '1.53.0');
assert.deepStrictEqual(dr.applyStatuses({ [c.id]: { status: 'working' } }).map((x) => x.status), ['working']);
assert.deepStrictEqual(dr.applyStatuses({ [c.id]: { status: 'working' } }), [], 'без изменений — тишина');
assert.strictEqual(dr.applyStatuses({ [c.id]: { status: 'question', note: 'Какой цвет кнопки?' } })[0].note, 'Какой цвет кнопки?');
dr.applyStatuses({ [c.id]: { status: 'done', version: '1.54.0' } });
assert.strictEqual(new DevRequests(file).get(c.id).doneIn, '1.54.0', 'сохраняется');
assert.deepStrictEqual(dr.applyStatuses({ [c.id]: { status: 'weird' } }), []);
console.log('доработки: ок');
// после обновления: какие доработки готовы (по полю requests журнала)
{
  const fn = src.slice(src.indexOf('function devDoneIn('), src.indexOf('// Ключевое слово — «доработка»'));
  const runtime = require(APP + '/src/runtime.js');
  const d2 = new DevRequests(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dev2-')), 'd.json'));
  d2.add('VA-1', 'Добавь кнопку погоды в шапку чата', '1.53.0'); d2.add('VA-2', 'Тёмная тема', '1.53.0');
  const devReq = () => d2, devChanged = () => {};
  const LOG = [{ version: '1.55.0', requests: ['VA-2'] }, { version: '1.54.0', requests: ['VA-1'] }, { version: '1.53.0' }];
  const devDoneIn = eval('(' + fn.replace("require('./changelog')", 'LOG') + ')');
  assert.deepStrictEqual(devDoneIn('1.53.0', '1.54.0'), ['Добавь кнопку погоды в шапку чата']);
  assert.strictEqual(d2.get('VA-1').doneIn, '1.54.0'); assert.strictEqual(d2.get('VA-2').status, 'sent');
  assert.deepStrictEqual(devDoneIn('1.53.0', '1.55.0'), ['Тёмная тема'], 'уже отмеченные не повторяются');
  console.log('готовые доработки после обновления: ок');
}
// мгновенный запуск разработчика (routine API)
(async () => {
  const { fireRoutine } = require(APP + '/src/devrequests.js');
  const URL_OK = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ABCdef/fire', TOK = 'sk-ant-oat01-' + 'x'.repeat(40);
  let req;
  const ok = async (u, o) => { req = { u, o }; return { ok: true, status: 200, json: async () => ({ type: 'routine_fire', claude_code_session_url: 'https://claude.ai/code/session_1' }) }; };
  const r = await fireRoutine(URL_OK, TOK, 'VA-REQUEST: VA-1\nЗадача: тест', ok);
  assert.strictEqual(r.sessionUrl, 'https://claude.ai/code/session_1');
  assert.strictEqual(req.u, URL_OK); assert.strictEqual(req.o.headers.authorization, 'Bearer ' + TOK); assert.ok(req.o.headers['anthropic-version']);
  assert.strictEqual(JSON.parse(req.o.body).text, 'VA-REQUEST: VA-1\nЗадача: тест');
  await assert.rejects(fireRoutine('https://evil.com/fire', TOK, 'x', ok), /адрес/);
  await assert.rejects(fireRoutine(URL_OK, 'abc', 'x', ok), /токен/);
  const st = (code) => async () => ({ ok: false, status: code, json: async () => ({ error: { message: 'm' } }) });
  await assert.rejects(fireRoutine(URL_OK, TOK, 'x', st(401)), /токен не подходит/);
  await assert.rejects(fireRoutine(URL_OK, TOK, 'x', st(429)), /слишком много/);
  await assert.rejects(fireRoutine(URL_OK, TOK, 'x', async () => { throw Object.assign(new Error('x'), { cause: { code: 'ENOTFOUND' } }); }), /нет связи/);
  console.log('мгновенный запуск разработчика: ок');
})().catch((e) => { console.error(e); process.exit(1); });
