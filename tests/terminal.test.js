// Терминал в чате: что считается командой, выполнение на этом компьютере, cd и venv между командами.
const assert = require('assert'); const path = require('path'); const fs = require('fs'); const os = require('os');
const { Terminal, parse, needsScreen, isDanger, psScript } = require(path.join(process.argv[2], 'src', 'terminal.js'));
const yes = { 'whoami': 'whoami', 'Who am I?': 'whoami', 'who am i': 'whoami', 'Whoami': 'whoami', 'ls -la': 'ls', 'Ls -la': 'ls', 'docker ps': 'docker', './run.sh': './run.sh', 'python3 main.py': 'python3', 'find . -name "*.py"': 'find', 'cat файл.txt': 'cat', 'FOO=1 env': 'env', 'date': 'date', 'git status': 'git', 'echo привет': 'echo', 'time ls': 'time', 'ps aux | grep node': 'ps' };
for (const [t, w] of Object.entries(yes)) assert.strictEqual((parse(t) || {}).word, w, t);
for (const t of ['привет', 'открой проводник', 'find the best laptop', 'who is Einstein', 'what is docker?', 'how are you?', 'make me a sandwich', '25', '', 'https://ya.ru', 'покажи ls']) assert.strictEqual(parse(t), null, t);
assert.strictEqual(parse('$ find the best').command, 'find the best');
for (const t of ['nano a.txt', 'htop', 'sudo apt update', 'python3', 'docker exec -it web bash', 'node']) assert.ok(needsScreen(t), t);
for (const t of ['python3 main.py', 'node -v', 'docker ps', 'vim --version', 'docker exec web ls', 'docker run -d nginx']) assert.ok(!needsScreen(t), t);
for (const t of ['rm -rf build', 'rm -f -r x', 'cd a && rm -r b', 'reboot', 'git reset --hard', 'docker volume rm x', 'Remove-Item x -Recurse', 'docker compose down -v']) assert.ok(isDanger(t), t);
for (const t of ['rm a.txt', 'ls -r', 'docker compose down', 'git status', 'echo form']) assert.ok(!isDanger(t), t);
assert.ok(psScript('ls', { cwd: "C:\\it's" }).includes("'C:\\it''s'"));
(async () => {
  if (process.platform === 'win32') return;
  const t = new Terminal(); const run = async (c) => { let o = ''; const r = await t.run(null, c, (x) => { o += x; }); return { ...r, o }; };
  const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "te'rm ")));
  assert.ok(await t.exists(null, 'ls')); assert.ok(await t.exists(null, 'cd')); assert.ok(await t.exists(null, 'll')); assert.ok(!(await t.exists(null, 'hello')));
  assert.strictEqual((await run('whoami')).o.trim(), os.userInfo().username);
  let r = await run(`cd "${T}"`); assert.strictEqual(r.cwd, T); assert.strictEqual(r.o, '');
  assert.strictEqual((await run('pwd')).o, T + '\n'); r = await run('echo Привет > ф.txt; cat ф.txt; ls нет; false'); assert.ok(r.o.includes('Привет')); assert.ok(r.o.includes('нет')); assert.strictEqual(r.code, 1);
  fs.mkdirSync(T + '/v/bin', { recursive: true }); fs.writeFileSync(T + '/v/bin/activate', `export VIRTUAL_ENV="${T}/v"\ndeactivate() { unset VIRTUAL_ENV; }\n`);
  await run('source v/bin/activate'); assert.strictEqual((await run('echo $VIRTUAL_ENV')).o.trim(), T + '/v'); await run('deactivate'); assert.strictEqual((await run('echo x$VIRTUAL_ENV')).o.trim(), 'x');
  assert.strictEqual((await run('exit 3')).code, 3); assert.strictEqual((await run('pwd')).o, T + '\n');
  const s = Date.now(); r = await run('sleep 5 & echo ok'); assert.ok(Date.now() - s < 2000 && r.o.includes('ok'), 'фоновая команда не держит чат');
  setTimeout(() => t.stop(), 300); r = await run('echo a; sleep 20'); assert.ok(r.stopped && r.o.includes('a') && Date.now() - s < 6000);
  console.log('terminal ok');
})().catch((e) => { console.error(e); process.exit(1); });
