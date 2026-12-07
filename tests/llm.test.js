// Локальная LLM: общение с Ollama по HTTP (подменный сервер), рекомендация модели, «CLAUDE» — передать дальше.
const assert = require('assert'); const http = require('http'); const fs = require('fs'); const os = require('os'); const path = require('path');
const APP = process.argv[2];
const L = require(APP + '/src/localllm.js');

assert.strictEqual(L.recommend({ ramGb: 8, vramGb: 0 }), 'qwen3:4b-instruct');
assert.strictEqual(L.recommend({ ramGb: 16, vramGb: 2 }), 'qwen3:4b-instruct'); // GTX 650 — работает на процессоре
assert.strictEqual(L.recommend({ ramGb: 32, vramGb: 8 }), 'qwen3:8b');
assert.strictEqual(L.recommend({ ramGb: 32, vramGb: 16 }), 'qwen3:14b');
assert.ok(L.isThinkingOnly('qwen3:4b') && !L.isThinkingOnly('qwen3:4b-instruct') && !L.isThinkingOnly('qwen3:8b'));
for (const a of ['CLAUDE', 'claude.', ' CLAUDE ', '', 'Это нужно сделать через CLAUDE']) assert.ok(L.isPass(a), a);
for (const a of ['Столица Франции — Париж.', 'Claude Моне — французский художник.']) assert.ok(!L.isPass(a), a);
assert.match(L.systemPrompt({ gender: 'female' }), /женском/);
assert.strictEqual(L.systemPrompt({ gender: 'female' }), L.systemPrompt({ gender: 'female' })); // без времени — Ollama держит её прочитанной
assert.doesNotMatch(L.systemPrompt({}), /Сейчас/);
assert.strictEqual(L.withNow('привет'), 'привет /no_think');
assert.strictEqual(L.cleanAnswer('Привет! 😊 Как я могу **помочь** тебе сегодня?'), 'Привет! Как я могу помочь тебе сегодня?');
assert.ok(L.needsFresh('какая погода завтра') && L.needsFresh('курс доллара') && !L.needsFresh('привет') && !L.needsFresh('что такое курс лекций'));
assert.match(L.withNow('какой сегодня день?', new Date('2026-12-07T10:00:00')), /^какой сегодня день\?\n\n\(Сейчас .*2026.*\) \/no_think$/);
assert.strictEqual(L.recommend({ vramGb: 0, avx2: false, cores: 4 }), 'qwen3:1.7b');
{
  const c = L.parseComposed('<think></think>Тема: Приглашение на чай\n\nТаня, давай сегодня попьём чаю!', 'пригласи на чай');
  assert.deepStrictEqual(c, { subject: 'Приглашение на чай', body: 'Таня, давай сегодня попьём чаю!' });
  assert.deepStrictEqual(L.parseComposed('Я задержусь на час.'), { subject: '', body: 'Я задержусь на час.' });
  assert.strictEqual(L.parseComposed('CLAUDE'), null);
  assert.strictEqual(L.parseComposed('x'.repeat(2000), 'коротко'), null);
  assert.match(L.composePrompt({ toName: 'Таня' }), /получатель — Таня/); assert.ok(L.composePrompt({ toName: 'Таня' }).length < 400);
  // отсебятина («ты молодец» из примеров) — отклоняем; замена «её» → «тебя» и обращение по имени — можно
  assert.strictEqual(L.parseComposed('Тема: Иду\n\nЯ уже иду, ты молодец.', 'я уже иду', 'Таня'), null);
  assert.strictEqual(L.parseComposed('Тема: Люблю\n\nТаня, я тебя очень сильно люблю.', 'я очень сильно её люблю', 'Таня').body, 'Таня, я тебя очень сильно люблю.');
  assert.ok(L.parseComposed('Тема: Чай\n\nТаня, приходи сегодня на чай!', 'пригласи её на чай', 'Таня')); // просьба — сочинять можно
  assert.doesNotMatch(L.composePrompt({}), /молодец/);
}
assert.deepStrictEqual(L.hardware(() => 'NVIDIA GeForce RTX 4060, 8188\n').vramGb, 8);

