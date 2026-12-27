// «Разархивировать» и «Заархивировать»: содержимое — прямо в папку с архивом, замена только с согласия, битый архив не оставляет следов.
const assert = require('assert'); const path = require('path'); const fs = require('fs'); const os = require('os'); const cp = require('child_process');
const S = path.join(process.argv[2], 'src'); const { unpack, pack, isArchive } = require(path.join(S, 'archive.js')); const { Terminal } = require(path.join(S, 'terminal.js'));
for (const n of ['a.zip', 'A.ZIP', 'a.tar.gz', 'a.tgz', 'a.7z', 'a.tar']) assert.ok(isArchive(n), n); for (const n of ['a.txt', 'zip', 'a.gz.txt', 'a.docx']) assert.ok(!isArchive(n), n);
(async () => {
  // PWSH=/путь/pwsh — те же проверки для ветки Windows
  const PW = process.env.PWSH; if (process.platform === 'win32') return;
  const T = fs.mkdtempSync(path.join(os.tmpdir(), "ar'h [1] ")); const w = (p, t) => { fs.mkdirSync(path.dirname(path.join(T, p)), { recursive: true }); fs.writeFileSync(path.join(T, p), t); };
  const term = PW ? { raw: async (_d, s, on) => { const r = cp.spawnSync(PW, ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(s, 'utf16le').toString('base64')], { encoding: 'utf8', env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' } }); on(r.stdout); on(r.stderr); return { code: r.status }; } } : new Terminal();
  const un = (dir, n, ow) => unpack(term, null, !!PW, path.join(T, dir), n, ow); const pk = (dir, l, n) => pack(term, null, !!PW, path.join(T, dir), l, n);
  const has = (p) => fs.existsSync(path.join(T, p)); const read = (p) => fs.readFileSync(path.join(T, p), 'utf8');
  w('src/app/main.py', 'новое'); w('src/app/пусто/.keep', ''); w('src/.env.example', 'y'); w('src/Dockerfile', 'D'); w('src/-x.txt', 'x');
  const ALL = ['app', '.env.example', 'Dockerfile', '-x.txt'];
  assert.deepStrictEqual((await pk('src', ALL, 'проект')).names, ['проект.zip']); await assert.rejects(pk('src', ['app'], 'проект.zip'), /уже есть/);
  if (!PW) { await pk('src', ALL, 'проект.tar.gz'); assert.ok(cp.execFileSync('tar', ['tzf', path.join(T, 'src/проект.tar.gz')]).length); }
  for (const f of PW ? ['проект.zip'] : ['проект.zip', 'проект.tar.gz']) {
    const d = 'мой-' + f; fs.mkdirSync(path.join(T, d)); fs.copyFileSync(path.join(T, 'src', f), path.join(T, d, f));
    assert.deepStrictEqual((await un(d, f)).names.sort(), [...ALL].sort());
    assert.ok(has(d + '/app/пусто/.keep') && has(d + '/.env.example') && has(d + '/' + f), 'содержимое — рядом с архивом');
    // повторный «деплой»: сначала вопрос, потом замена; свои файлы остаются
    w(d + '/app/main.py', 'старое'); w(d + '/app/local.db', 'моё');
    const c = await un(d, f); assert.strictEqual(c.count, 5); assert.strictEqual(c.conflicts.length, 4); assert.strictEqual(read(d + '/app/main.py'), 'старое');
    assert.ok((await un(d, f, true)).names); assert.strictEqual(read(d + '/app/main.py'), 'новое'); assert.strictEqual(read(d + '/app/local.db'), 'моё');
  }
  w('bad/bad.zip', 'не архив'); await assert.rejects(un('bad', 'bad.zip'), /Не удалось/); if (!PW) { w('bad/bad.tar.gz', 'не архив'); await assert.rejects(un('bad', 'bad.tar.gz'), /Не удалось/); } await assert.rejects(un('src', 'Dockerfile'), /не архив/);
  for (const d of fs.readdirSync(T)) assert.deepStrictEqual(fs.readdirSync(path.join(T, d)).filter((n) => n.startsWith('.unpack')), []);
  console.log('archive ok');
})().catch((e) => { console.error(e); process.exit(1); });
