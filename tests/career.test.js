// Карьера: разбор вакансий четырёх сайтов, анализ «рынок против меня», голосовые команды.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const APP = process.argv[2];
const c = require(APP + '/src/career.js');
const esc = (h) => h.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

(async () => {
  // извлечение
  assert.strictEqual(c.englishOf('Full Remote EU 2 years of experience English - B1'), 'B1');
  assert.strictEqual(c.englishOf('Upper-Intermediate English'), 'B2');
  assert.strictEqual(c.englishOf('англійська на рівні B2+'), 'B2');
  assert.strictEqual(c.yearsOf('3+ years of commercial experience'), 3);
  assert.strictEqual(c.yearsOf('Досвід від 1 року'), 1);
  assert.strictEqual(c.levelOf('Senior PHP Developer'), 'senior');
  assert.strictEqual(c.levelOf('Strong Middle Node.js'), 'middle');
  assert.strictEqual(c.levelOf('Backend developer', 0.5), 'trainee');
  assert.deepStrictEqual(c.skillsOf('Node.js and TypeScript'), ['Node.js', 'TypeScript'], 'Node.js — не JavaScript');
  assert.ok(c.skillsOf('Laravel, MySQL, Docker').includes('Docker'));

  // источники — подменный fetch
  const RSS = `<?xml version="1.0"?><rss><channel>
    <item><title>Middle PHP Developer в Acme, Київ</title><link>https://jobs.dou.ua/companies/acme/vacancies/1/?utm_source=jobsrss</link><description>${esc('<p>3+ years with PHP, Laravel, MySQL, Docker. English B2.</p>')}</description><pubDate>x</pubDate><guid>g</guid></item>
    <item><title>Senior PHP Engineer в Beta</title><link>https://jobs.dou.ua/companies/beta/vacancies/2/</link><description>${esc('<p>5 years PHP, Symfony, PostgreSQL, Kubernetes, Redis. Upper-Intermediate English</p>')}</description><pubDate>x</pubDate><guid>g</guid></item>
  </channel></rss>`;
  const DJ = `<div><a href="/jobs/111-junior-php-developer/" class="t">Junior PHP Developer</a> Full Remote · Ukraine · 1 year of experience · English - B1 <p>PHP, Laravel, Git, REST API</p></div>
              <div><a href="/jobs/222-php-dev/">PHP Developer</a> Office · 2 years of experience · English - B2 <p>PHP, Docker, MySQL</p></div>`;
  const WL = '<a href="/jobs/8817511/">PHP</a><a href="/jobs/8817511/">dup</a><a href="/jobs/8817512/">x</a>';
  const WJ = (t) => `<h1>${t}</h1><div id="job-description"><p>Досвід від 2 років. PHP, Laravel, MySQL. Англійська B1.</p></div>`;
  const RB = { count: 20, total: 1, documents: [{ id: 5, notebookId: 9, name: 'Middle PHP developer', shortDescription: 'PHP Laravel' }] };
  const fetchImpl = async (url) => {
    const ok = (body, json) => ({ ok: true, status: 200, text: async () => body, json: async () => (typeof body === 'string' ? JSON.parse(body) : body) });
    if (url.includes('jobs.dou.ua')) return ok(url.includes('exp=1-3') ? RSS : '<rss></rss>');
    if (url.includes('djinni.co')) return ok(url.includes('exp_level=1y') ? DJ : '');
    if (url.includes('work.ua/jobs-')) return ok(WL);
    if (url.includes('work.ua/jobs/8817511')) return ok(WJ('Middle PHP розробник'));
    if (url.includes('work.ua/jobs/8817512')) return ok(WJ('PHP розробник'));
    if (url.includes('api.robota.ua/vacancy/search')) return ok(RB);
    if (url.includes('api.robota.ua/vacancy?id=5')) return ok({ description: '<p>2+ years PHP, Laravel, Redis, Docker. English B1</p>' });
    throw new Error('unexpected ' + url);
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-'));
  const m = new c.CareerMarket(path.join(dir, 'm.json'), { fetchImpl, gap: 0 });
  const prog = [];
  const data = await m.refresh({ stacks: ['php'] }, (t) => prog.push(t));
  const by = (src) => data.vacancies.filter((v) => v.source === src);
  assert.strictEqual(by('dou').length, 2);
  assert.strictEqual(by('dou')[0].url, 'https://jobs.dou.ua/companies/acme/vacancies/1/', 'без utm');
  assert.deepStrictEqual([by('dou')[0].level, by('dou')[0].english, by('dou')[1].level, by('dou')[1].english], ['middle', 'B2', 'senior', 'B2']);
  assert.strictEqual(by('djinni').length, 2);
  assert.deepStrictEqual(by('djinni').map((v) => v.level), ['junior', 'middle']);
  assert.strictEqual(by('work').length, 2, 'без повторов ссылок');
  assert.strictEqual(by('robota').length, 1); assert.ok(by('robota')[0].skills.includes('Docker'), 'полное описание robota');
  assert.ok(prog.some((t) => /DOU: PHP/.test(t)));
  assert.strictEqual(new c.CareerMarket(path.join(dir, 'm.json'), { fetchImpl }).data.vacancies.length, data.vacancies.length, 'сохранено на диск');
  // источник упал — остальные работают, ошибка записана
  const m2 = new c.CareerMarket(path.join(dir, 'm2.json'), { fetchImpl: async (u) => { if (u.includes('djinni')) throw new Error('fetch failed'); return fetchImpl(u); }, gap: 0 });
  const d2 = await m2.refresh({ stacks: ['php'] });
  assert.ok(d2.errors.djinni && /fetch failed/.test(d2.errors.djinni)); assert.ok(d2.vacancies.length >= 5);

  // анализ
  const me = { stacks: ['php'], target: 'middle', years: 3, skills: [{ name: 'PHP', level: 3, docs: [{ file: 'a.pdf', name: 'a.pdf', title: 'Udemy PHP' }] }, { name: 'Laravel', level: 2 }, { name: 'MySQL', level: 2 }], languages: [{ name: 'Английский', level: 'B1', docs: [] }] };
  const a = c.analyze(me, data);
  const mid = a.levels.find((l) => l.id === 'middle');
  assert.ok(mid.count >= 3 && mid.top[0].name === 'PHP');
  assert.ok(mid.missing.some((x) => x.name === 'Docker'), 'Docker — не хватает');
  assert.ok(mid.unconfirmed.some((x) => x.name === 'Laravel'), 'Laravel есть, но без документа');
  assert.ok(mid.match > 0 && mid.match <= 100);
  assert.ok(a.improve.length && a.improve[0].kind === 'learn');
  assert.strictEqual(a.me.english, 'B1'); assert.strictEqual(a.me.confirmed, 1);
  // коммерческий опыт по навыку
  const meC = { ...me, skills: [{ name: 'PHP', level: 3, commercial: true }, { name: 'Laravel', level: 2 }] };
  assert.strictEqual(c.normProfile(meC).skills[0].commercial, true);
  assert.strictEqual(c.normProfile(meC).skills[1].commercial, false);
  const aC = c.analyze(meC, data); const midC = aC.levels.find((l) => l.id === 'middle');
  assert.strictEqual(midC.top.find((x) => x.name === 'PHP').com, true);
  assert.ok(midC.noCommercial.some((x) => x.name === 'Laravel') && !midC.noCommercial.some((x) => x.name === 'PHP'));
  assert.ok(aC.improve.some((x) => x.kind === 'commercial' && x.name === 'Laravel'));
  assert.strictEqual(aC.me.commercial, 1);
  assert.ok(c.pageHtml(aC).includes('коммерческий опыт 💼'));
  const tr = a.levels.find((l) => l.id === 'trainee');
  assert.ok(tr.estimated && tr.count === 0 && tr.match != null, 'у уровня без вакансий процент считается по всем');
  assert.ok(a.levels.every((l) => typeof l.match === 'number'), 'проценты у всех четырёх уровней');
  assert.strictEqual(mid.top.find((x) => x.name === 'PHP').my, 'confirmed');
  assert.strictEqual(mid.top.find((x) => x.name === 'Laravel').my, 'has');
  assert.strictEqual(mid.top.find((x) => x.name === 'Docker').my, null);
  assert.strictEqual(c.analyze(me, { vacancies: [] }).levels[0].verdict, 'nodata', 'совсем без вакансий — нет данных');
  // всё есть и с документами — «можно рассчитывать»
  const all = c.SKILLS.map((s) => ({ name: s.name, level: 3, docs: [{ file: 'x', name: 'x' }] }));
  const a2 = c.analyze({ ...me, years: 6, skills: all, languages: [{ name: 'English', level: 'C1', docs: [] }] }, data);
  assert.strictEqual(a2.levels.find((l) => l.id === 'middle').verdict, 'yes');
  // ваш случай: навыки 100%, английский A1. B2 просят в 40% — не мешает; в 60% — «почти» с понятной причиной
  const V = (eng) => ({ stack: 'php', level: 'junior', skills: ['PHP'], english: eng, years: 1 });
  const mine1 = { stacks: ['php'], target: 'junior', years: 8, skills: [{ name: 'PHP', level: 3 }], languages: [{ name: 'Английский', level: 'A1' }] };
  const j1 = c.analyze(mine1, { vacancies: [V('B2'), V('B2'), V(null), V(null), V(null)] }).levels.find((l) => l.id === 'junior');
  assert.deepStrictEqual([j1.match, j1.verdict, j1.reasons.length, j1.few], [100, 'yes', 0, true]);
  const j2 = c.analyze(mine1, { vacancies: [V('B2'), V('B2'), V('B1'), V(null), V(null)] }).levels.find((l) => l.id === 'junior');
  assert.strictEqual(j2.verdict, 'almost'); assert.ok(/английский: в 60% вакансий нужен выше A1/.test(j2.reasons[0]), j2.reasons[0]);
  assert.ok(/<html/.test(c.pageHtml(a, 'Дмитрий')) && c.pageHtml(a).includes('Udemy PHP'));

  // голосом
  assert.deepStrictEqual(c.parseCareer('покажи карьеру'), { action: 'show' });
  assert.deepStrictEqual(c.parseCareer('что мне подтянуть'), { action: 'show' });
  assert.deepStrictEqual(c.parseCareer('обнови вакансии'), { action: 'refresh' });
  assert.strictEqual(c.parseCareer('напиши Тане про карьеру завтра вечером в семь'), null);
  const { IntentHandler } = require(APP + '/src/intents.js');
  const h = new IntentHandler({ career: { show: async () => 'Карьера: 7 вакансий', refresh: async () => 'обновил' } });
  assert.ok((await h.handle('покажи карьеру')).career);
  assert.strictEqual((await h.handle('обнови вакансии', { only: 'reminder' })).reply, 'обновил');
  assert.strictEqual(await new IntentHandler({ career: { show: async () => 'x' }, careerOff: () => true }).handle('покажи карьеру', { only: 'reminder' }), null);
  console.log('career: ок');
})().catch((e) => { console.error(e); process.exit(1); });
