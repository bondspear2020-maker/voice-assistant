// Отклики: добавление, статусы, распознавание ответов компаний в письмах, мост «[VoiceAssistant] Отклики», голос и инструмент.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const APP = process.argv[2];
const Module = require('module'); const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return { app: { getPath: () => '/tmp' }, shell: { openExternal: async () => {} } }; return orig.call(this, req, ...a); };
const A = require(APP + '/src/applications.js');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-'));
  const file = path.join(dir, 'applications.json');
  const ap = new A.Applications(file, { now: () => new Date(2026, 11, 22, 11, 0) });
  const r1 = ap.upsert({ company: 'Bes', title: 'Web Backend Developer (Node.js)', url: 'https://www.work.ua/jobs/8750530/?utm_source=x' });
  assert.ok(r1.added); assert.strictEqual(r1.item.site, 'Work.ua'); assert.strictEqual(r1.item.url, 'https://www.work.ua/jobs/8750530/', 'без utm');
  assert.strictEqual(r1.item.status, 'wait'); assert.strictEqual(r1.item.applied, '2026-12-22');
  assert.strictEqual(A.addedText(r1.item), 'Отклик добавлен: на сайте Work.ua вакансия Web Backend Developer (Node.js) в Bes, в ожидании.');
  ap.upsert({ company: 'HOLYWATER TECH', title: 'Middle Full-Stack Developer (AI Native)', url: 'https://jobs.dou.ua/companies/holy-water/vacancies/379390/?utm_source=jooble#apply' });
  ap.upsert({ company: 'Uptowin', title: 'Junior Backend Developer (PHP / Laravel)', site: 'DOU' });
  assert.ok(!ap.upsert({ company: 'bes', title: 'web backend developer (node.js)' }).added, 'повтор не добавляется');
  assert.strictEqual(ap.list().length, 3);
  // статус
  const up = ap.upsert({ id: ap.find('Uptowin')[0].id, status: 'Отказ' });
  assert.ok(up.statusChanged && up.item.status === 'reject');
  assert.strictEqual(A.normStatus('Рассмотрение'), 'review'); assert.strictEqual(A.normStatus('interview'), 'review'); assert.strictEqual(A.normStatus(''), 'wait');

  // ответы в письмах
  const M = (from, subject, text) => { const r = ap.matchMail({ from, subject, text }); return r ? `${r.item.company}:${r.verdict}` : null; };
  assert.strictEqual(M('HR <hr@holywater.tech>', 'Your application', 'We would like to invite you to an interview next week.'), 'HOLYWATER TECH:review');
  assert.strictEqual(M('Анна <anna@b-eng-s.com>', 'Web Backend Developer (Node.js)', 'На жаль, ми вирішили продовжити з іншим кандидатом.'), 'Bes:reject', 'по вакансии и словам об отклике');
  assert.strictEqual(M('Recruiter <r@bes.in.ua>', 'Відгук на вакансію', 'Дякуємо! Запрошуємо на співбесіду, коли вам зручно?'), 'Bes:review', 'по домену компании');
  assert.strictEqual(M('Recruiter <r@bes.in.ua>', 'Відгук', 'К сожалению, не можем пригласить вас на собеседование.'), 'Bes:reject', 'отказ сильнее приглашения');
  assert.strictEqual(M('Djinni <jobs@djinni.co>', 'New jobs: Web Backend Developer', 'Senior Web Backend Developer vacancy at Foo'), null, 'рассылка похожих вакансий');
  assert.strictEqual(M('Tanya <tanya@gmail.com>', 'привет', 'как дела'), null);
  assert.strictEqual(M('Work.ua <noreply@work.ua>', 'Bes переглянув ваше резюме', 'Компанія Bes переглянула ваше резюме'), 'Bes:viewed', 'сайт: резюме просмотрели — ещё не ответ');
  assert.strictEqual(M('Work.ua <noreply@work.ua>', 'Bes: нове повідомлення', 'У вас нове повідомлення від компанії Bes'), null, 'уведомление сайта без явного ответа — пропускаем');
  // рассылка DOU с подборкой, где среди вакансий есть компания из откликов — не ответ
  ap.upsert({ company: 'Dobrobut Digital', title: 'Backend Developer', site: 'DOU' });
  assert.strictEqual(M('DOU <noreply@dou.ua>', 'JavaScript Developer, Full Stack Developer, PHP Developer (Київ): добірка нових вакансій за 22.12', 'Dobrobut Digital — Backend Developer\nFoo — PHP Developer'), null, 'подборка DOU');
  assert.strictEqual(M('Jobs <jobs@example.com>', 'Вакансії', ['/vacancies/1', '/vacancies/2', '/vacancies/3', '/vacancies/4'].map((u) => 'Dobrobut Digital https://jobs.dou.ua/companies/x' + u).join('\n')), null, 'много ссылок на вакансии — рассылка');
  assert.strictEqual(M('HR <hr@dobrobut.com>', 'Backend Developer', 'Запрошуємо на співбесіду'), 'Dobrobut Digital:review', 'настоящий ответ компании');
  // подтверждения сайтов: отклик доставлен — компания ещё не ответила
  {
    const f2 = path.join(dir, 'sent.json');
    const s = new A.Applications(f2);
    const ray = s.upsert({ company: 'Rayton', title: 'AI Automation Engineer', site: 'robota.ua' }).item;
    const abd = s.upsert({ company: 'American Building Development', title: 'Middle Full Stack Developer' }).item;
    const S = (from, subject, text) => { const r = s.matchMail({ from, subject, text }); return r ? `${r.item.company}:${r.verdict}` : null; };
    const RU = 'robota.ua <noreply@mailing.rabota.ua>', WU = 'Work.ua <website@work.ua>';
    const more = '\n\nВідгукуйтесь на схожі вакансії\n' + [1, 2, 3, 4, 5].map((n) => `https://robota.ua/company1/vacancy${n}`).join('\n');
    const foot = '\n\nЯкщо ви більше не хочете отримувати такі листи, ви можете відмовитися від розсилки.';
    const viewedSubj = 'Компанія "Rayton" переглянула ваш відгук на вакансію "AI Automation Engineer"';
    assert.strictEqual(S(RU, 'Ваше резюме доставлено в компанію Rayton', 'Ваш відгук на вакансію «AI Automation Engineer» був успішно доставлений роботодавцю' + more), null, 'robota.ua: доставлено');
    assert.strictEqual(S(WU, 'Звіт про відгук в American Building Development на вакансію «Middle Full Stack Developer»', 'Ви успішно відгукнулися\n\nВаш відгук доставлено на вакансію' + foot), null, 'Work.ua: доставлено, подвал — не отказ');
    assert.strictEqual(S(RU, viewedSubj, 'Компанія Rayton переглянула ваш відгук' + more), 'Rayton:viewed');
    assert.strictEqual(S(WU, 'Відповідь від Rayton', 'Rayton: запрошуємо на співбесіду' + foot), 'Rayton:review', 'приглашение через сайт');
    assert.strictEqual(S(WU, 'Відповідь від Rayton', 'Rayton: на жаль, ми обрали іншого кандидата' + foot), 'Rayton:reject', 'отказ через сайт');
    assert.strictEqual(S('HR <hr@rayton.com>', 'AI Automation Engineer', 'Запрошуємо на співбесіду. Відмовитися від розсилки'), 'Rayton:review');
    assert.strictEqual(S('HR <hr@rayton.com>', 'Дякуємо', 'Ми отримали ваш відгук.'), null, 'автоответ');
    assert.ok(/Ответа пока нет/.test(A.replyText(ray, 'viewed')));
    // ошибочные статусы прошлых версий исправляются при запуске, настоящие — остаются
    s.setStatus(ray.id, 'review', { from: RU, subject: viewedSubj });
    assert.deepStrictEqual(s.get(ray.id).emails, [], 'домен сайта вакансий не запоминается');
    s.get(ray.id).emails.push('@mailing.rabota.ua');
    s.setStatus(abd.id, 'reject', { from: 'HR <hr@abd.com>', subject: 'Re: CV' });
    s.setStatus(abd.id, 'review', { from: WU, subject: 'Звіт про відгук в American Building Development' });
    const z = new A.Applications(f2);
    assert.strictEqual(z.get(ray.id).status, 'wait'); assert.strictEqual(z.get(ray.id).lastReply, ''); assert.deepStrictEqual(z.get(ray.id).emails, []);
    assert.strictEqual(z.get(abd.id).status, 'reject'); assert.ok(z.get(abd.id).lastReply);
  }
  // домен компании запоминается после ответа
  const bes = ap.find('Bes')[0];
  ap.setStatus(bes.id, 'reject', { from: 'Анна <anna@b-eng-s.com>', subject: 'x' });
  assert.deepStrictEqual(ap.get(bes.id).emails, ['@b-eng-s.com']);
  assert.strictEqual(ap.get(bes.id).lastReply, '2026-12-22');
  assert.strictEqual(M('anna@b-eng-s.com', 'Тестове', 'Надсилаю тестове завдання'), 'Bes:review', 'с запомненного адреса');
  ap.setStatus(bes.id, 'review', { from: 'x@gmail.com' }); assert.strictEqual(ap.get(bes.id).emails.length, 1, 'gmail не запоминается');
  assert.ok(/отказ/.test(A.replyText(bes, 'reject')) && /рассмотреть/.test(A.replyText(bes, 'review')) && /Посмотрите/.test(A.replyText(bes, null)));

  // мост из чата с Claude
  const body = 'Отклики из чата.\n```json\n{"applications":[{"company":"CCCreations","title":"AI Agent Engineer","site":"Work.ua","url":"https://www.work.ua/jobs/8824840/","status":"Ожидание"},{"company":"Uptowin","title":"Junior Backend Developer (PHP / Laravel)","status":"Рассмотрение"}]}\n```';
  const list = ap.parseBridge(body);
  assert.strictEqual(list.length, 2);
  const a1 = ap.upsert(list[0], { source: 'bridge' }), a2 = ap.upsert(list[1], { source: 'bridge' });
  assert.ok(a1.added && !a2.added && a2.statusChanged && a2.item.status === 'review');
  assert.throws(() => ap.parseBridge('просто текст'), /нет JSON/);
  assert.ok(!ap.seenBridge('5|d')); ap.markBridge('5|d'); assert.ok(new A.Applications(file).seenBridge('5|d'), 'обработанные письма помнятся');
  // удаление через мост
  const rmBody = '```json\n{"remove":["Нет такой", {"company":"CCCreations"}]}\n```';
  assert.deepStrictEqual(ap.parseBridge(rmBody), [], 'письмо только с удалением — без добавлений');
  assert.strictEqual(ap.bridgeRemovals(rmBody).length, 2);
  const before = ap.list().length;
  const gone = ap.bridgeRemovals(rmBody).flatMap((q) => ap.removeMatching(q));
  assert.deepStrictEqual(gone.map((x) => x.company), ['CCCreations']);
  assert.strictEqual(ap.list().length, before - 1);
  assert.strictEqual(new A.Applications(file).list().length, before - 1, 'удаление сохраняется');
  ap.upsert(list[0], { source: 'bridge' });
  // выгрузка → загрузка
  const ex = ap.exportJson();
  assert.strictEqual(ex.applications.length, 5); assert.strictEqual(ex.applications.find((x) => x.company === 'Uptowin').status, 'Рассмотрение');
  assert.strictEqual(ap.parseBridge(JSON.stringify(ex)).length, 5);

  // голос
  assert.deepStrictEqual(A.parseJobsCmd('мои отклики'), { action: 'show' });
  assert.strictEqual(A.parseJobsCmd('добавь отклик в Bes'), null);
  const { IntentHandler } = require(APP + '/src/intents.js');
  const h = new IntentHandler({ jobs: { show: async () => 'Откликов 4' } });
  assert.strictEqual((await h.handle('статус откликов', { only: 'reminder' })).reply, 'Откликов 4');
  assert.strictEqual(await new IntentHandler({ jobs: { show: async () => 'x' }, careerOff: () => true }).handle('мои отклики', { only: 'reminder' }), null);
  const tools = require(APP + '/src/tools.js');
  const calls = [];
  const ctx = { moduleOn: () => true, jobs: { add: (f) => { calls.push(['add', f]); return 'ok'; }, update: (q, f) => { calls.push(['update', q, f.status]); return 'ok'; }, show: async () => 's', list: () => [], remove: () => 'r' } };
  await tools.get('career_jobs').run({ action: 'add', company: 'Bes', title: 'PHP Developer', site: 'Work.ua' }, ctx);
  await tools.get('career_jobs').run({ action: 'update', query: 'Uptowin', status: 'Отказ' }, ctx);
  assert.deepStrictEqual(calls, [['add', { company: 'Bes', title: 'PHP Developer', site: 'Work.ua' }], ['update', 'Uptowin', 'Отказ']]);
  console.log('applications: ок');
})().catch((err) => { console.error(err); process.exit(1); });