let installed = new Set(['qwen3:4b']), lastChat = null;
const srv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const j = body ? JSON.parse(body) : {};
    if (req.url === '/api/version') return res.end(JSON.stringify({ version: '0.40.12' }));
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [...installed].map((name) => ({ name, size: 2.5e9 })) }));
    if (req.url === '/api/pull') {
      if (j.model === 'nope') { res.statusCode = 500; return res.end(JSON.stringify({ error: 'pull model manifest: file does not exist' })); }
      res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n');
      for (const c of [1e9, 3e9, 5.2e9]) res.write(JSON.stringify({ status: 'pulling abc', total: 5.2e9, completed: c }) + '\n');
      installed.add(j.model);
      return res.end(JSON.stringify({ status: 'success' }) + '\n');
    }
    if (req.url === '/api/delete') { installed.delete(j.model); return res.end(); }
    if (req.url === '/api/chat' && j.stream) {
      lastChat = j;
      for (const d of ['Столица ', 'Франции — ', 'Париж. ', 'Красивый город.']) res.write(JSON.stringify({ message: { content: d }, done: false }) + '\n');
      return res.end(JSON.stringify({ message: { content: '' }, done: true }) + '\n');
    }
    if (req.url === '/api/chat') {
      lastChat = j;
      const q = j.messages[j.messages.length - 1].content;
      const content = /погод|открой/i.test(q) ? 'CLAUDE' : '<think>\n</think>\nПариж.';
      return res.end(JSON.stringify({ message: { role: 'assistant', content } }));
    }
    res.statusCode = 404; res.end('{}');
  });
});

