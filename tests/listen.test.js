// «Прослушивание»: поток на весь разговор, перевод от ElevenLabs и запасной, обрывы связи. Сервер ElevenLabs — местная заглушка.
const assert = require('assert'); const path = require('path'); const fs = require('fs'); const os = require('os'); const Module = require('module');
const APP = process.argv[2]; const { WebSocketServer } = require(path.join(APP, 'node_modules', 'ws'));
const electron = {}; const orig = Module._load; Module._load = function (r, ...a) { return r === 'electron' ? electron : orig.call(this, r, ...a); };
const wait = async (f, what) => { for (let i = 0; i < 400; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('не дождались: ' + what); };
(async () => {
  const conns = []; let gate = () => null;
  const srv = new WebSocketServer({ port: 0, verifyClient: (i, cb) => cb(i.req.headers['xi-api-key'] !== 'bad', 401) }); await new Promise((r) => srv.on('listening', r));
  process.env.VA_STT_WS_URL = 'ws://127.0.0.1:' + srv.address().port;
  srv.on('connection', (ws, req) => {
    const q = new URL(req.url, 'http://x').searchParams; const c = { ws, q, bytes: 0, commits: 0, say: (o) => ws.send(JSON.stringify(o)) }; conns.push(c);
    ws.on('message', (m) => { const j = JSON.parse(m); assert.strictEqual(j.sample_rate, 16000); c.bytes += Buffer.from(j.audio_base_64, 'base64').length; if (j.commit) { c.commits++; if (c.onCommit) c.onCommit(); } });
    const bad = gate(q); if (bad) { c.say({ message_type: 'invalid_request', error: bad }); ws.close(); } else c.say({ message_type: 'session_started' });
  });
  const { Listener, buildUrl, shouldCut, isEcho, cleanText, continued } = require(APP + '/src/stt/listen.js'); const T = require(APP + '/src/stt/translate.js');
  assert.ok(T.needsTranslation("Let's touch base") && !T.needsTranslation('Давай созвонимся по Zoho') && !T.needsTranslation('5 10') && !T.needsTranslation(''));
  assert.ok(T.isTranslated('Мне нужен доступ к Zoho CRM') && !T.isTranslated('I need access') && !T.isTranslated(''));
  assert.ok(T.INSTRUCTION.length <= 2000); assert.ok(!/transcript_edit/.test(buildUrl({})));

  // где резать речь: конец предложения, запятая, предел; короткое и неустоявшееся не режем
  assert.ok(!shouldCut('Okay, sure.', 999) && shouldCut('Can you help?', 300) && !shouldCut('Can you help?', 100) && shouldCut('Our sales team uses Zoho', 0) && !shouldCut('Our sales team uses', 999));
  assert.ok(!shouldCut('I will send you the', 999) && !shouldCut('I need some access to', 999) && shouldCut('I will send you the access', 0) && shouldCut('and it is in the of the', 0)); // на предлоге не рвём, но не дольше 7 слов
  { const { joinTr, unDot } = require(APP + '/src/stt/listen.js'), { joined } = require(APP + '/src/stt/listen-store.js');
    assert.strictEqual(unDot('our sales team uses Zoho.', 'our sales team uses Zoho'), 'our sales team uses Zoho'); assert.strictEqual(unDot('Uses Zoho today.', 'Uses Zoho'), 'Uses Zoho today.'); assert.strictEqual(unDot('Help us.', 'Help us.'), 'Help us.');
    assert.strictEqual(joinTr('Тратит много времени.', 'wastes a lot of time', true), 'тратит много времени'); assert.strictEqual(joinTr('Дмитрий придёт.', 'Dmitriy', true), 'Дмитрий придёт'); assert.strictEqual(joinTr('Мы готовы.', 'We are ready.', false), 'Мы готовы.'); assert.strictEqual(joinTr('CRM готова', 'the system is ready', true), 'CRM готова');
    assert.deepStrictEqual(joined([{ who: 'them', at: 1, text: 'Our team wastes', tr: 'Наша команда тратит' }, { who: 'them', at: 2, text: 'a lot of time.', tr: 'много времени. 💬 waste — тратить зря' }, { who: 'me', at: 3, text: 'Okay.' }, { who: 'them', at: 4, text: 'Привет.' }, { who: 'them', at: 5, text: 'Bye.', tr: '' }]),
      [{ who: 'them', at: 1, text: 'Our team wastes a lot of time.', tr: 'Наша команда тратит много времени. 💬 waste — тратить зря' }, { who: 'me', at: 3, text: 'Okay.' }, { who: 'them', at: 4, text: 'Привет. Bye.', tr: 'Привет.' }]); }
  // стыки кусков и знаки — примеры с экрана владельца
  assert.strictEqual(cleanText("It's January 1st，New Year's Day。Happy New Year，Dmitry。"), "It's January 1st, New Year's Day. Happy New Year, Dmitry."); assert.strictEqual(cleanText('You get the big picture, but-'), 'You get the big picture, but'); assert.strictEqual(cleanText('well-known AI-native'), 'well-known AI-native');
  assert.strictEqual(continued('On the screen?'), 'on the screen?'); assert.strictEqual(continued('Zoho is fine'), 'Zoho is fine'); assert.strictEqual(continued('I see'), 'I see'); assert.strictEqual(continued('На экране?'), 'на экране?');
  assert.ok(T.needsTranslation('«собеседник» is the other person') && !T.needsTranslation('Подключим Zoho CRM и OpenCart')); assert.strictEqual(T.tidy('что говорит другой человек с-'), 'что говорит другой человек с');
  // эхо из колонок — пример владельца; своя речь на ту же тему — не эхо
  const them0 = "It's a prank, bro, because she's not real. And this is a boaster. In fact, this whole room is fake.";
  assert.ok(isEcho("It's a prank, bro, because she's not real. And this is a boaster. Okay. This whole room is fake.", them0)); assert.ok(!isEcho('I think this room is real, but the prank is fake', them0)); assert.ok(!isEcho('Okay', them0) && isEcho('is fake', them0) && !isEcho('', them0) && !isEcho('Could you repeat that please', ''));
  assert.strictEqual(T.tidy('Вся комната — фейк: 💬 the expression — «fake» — подделка'), 'Вся комната — фейк. 💬 «fake» — подделка'); assert.strictEqual(T.tidy('Привет. 💬 просто слово'), 'Привет.');

  const ev = []; let cap, stops = 0, offs = 0; const asked = [];
  const capture = { start: async (c) => { cap = c; return { micError: capture.mic || '' }; }, stop: async () => { stops++; } };
  const L = new Listener({ capture, emit: (e) => ev.push(e), onEditOff: () => offs++, fallback: async (t) => { asked.push(t); return 'запасной: ' + t.length; } });
  const of = (k) => ev.filter((e) => e.kind === k); const live = (edit) => conns.filter((c) => c.ws.readyState === 1 && c.q.has('transcript_edit') === edit).at(-1);
  const st = await L.start({ title: 'Звонок', apiKey: 'k', keyterms: ['Zoho'] }); assert.ok(st.active && st.title === 'Звонок'); await assert.rejects(L.start({ title: 'x', apiKey: 'k' }), /уже идёт/);
  cap.onChunk('them', Buffer.alloc(3200)); cap.onChunk('me', Buffer.alloc(1600));
  await wait(() => conns.length === 2 && conns.every((c) => c.bytes), 'звук'); let them = live(true), me = live(false);
  assert.deepStrictEqual([them.bytes, me.bytes], [3200, 1600]); assert.strictEqual(them.q.get('commit_strategy'), 'vad'); assert.strictEqual(them.q.get('model_id'), 'scribe_v3_live'); assert.deepStrictEqual(them.q.getAll('keyterms'), ['Zoho']);
  // текст по ходу речи, фраза, перевод; переводы приходят не по порядку
  them.say({ message_type: 'partial_transcript', text: "Let's touch" }); them.say({ message_type: 'committed_transcript', text: "Let's touch base." }); them.say({ message_type: 'committed_transcript', text: 'Send me the access.' });
  them.say({ message_type: 'edited_transcript', text: 'Send me the access.', edited_text: 'Пришли мне доступ.' }); them.say({ message_type: 'edited_transcript', text: "Let's touch base.", edited_text: 'Давай созвонимся. 💬 touch base — связаться' });
  me.say({ message_type: 'committed_transcript', text: 'Okay, sounds good.' });
  await wait(() => of('tr').length === 2 && of('line').length === 3, 'перевод');
  const id = (t) => of('line').find((l) => l.text === t).id; assert.strictEqual(of('tr').find((t) => t.id === id("Let's touch base.")).text, 'Давай созвонимся. 💬 touch base — связаться'); assert.strictEqual(of('tr').find((t) => t.id === id('Send me the access.')).text, 'Пришли мне доступ.');
  assert.strictEqual(of('line').find((l) => l.who === 'me').text, 'Okay, sounds good.'); assert.strictEqual(of('partial')[0].text, "Let's touch"); assert.strictEqual(asked.length, 0);
  // русская фраза собеседника не переводится
  them.say({ message_type: 'committed_transcript', text: 'Привет, как дела?' }); await wait(() => of('line').length === 4, 'русская фраза');
  // обрыв: незаконченное не теряется, звук копится и уходит после подключения
  them.say({ message_type: 'partial_transcript', text: 'We are almost' }); await wait(() => of('partial').some((p) => p.text === 'We are almost'), 'черновик'); const before = conns.length; them.ws.terminate();
  await wait(() => of('line').some((l) => l.text === 'We are almost'), 'фраза при обрыве'); cap.onChunk('them', Buffer.alloc(6400)); await wait(() => conns.length > before && live(true) && live(true).bytes === 6400, 'подключение заново'); them = live(true);
  assert.deepStrictEqual(of('note').map((n) => /пропала|восстановлена/.exec(n.text)[0]), ['пропала', 'восстановлена']);
  // ElevenLabs пять раз вернул английский: переводит запасной, дальше подключение без инструкции
  for (const t of ['First phrase here.', 'Second phrase here.', 'Third phrase here.', 'Another phrase here.', 'One more phrase.']) { them.say({ message_type: 'committed_transcript', text: t }); them.say({ message_type: 'edited_transcript', text: t, edited_text: t }); }
  await wait(() => asked.length === 5 && offs === 1, 'запасной перевод'); await wait(() => conns.filter((c) => c.ws.readyState === 1 && !c.q.has('transcript_edit')).length === 2, 'без инструкции'); them = conns.at(-1); assert.ok(!them.q.has('transcript_edit'));
  them.say({ message_type: 'committed_transcript', text: 'Fourth phrase here.' }); await wait(() => asked.length === 6, 'сразу запасной');
  // говорит без пауз: просим закончить фразу; ответа нет дважды — больше не просим
  const long = 'we have an online store on OpenCart and we want to connect it with Zoho CRM so every new order goes there at once'; const say = () => cap.onChunk('them', Buffer.alloc(320));
  them.onCommit = () => them.say({ message_type: 'committed_transcript', text: long }); await new Promise((r) => setTimeout(r, 1600)); them.say({ message_type: 'partial_transcript', text: long }); await wait(() => { say(); return of('line').some((l) => l.text === long); }, 'разрез'); assert.strictEqual(them.commits, 1); them.commits = 0;
  them.say({ message_type: 'committed_transcript', text: 'But one word can change it。' }); them.say({ message_type: 'edited_transcript', text: 'x', edited_text: 'x' }); await wait(() => of('line').some((l) => l.text === 'but one word can change it.'), 'стык');
  // эхо в микрофоне не показывается, своё — показывается
  me = conns.filter((c) => c.ws.readyState === 1).find((c) => c !== them); const mine = () => of('line').filter((l) => l.who === 'me').map((l) => l.text); const was = mine().length;
  me.say({ message_type: 'partial_transcript', text: 'we want to connect it with Zoho' }); me.say({ message_type: 'committed_transcript', text: 'We want to connect it with Zoho' }); me.say({ message_type: 'committed_transcript', text: 'Wait, could you repeat that?' });
  await wait(() => mine().length === was + 1, 'своя реплика'); assert.strictEqual(mine().at(-1), 'Wait, could you repeat that?'); assert.ok(!of('partial').some((p) => p.who === 'me' && p.text)); assert.strictEqual(of('note').filter((n) => /колонок/.test(n.text)).length, 1);
  // остановка дописывает последнюю фразу
  them.say({ message_type: 'partial_transcript', text: 'Talk to you' }); await wait(() => of('partial').some((p) => p.text === 'Talk to you'), 'последний черновик'); them.onCommit = () => them.say({ message_type: 'committed_transcript', text: 'Talk to you soon.' });
  await L.stop(); assert.ok(of('line').some((l) => l.text === 'Talk to you soon.')); assert.strictEqual(them.commits, 1); assert.strictEqual(ev.filter((e) => e.kind === 'stop').length, 1); assert.ok(!L.active && stops >= 1); assert.strictEqual(await L.stop(), false);
  // старая модель, если новой нет; подсказки и инструкция отвергаются по отдельности
  ev.length = 0; gate = (q) => q.has('keyterms') ? 'keyterms not allowed' : q.has('transcript_edit') ? 'transcript_edit is not available' : q.get('model_id') === 'scribe_v3_live' ? 'unknown model' : null;
  capture.mic = 'микрофон не найден'; await L.start({ title: 'б', apiKey: 'k', keyterms: ['Zoho'] }); await wait(() => live(false) && live(false).q.get('model_id') === 'scribe_v2_realtime', 'старая модель'); assert.ok(/микрофон не найден/.test(of('note')[0].text)); await L.stop(); gate = () => null; capture.mic = '';
  // плохой ключ: понятная причина и чистое состояние
  ev.length = 0; capture.start = async (c) => { cap = c; await new Promise((r) => setTimeout(r, 200)); return {}; };
  await assert.rejects(L.start({ title: 'в', apiKey: 'bad' }), /отклонил ключ/); assert.ok(!L.active); assert.strictEqual(of('stop').length, 0);
  capture.start = async () => { throw new Error('нет звука'); }; await assert.rejects(L.start({ title: 'г', apiKey: 'k' }), /нет звука/); assert.ok(!L.active);

  // история чатов: только текст; чтение после сбоя, имена и удаление
  const S = require(APP + '/src/stt/listen-store.js'); const root = fs.mkdtempSync(path.join(os.tmpdir(), 'va-hist-')); const st2 = new S.ListenStore(root);
  const H = new Listener({ capture, emit: (e) => ev.push(e), fallback: async () => 'перевод запасной', record: (o) => st2.begin(o) }); ev.length = 0; capture.start = async (c) => { cap = c; return {}; }; const sid = conns.length;
  await H.start({ title: 'Звонок: Zoho', apiKey: 'k' }); await wait(() => conns.length === sid + 2, 'история: связь'); const ht = conns.slice(sid).find((c) => c.q.has('transcript_edit'));
  cap.onChunk('them', Buffer.alloc(3200)); cap.onChunk('me', Buffer.alloc(3200));
  ht.say({ message_type: 'committed_transcript', text: 'Hello there my friend.' }); ht.say({ message_type: 'edited_transcript', text: 'Hello there my friend.', edited_text: 'Привет, друг.' }); await wait(() => of('tr').length, 'перевод в историю');
  await H.stop(); const saved = of('stop')[0].saved; const g = st2.get(saved); assert.strictEqual(g.title, 'Звонок: Zoho'); assert.deepStrictEqual(g.lines.map((l) => [l.who, l.text, l.tr]), [['them', 'Hello there my friend.', 'Привет, друг.']]);
  assert.deepStrictEqual(fs.readdirSync(path.join(root, saved)), ['meta.json']); // звука на диске нет
  assert.ok(/Собеседник: Hello there my friend\.\r\n {4}Привет, друг\./.test(st2.text(saved)));
  assert.strictEqual(st2.rename(saved, '  Новое   имя '), 'Новое имя'); assert.strictEqual(st2.rename(saved, ''), 'Новое имя');
  await H.start({ title: 'п', apiKey: 'k' }); await H.stop(); assert.strictEqual(st2.list().length, 1); assert.strictEqual(of('stop').at(-1).saved, ''); // ни слова — не храним
  const solo = st2.begin({ title: 'сбой' }); solo.line({ id: 1, who: 'them', text: 'x', at: solo.meta.startedAt + 5000 }); solo.save(); assert.strictEqual(st2.get(solo.id).seconds, 5); // «программа закрылась»
  for (const bad of ['..', '../x', '', '20270101-120000/..']) { assert.throws(() => st2.get(bad)); assert.throws(() => st2.remove(bad)); } st2.remove(saved); assert.ok(!st2.list().some((x) => x.id === saved)); fs.rmSync(root, { recursive: true });

  // захват на Linux: parec из заглушки; разрешения — только своему окну
  if (process.platform === 'linux') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'va-parec-')); fs.writeFileSync(dir + '/parec', '#!/bin/sh\necho $$ > "' + dir + '/pid"\nhead -c 6400 /dev/zero\nexec sleep 60\n', { mode: 0o755 });
    let calls = []; class BW { constructor() { this.webContents = { on() {}, executeJavaScript: async (js, g) => { calls.push([js, g]); return ''; } }; } isDestroyed() { return !!this.d; } async loadURL() {} destroy() { this.d = true; } }
    const stub = { BrowserWindow: BW, ipcMain: { on() {} }, session: { defaultSession: { setDisplayMediaRequestHandler() {} } }, desktopCapturer: { getSources: async () => [] } };
    Object.assign(electron, stub);
    const C = require(APP + '/src/stt/listen-capture.js'); const PATH = process.env.PATH; process.env.PATH = dir + ':' + PATH; let got = 0;
    assert.deepStrictEqual(await C.start({ onChunk: (w, b) => { assert.strictEqual(w, 'them'); got += b.length; }, onEnded: () => { throw new Error('не должно'); } }), { micError: '' });
    assert.strictEqual(got, 6400); assert.ok(calls.length === 1 && calls[0][0].includes('"mic"') && calls[0][1] === true); assert.ok(!C.owns({})); const pid = +fs.readFileSync(dir + '/pid', 'utf8'); await C.stop(); await new Promise((r) => setTimeout(r, 100)); assert.throws(() => process.kill(pid, 0));
    process.env.PATH = '/nonexistent'; await assert.rejects(C.start({ onChunk() {}, onEnded() {} }), /pulseaudio-utils/); process.env.PATH = PATH;
  }
  console.log('listen ok'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
