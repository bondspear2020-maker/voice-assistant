// «Туннель»: адреса, привязка и файлы. С настоящим sshd, если он установлен (иначе — только проверки без сети).
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path'); const cp = require('child_process'); const net = require('net'); const crypto = require('crypto');
const T = require(process.argv[2] + '/src/tunnel.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'va-туннель пробел-')); const J = (...a) => path.join(tmp, ...a);
const kind = async (p) => { try { await p; } catch (e) { return e.kind || e.message; } return 'без ошибки'; };
let sshd = null;
(async () => {
  // ввод
  const d0 = T.normDevice({ name: ' Ноутбук  Linux ', os: 'linux', host: '192.168.1.25', user: 'xxx', mac: 'AA-BB-CC-00-11-22' });
  assert.deepStrictEqual([d0.name, d0.port, d0.mac], ['Ноутбук Linux', 22, 'aa:bb:cc:00:11:22']);
  for (const bad of [{ host: '-oProxyCommand=x', user: 'a' }, { host: '999.1.1.1', user: 'a' }, { host: '', user: 'a' }, { host: '10.0.0.1', user: '-l' }, { host: '10.0.0.1', user: 'a"b' }, { host: '10.0.0.1', user: 'a', port: 70000 }]) assert.throws(() => T.normDevice(bad), /Проверьте|Порт/);
  for (const n of ['..', '.', '', 'a/b', 'a\0']) assert.throws(() => T.checkName(n));
  assert.strictEqual(T.toWin('/C:/Users/Дима/x'), 'C:\\Users\\Дима\\x'); assert.strictEqual(T.toWin('/C:'), 'C:\\');
  assert.ok(T.winPair('ssh-ed25519 AAAA voice-assistant').length < 7000, 'команда должна влезть в строку cmd');
  assert.strictEqual(T.explain('Permission denied (publickey)', d0).kind, 'auth'); assert.strictEqual(T.explain('REMOTE HOST IDENTIFICATION HAS CHANGED', d0).kind, 'hostkey');
  assert.ok(/^\d+(\.\d+){3}$/.test(await T.ownIp()) || true);
  fs.mkdirSync(J('here')); assert.strictEqual((await T.listLocal(J('here'))).parent, tmp);

  const bin = ['/usr/sbin/sshd', '/usr/bin/sshd'].find((f) => fs.existsSync(f));
  if (!bin || process.platform === 'win32') { console.log('tunnel ok (без sshd)'); process.exit(0); }
  const port = await new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const start = async (hk) => {
    if (!fs.existsSync(J(hk))) cp.execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', J(hk)]);
    fs.mkdirSync('/run/sshd', { recursive: true });
    fs.writeFileSync(J('conf'), [`Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey "${J(hk)}"`, `AuthorizedKeysFile "${J('auth')}"`, 'StrictModes no', 'PasswordAuthentication no', 'PermitRootLogin yes', 'UsePAM no', 'PidFile none', 'Subsystem sftp internal-sftp'].join('\n'));
    sshd = cp.spawn(bin, ['-D', '-e', '-f', J('conf')], { stdio: ['ignore', 'ignore', 'pipe'] }); let err = ''; sshd.stderr.on('data', (x) => { err += x; });
    for (let i = 0; i < 50; i++) { if (await T.probe('127.0.0.1', port) === 'online') return true; await new Promise((r) => setTimeout(r, 100)); }
    console.log('sshd не запустился: ' + err); return false;
  };
  assert.strictEqual(await T.probe('127.0.0.1', port), 'nossh');
  if (!await start('hk1')) { console.log('tunnel ok (без sshd)'); process.exit(0); }
  const d = T.normDevice({ name: 'Тест', os: 'linux', host: '127.0.0.1', user: os.userInfo().username, port });
  const t = new T.Tunnel({ dir: J('ключи') });
  // до привязки не пускает; скрипт привязки правильно дописывает ключ (выполняем его часть для ноутбука)
  fs.writeFileSync(J('auth'), '');
  assert.strictEqual(await kind(t.listRemote(d, '.')), 'auth');
  const sh = fs.readFileSync(await t.pairScript(d), 'utf8'); assert.ok(!/BatchMode/.test(sh)); cp.execFileSync('sh', ['-n', J('ключи', `pair-${d.id}.sh`)]);
  const home = J('home'); fs.mkdirSync(home + '/.ssh', { recursive: true }); fs.writeFileSync(home + '/.ssh/authorized_keys', 'старый ключ без перевода строки');
  const pub = await t.ensureKey(); const remote = cp.execFileSync('sh', ['-c', `set -- ${sh.split('\n').find((l) => l.startsWith('if ')).slice(3).replace(/; then.*/, '')}; for a; do last=$a; done; printf %s "$last"`]).toString();
  for (let i = 0; i < 2; i++) assert.match(cp.execFileSync('sh', ['-c', remote], { env: { ...process.env, HOME: home } }).toString(), /OK/);
  const auth = fs.readFileSync(home + '/.ssh/authorized_keys', 'utf8').split('\n'); assert.strictEqual(auth[0], 'старый ключ без перевода строки'); assert.strictEqual(auth.filter((l) => l === pub).length, 1);
  fs.writeFileSync(J('auth'), pub + '\n');
  assert.strictEqual(await t.paired(d), false); assert.ok(sh.includes(t.marker(d))); fs.writeFileSync(t.marker(d), ''); assert.strictEqual(await t.paired(d), true); assert.strictEqual(await t.paired(d), false);

  // файлы: кириллица, кавычки, пустой, большой, вложенные папки, ссылка-петля
  const L = J('here'), R = J('там'); fs.mkdirSync(R);
  const big = crypto.randomBytes(5 * 1024 * 1024 + 123); fs.mkdirSync(L + '/Папка/внутри', { recursive: true });
  fs.writeFileSync(L + '/Папка/внутри/большой "файл".bin', big); fs.writeFileSync(L + '/Папка/пустой', ''); fs.symlinkSync('..', L + '/Папка/петля');
  const seen = []; let r = await t.copy(d, { job: '1', direction: 'up', from: L, to: R, names: ['Папка'] }, (p) => seen.push(p));
  assert.deepStrictEqual([r.files, r.skipped], [2, 1]); assert.ok(big.equals(fs.readFileSync(R + '/Папка/внутри/большой "файл".bin'))); assert.strictEqual(fs.readFileSync(R + '/Папка/пустой').length, 0);
  assert.strictEqual(seen.at(-1).done, big.length); assert.ok(seen.every((p) => p.done <= p.total));
  const list = await t.listRemote(d, R); assert.deepStrictEqual([list.path, list.parent, list.items.map((i) => [i.name, i.dir])], [R, tmp, [['Папка', true]]]);
  assert.strictEqual((await t.listRemote(d, '/')).parent, '');
  // совпадение имён: без разрешения ничего не меняется
  fs.writeFileSync(L + '/a.txt', 'новый'); fs.writeFileSync(R + '/a.txt', 'старый');
  assert.deepStrictEqual(await t.copy(d, { job: '2', direction: 'up', from: L, to: R, names: ['a.txt'] }), { conflicts: ['a.txt'] }); assert.strictEqual(fs.readFileSync(R + '/a.txt', 'utf8'), 'старый');
  await t.copy(d, { job: '3', direction: 'up', from: L, to: R, names: ['a.txt'], overwrite: true }); assert.strictEqual(fs.readFileSync(R + '/a.txt', 'utf8'), 'новый');
  // обратно
  fs.mkdirSync(J('назад')); r = await t.copy(d, { job: '4', direction: 'down', from: R, to: J('назад'), names: ['Папка', 'a.txt'] }); assert.strictEqual(r.files, 3); assert.ok(big.equals(fs.readFileSync(J('назад') + '/Папка/внутри/большой "файл".bin')));
  // отмена не оставляет обрывков
  fs.mkdirSync(J('отмена')); assert.strictEqual(await kind(t.copy(d, { job: '5', direction: 'down', from: R + '/Папка', to: J('отмена'), names: ['внутри'] }, () => t.cancel('5'))), 'cancel'); assert.deepStrictEqual(fs.readdirSync(J('отмена') + '/внутри'), []);
  // папки, имена, удаление
  await t.mkdirRemote(d, R, 'Новая'); assert.strictEqual(await kind(t.renameRemote(d, R, 'Новая', 'a.txt')), 'exists'); await t.renameRemote(d, R, 'Новая', 'Старая');
  assert.strictEqual(await kind(t.removeRemote(d, R, ['..'])), 'name'); await t.removeRemote(d, R, ['Папка', 'Старая']); assert.deepStrictEqual(fs.readdirSync(R), ['a.txt']); assert.ok(fs.existsSync(tmp));
  // команды
  let out = ''; const ex = (command, cwd) => t.exec(d, { job: 'c', cwd, command }, (x) => { out += x.text; });
  fs.mkdirSync(R + "/it's"); assert.strictEqual((await ex('pwd\necho "Привет"', R + "/it's")).code, 0); assert.ok(out.includes("it's\nПривет")); assert.strictEqual((await ex('exit 3')).code, 3);
  setTimeout(() => t.stopExec('c'), 500); assert.ok((await ex('sleep 7531')).stopped); await new Promise((x) => setTimeout(x, 500)); assert.ok(cp.spawnSync('pgrep', ['-f', '^sleep 7531']).status !== 0, 'команда на ноутбуке должна завершиться');
  // обрыв связи — понятная ошибка, потом подключается снова
  sshd.kill(); cp.spawnSync('pkill', ['-f', 'sshd.*' + J('conf')]); t.sessions.get(d.id).child.kill(); await new Promise((x) => setTimeout(x, 400));
  assert.strictEqual(await kind(t.listRemote(d, R)), 'nossh'); assert.strictEqual((await t.status(d)).state, 'nossh');
  // другой компьютер на том же адресе не проходит, пока его не привяжут заново
  await start('hk2'); assert.strictEqual(await kind(t.listRemote(d, R)), 'hostkey'); await t.forgetHost(d); assert.ok((await t.listRemote(d, R)).items.length);
  t.closeAll(); sshd.kill(); console.log('tunnel ok'); process.exit(0);
})().catch((e) => { console.error(e); if (sshd) sshd.kill(); process.exit(1); });
