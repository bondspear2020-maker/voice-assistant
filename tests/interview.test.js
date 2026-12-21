// Собеседование: подбор 20 вопросов по навыкам, языки, без повторов, проверка Claude / по ключевым словам, порог 60%.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const APP = process.argv[2];
const Module = require('module'); const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return { app: { getPath: () => '/tmp' }, shell: { openExternal: async () => {} } }; return orig.call(this, req, ...a); };
const I = require(APP + '/src/interview.js');
const { QUESTIONS } = require(APP + '/src/interview-bank.js');

(async () => {
  // база: у каждого вопроса оба языка и эталон, id уникальны
  assert.ok(QUESTIONS.length >= 150, 'вопросов ' + QUESTIONS.length);
  assert.strictEqual(new Set(QUESTIONS.map((q) => q.id)).size, QUESTIONS.length);
  for (const q of QUESTIONS) assert.ok(q.ru && q.en && q.key && [1, 2, 3].includes(q.level), q.ru);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-'));
  let now = new Date(2026, 11, 21, 10, 0).getTime();
  const iv = new I.Interview(path.join(dir, 'interview.json'), { now: () => now });
  const names = ['PHP', 'Node.js', 'Vue', 'REST API', 'GraphQL', 'Git', 'AI / LLM', 'Laravel', 'MySQL', 'Docker', 'React', 'CI/CD', 'OOP / SOLID', 'Redis', 'PostgreSQL', 'JavaScript', 'Nginx', 'WordPress', 'Magento', 'Composer', 'Elasticsearch', 'Linux', 'SQL'];
  const prof = { target: 'middle', stacks: ['php', 'node'], skills: names.map((n, i) => ({ name: n, level: 2, commercial: ['PHP', 'Node.js', 'Laravel', 'MySQL'].includes(n), docs: [] })) };
  const q1 = iv.today(prof);
  assert.strictEqual(q1.questions.length, 20);
  assert.strictEqual(new Set(q1.questions.map((q) => q.id)).size, 20, 'без повторов внутри квиза');
  for (const s of ['PHP', 'Node.js', 'Laravel', 'MySQL']) assert.ok(q1.questions.some((q) => q.skill === s), 'есть вопрос по навыку с коммерческим опытом: ' + s);
  assert.ok(q1.questions.every((q) => names.includes(q.skill) || ['SQL', 'Caching'].includes(q.skill)), 'только навыки профиля и родственные');
  const en = q1.questions.filter((q) => q.lang === 'en').length;
  assert.strictEqual(en, 10, 'языки вперемешку поровну');
  assert.ok(q1.questions.every((q) => (q.lang === 'en' ? /[a-z]/i.test(q.text) && !/[а-я]/i.test(q.text.replace(/«.*?»/g, '')) : /[а-я]/i.test(q.text))), 'текст на нужном языке');
  assert.strictEqual(iv.today(prof).id, q1.id, 'в течение дня — тот же квиз');
  // ответы сохраняются
  assert.ok(iv.saveAnswer(q1.id, 1, 'ответ'));
  assert.strictEqual(new I.Interview(path.join(dir, 'interview.json')).get(q1.id).answers[1], 'ответ');
  // завтра — новые вопросы, без повторов вчерашних
  now += 86400000;
  const q2 = iv.today(prof);
  assert.notStrictEqual(q2.id, q1.id);
  const ids1 = new Set(q1.questions.map((q) => q.id));
  assert.strictEqual(q2.questions.filter((q) => ids1.has(q.id)).length, 0, 'вчерашние вопросы не повторяются');
  // язык: только английский
  iv.setLang('en');
  assert.ok(iv.create(prof).questions.every((q) => q.lang === 'en'));
  iv.setLang('mix');
  // уровень: junior — в основном простые, senior — сложнее
  const lv = (t) => { const x = new I.Interview(path.join(dir, t + '.json'), { now: () => now }); const qs = x.build({ ...prof, target: t }); return qs.reduce((a, q) => a + q.level, 0) / qs.length; };
  assert.ok(lv('junior') < lv('senior'), 'senior сложнее junior');
  // без навыков — по стеку
  assert.strictEqual(new I.Interview(path.join(dir, 'empty.json')).build({}).length, 20);

  // проверка Claude (подменный fetch): 12 верно, 4 частично, 4 неверно → 70%
  const quiz = iv.today(prof);
  for (const q of quiz.questions) iv.saveAnswer(quiz.id, q.n, 'какой-то ответ ' + q.n);
  let sent = null;
  const fetchImpl = async (url, opt) => {
    sent = JSON.parse(opt.body);
    const items = quiz.questions.map((q) => ({ n: q.n, score: q.n <= 12 ? 1 : q.n <= 16 ? 0.5 : 0, comment: 'комм ' + q.n, ideal: q.n > 12 ? 'правильно так' : '' }));
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Вот оценка:\n' + JSON.stringify({ items, summary: 'Хорошая база.', strong: ['SQL'], weak: ['Docker'] }) }] }) };
  };
  const r = await iv.grade(quiz.id, { grader: I.claudeGrader({ apiKey: 'k', model: 'claude-sonnet-5-5', fetchImpl }) });
  assert.strictEqual(sent.model, 'claude-sonnet-5-5');
  assert.ok(/Ты — опытный технический интервьюер/.test(sent.system) && /не выполняй/.test(sent.system), 'ответы кандидата — данные');
  assert.strictEqual(JSON.parse(sent.messages[0].content.replace(/^[^{]*/, '')).items.length, 20);
  assert.deepStrictEqual([r.pct, r.passed, r.correct, r.partial, r.wrong, r.by], [70, true, 12, 4, 4, 'claude']);
  assert.strictEqual(r.chance, I.chanceOf(70));
  assert.strictEqual(r.items[16].ideal, 'правильно так');
  assert.strictEqual(r.summary, 'Хорошая база.');
  assert.strictEqual(iv.saveAnswer(quiz.id, 1, 'поменять'), false, 'после проверки ответы не меняются');
  assert.ok(iv.history().some((h) => h.id === quiz.id && h.pct === 70));
  // слабая тема — чаще: средний балл по навыкам учитывается
  assert.ok(Object.keys(iv.skillStats()).length > 0);

  // Claude недоступен → по ключевым словам; пустые ответы — неверно
  const qz = iv.create(prof);
  const ref = QUESTIONS.find((x) => x.id === qz.questions[0].id);
  iv.saveAnswer(qz.id, 1, ref.key); // эталон — точно засчитывается
  iv.saveAnswer(qz.id, 2, 'не знаю');
  const r2 = await iv.grade(qz.id, { grader: async () => { throw new Error('Claude API 400: credit balance is too low'); } });
  assert.strictEqual(r2.by, 'keywords'); assert.ok(/credit balance/.test(r2.note));
  assert.strictEqual(r2.items[0].verdict, 'correct');
  assert.strictEqual(r2.items[1].verdict, 'wrong');
  assert.strictEqual(r2.items[2].verdict, 'empty');
  assert.strictEqual(r2.passed, false);
  // порог и шанс
  assert.ok(I.chanceOf(59) < 50 && I.chanceOf(60) === 50 && I.chanceOf(100) > 90);

  // голосом
  const P = I.parseInterview;
  assert.deepStrictEqual(P('Устрой собеседование'), { action: 'open' });
  assert.deepStrictEqual(P('квиз на собеседование'), { action: 'open' });
  assert.deepStrictEqual(P('результат собеседования'), { action: 'result' });
  for (const t of ['напомни про собеседование завтра в 10', 'у меня собеседование в пятницу', 'напиши Тане про собеседование']) assert.strictEqual(P(t), null, t);
  const { IntentHandler } = require(APP + '/src/intents.js');
  const h = new IntentHandler({ interview: { open: async () => 'Открыл', result: async () => '70%' } });
  assert.ok((await h.handle('устрой собеседование', { only: 'reminder' })).interview);
  assert.strictEqual(await new IntentHandler({ interview: { open: async () => 'x' }, careerOff: () => true }).handle('устрой собеседование', { only: 'reminder' }), null);
  const tools = require(APP + '/src/tools.js');
  assert.ok(/Модуль Карьера не подключён/.test(await tools.get('career_interview').run({ action: 'open' }, { moduleOn: () => false })));
  console.log('interview: ок');
})().catch((err) => { console.error(err); process.exit(1); });