srv.listen(0, '127.0.0.1', async () => {
  try {
    const o = new L.Ollama({ host: `http://127.0.0.1:${srv.address().port}` });
    assert.strictEqual(await o.version(), '0.40.12');
    assert.deepStrictEqual((await o.models()).map((m) => m.id), ['qwen3:4b']);
    const prog = [];
    await o.pull('qwen3:8b', (p) => prog.push(p));
    assert.deepStrictEqual(prog.filter((p) => p.percent != null).map((p) => p.percent), [19, 57, 100]);
    assert.ok((await o.models()).some((m) => m.id === 'qwen3:8b'));
    await assert.rejects(o.pull('nope'), /does not exist/);
    assert.strictEqual(await o.chat('qwen3:8b', [{ role: 'user', content: 'Столица Франции?' }]), 'Париж.');
    assert.strictEqual(lastChat.think, false); assert.strictEqual(lastChat.stream, false);
    assert.ok(L.isPass(await o.chat('qwen3:8b', [{ role: 'user', content: 'Какая погода?' }])));
    { // поток: кусочки приходят по мере написания
      const parts = [];
      const full = await o.chatStream('qwen3:4b-instruct', [{ role: 'user', content: 'Столица Франции?' }], { onDelta: (d) => parts.push(d), maxTokens: 50 });
      assert.deepStrictEqual(parts, ['Столица ', 'Франции — ', 'Париж. ', 'Красивый город.']);
      assert.strictEqual(full, 'Столица Франции — Париж. Красивый город.');
      assert.strictEqual(lastChat.stream, true); assert.strictEqual(lastChat.options.num_predict, 50); assert.strictEqual(lastChat.think, false);
    }
    await o.remove('qwen3:8b');
    assert.ok(!(await o.models()).some((m) => m.id === 'qwen3:8b'));
    assert.strictEqual(await new L.Ollama({ host: 'http://127.0.0.1:9' }).version(), null); // не запущена

    // процесс модели упал на видеокарте → повтор на процессоре (num_gpu: 0) и запоминаем
    {
      const bodies = []; let fell = 0;
      const crashFetch = async (u, o) => {
        const b = JSON.parse(o.body); bodies.push(b);
        if (!b.options || b.options.num_gpu !== 0) return new Response(JSON.stringify({ error: 'an error was encountered while running the model: read tcp 127.0.0.1:62084->127.0.0.1:62040: wsarecv: An existing connection was forcibly closed by the remote host.' }), { status: 500 });
        return new Response(JSON.stringify({ message: { content: 'Готово.' } }));
      };
      const oc = new L.Ollama({ fetchImpl: crashFetch, onCpuFallback: () => fell++ });
      assert.strictEqual(await oc.chat('m', [{ role: 'user', content: 'x' }]), 'Готово.');
      assert.strictEqual(fell, 1); assert.strictEqual(oc.cpuOnly, true);
      assert.strictEqual(bodies[1].options.num_gpu, 0); assert.strictEqual(bodies[1].options.temperature, 0.4);
      const dead = new L.Ollama({ fetchImpl: async () => new Response(JSON.stringify({ error: 'llama runner process has terminated: exit status 0xc000001d' }), { status: 500 }) });
      await assert.rejects(dead.chat('m', []), /ollama run qwen3:4b/);
    }

    // установщик: скачивание с прогрессом
    const big = Buffer.alloc(3e6, 1);
    const fakeFetch = async () => new Response(big, { headers: { 'content-length': String(big.length) } });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oll-'));
    const pcts = [];
    const file = await L.downloadInstaller((p) => pcts.push(p), { fetchImpl: fakeFetch, dir });
    assert.strictEqual(fs.statSync(file).size, big.length); assert.strictEqual(pcts[pcts.length - 1], 100);
    { // пересказ входящего письма локальной моделью и без моделей
      const MS = require(APP + '/src/mail-summary.js');
      let got = null;
      const fake = { chat: async (model, msgs, o) => { got = { model, msgs, o }; return '  Таня пишет, что\n завтра встреча в 10. '; } };
      const r = await MS.summarizeLocal({ ollama: fake, model: 'qwen3:4b-instruct', mail: { from: 'Таня <t@x>', subject: 'Встреча', text: 'Завтра в 10.' } });
      assert.strictEqual(r.text, 'Таня пишет, что завтра встреча в 10.');
      assert.strictEqual(got.msgs[0].content, MS.SYSTEM); assert.match(got.msgs[1].content, /Тема: Встреча[\s\S]*Завтра в 10/);
      assert.strictEqual(MS.plainGist('Ок, договорились.\n\nOn Mon, Dec 1 Tanya wrote:\n> старое'), 'Ок, договорились.');
      assert.strictEqual(MS.plainGist('Привет! Встреча в 10. https://x.y\n-- \nИван'), 'Привет! Встреча в 10.');
      assert.strictEqual(MS.plainGist('Хорошо, я уже иду.\n\nпн, 6 дек. 2026 г. в 11:10, Dmitry <d@gmail.com>:\n> Пирог'), 'Хорошо, я уже иду.');
      assert.strictEqual(MS.plainGist('Мне холодно, я злая, я хочу чай, сериал и массаж вс, 6 дек. 2026 г., 11:14 Tatyana <\ntatyana.s@gmail.com>:\n> старое'), 'Мне холодно, я злая, я хочу чай, сериал и массаж');
      assert.strictEqual(MS.plainGist('Ok see you On Sun, Dec 6, 2026 at 11:14 AM Tatyana <t@x.com> wrote:\n> x'), 'Ok see you');
      assert.strictEqual(MS.plainGist('Встреча 6 дек. 2026 г. в 11:14 у входа, пиши на t@x.com: жду'), 'Встреча 6 дек. 2026 г. в 11:14 у входа, пиши на t@x.com: жду');
      assert.deepStrictEqual(['Tatyana', 'Таня', 'Дмитрий', 'Никита', 'noreply@x.com'].map(MS.pronoun), ['Она', 'Она', 'Он', 'Он', '']);
    }
    console.log('llm: ok');
    srv.close();
  } catch (e) { console.error(e); process.exit(1); }
});
