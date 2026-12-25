// Собеседование: базовые вопросы с ответами по всем навыкам «Карьеры», карточка в чат, команды голосом.
const assert = require('assert');
const APP = process.argv[2];
const Module = require('module'); const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return { app: { getPath: () => '/tmp' }, shell: { openExternal: async () => {} } }; return orig.call(this, req, ...a); };
const I = require(APP + '/src/interview.js');
const { BANK } = require(APP + '/src/interview-bank.js');
const { SKILLS } = require(APP + '/src/career.js');

(async () => {
  // база: каждый навык словаря «Карьеры», оба уровня, без пустых ответов и повторов
  for (const { name } of SKILLS) {
    const b = BANK[name];
    assert.ok(b && b.length >= 5, 'мало вопросов: ' + name);
    for (const l of [1, 2]) assert.ok(b.some((x) => x[0] === l), `${name}: нет уровня ${l}`);
    assert.strictEqual(new Set(b.map((x) => x[1])).size, b.length, 'повтор: ' + name);
    for (const [l, q, a] of b) assert.ok([1, 2].includes(l) && q.length > 5 && a.length > 10, name + ': ' + q);
  }
  // все навыки профиля, регистр не важен; незнакомые — в missing
  const r = I.buildInterview({ skills: [{ name: 'PHP' }, { name: 'docker' }, { name: 'Vue' }, { name: 'COBOL' }] });
  assert.deepStrictEqual(r.skills.map((s) => s.name), ['PHP', 'Docker', 'Vue']);
  assert.deepStrictEqual(r.missing, ['COBOL']);
  assert.strictEqual(r.byStack, false);
  assert.strictEqual(r.total, BANK.PHP.length + BANK.Docker.length + BANK.Vue.length);
  assert.ok(r.skills[0].items.every((x) => x.q && x.a && r.levels[x.level]));
  // навыков нет — стек и общие темы
  const e = I.buildInterview({ stacks: ['python'], skills: [] });
  assert.ok(e.byStack && e.skills.some((s) => s.name === 'Python') && e.skills.some((s) => s.name === 'SQL') && !e.missing.length);
  assert.ok(I.buildInterview({}).total > 0);

  // голосом
  const P = I.parseInterview;
  for (const t of ['Устрой собеседование', 'вопросы на собеседование', 'покажи собеседование', 'собеседование']) assert.deepStrictEqual(P(t), { action: 'open' }, t);
  for (const t of ['напомни про собеседование завтра в 10', 'у меня собеседование в пятницу', 'напиши Тане про собеседование', 'результат собеседования']) assert.strictEqual(P(t), null, t);
  const { IntentHandler } = require(APP + '/src/intents.js');
  const h = new IntentHandler({ interview: { open: async () => 'Открыл' } });
  assert.ok((await h.handle('устрой собеседование', { only: 'reminder' })).interview);
  assert.strictEqual(await new IntentHandler({ interview: { open: async () => 'x' }, careerOff: () => true }).handle('устрой собеседование', { only: 'reminder' }), null);
  const tools = require(APP + '/src/tools.js');
  assert.ok(/Модуль Карьера не подключён/.test(await tools.get('career_interview').run({}, { moduleOn: () => false })));
  assert.strictEqual(await tools.get('career_interview').run({}, { moduleOn: () => true, interview: { open: async () => 'ок' } }), 'ок');
  console.log('interview: ок');
})().catch((err) => { console.error(err); process.exit(1); });
