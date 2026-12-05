// Полный цикл с настоящим git: репозиторий с метками v1.48.0 / v1.48.1 …; «GitHub» отдаёт список меток,
// package.json метки и архив `git archive` (как codeload.github.com). Установленная 1.48.0 → обновление → запуск main.js → откаты.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path'); const cp = require('child_process');
const SRC_APP = process.argv[2];
const setVer = (dir, v) => { const p = path.join(dir, 'package.json'); const j = JSON.parse(fs.readFileSync(p)); j.version = v; fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n'); };
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
const sh = (c, cwd) => cp.execSync(c, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const BASE = path.join(T, 'ProgramFiles', 'resources', 'app');
fs.mkdirSync(BASE, { recursive: true });
sh(`cp -r "${SRC_APP}/src" "${SRC_APP}/package.json" "${SRC_APP}/node_modules" "${SRC_APP}/avatars" "${BASE}/"`);
setVer(BASE, '1.48.0');
fs.copyFileSync(path.join(__dirname, 'boot-harness.js'), path.join(T, 'boot.js'));
const appData = path.join(T, 'AppData'); const userData = path.join(appData, 'VoiceAssistant');
// «Репозиторий на GitHub»
const REPO = path.join(T, 'repo'); fs.mkdirSync(REPO);
sh(`cp -r "${SRC_APP}/src" "${SRC_APP}/package.json" "${SRC_APP}/avatars" "${REPO}/" && rm -rf "${REPO}/src/models"`);
setVer(REPO, '1.48.0');
fs.writeFileSync(path.join(REPO, '.gitattributes'), 'avatars/** export-ignore\n');
const git = (c) => sh(`git -c user.email=t@t -c user.name=t ${c}`, REPO);
git('init -q -b main'); git('add -A'); git('commit -qm init'); git('branch release');
const publish = (v, change) => { setVer(REPO, v); if (change) change(); git('add -A'); git(`commit -qm v${v}`); git('branch -f release main'); };
const hits = [];
const resp = (buf, status = 200) => ({ ok: status < 400, status, json: async () => JSON.parse(buf), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) });
const fetchImpl = async (url, opts) => {
  hits.push(url); assert.ok(opts.headers['user-agent']);
  let m;
  if ((m = url.match(/^https:\/\/raw\.githubusercontent\.com\/o\/r\/release\/package\.json\?t=\d+$/))) {
    if (global.__noBranch) return resp(Buffer.from('{}'), 404);
    return resp(cp.execSync('git show release:package.json', { cwd: REPO }));
  }
  if (url === 'https://codeload.github.com/o/r/tar.gz/refs/heads/release') {
    if (global.__moveDuring) { global.__moveDuring(); global.__moveDuring = null; }
    const sha = sh('git rev-parse release', REPO).trim();
    return resp(cp.execSync(`git archive --format=tar.gz --prefix=r-${sha.slice(0, 7)}/ release`, { cwd: REPO, maxBuffer: 1 << 28 }));
  }
  return resp(Buffer.from('{}'), 404);
};
const runtime = require(path.join(BASE, 'src', 'runtime.js'));
const { Updater, untar, safeRel } = require(path.join(BASE, 'src', 'updater.js'));
const EV = '33.4.11';
const mk = (rt) => new Updater({ repo: 'o/r', userData, rt, fetchImpl, electronVersion: EV });
const boot = () => JSON.parse(cp.execFileSync(process.execPath, [path.join(T, 'boot.js'), BASE, appData], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop());
(async () => {
  let rt = runtime.pick(userData, EV); assert.strictEqual(rt.version, '1.48.0');
  global.__noBranch = true; assert.match((await mk(rt).check()).text, /пока нет/); global.__noBranch = false;
  assert.strictEqual((await mk(rt).check()).status, 'none', 'в release та же 1.48.0');
  // 1) выпустили 1.48.1
  publish('1.48.1', () => fs.appendFileSync(path.join(REPO, 'src', 'app-mode.js'), '\nglobal.__marker = "1.48.1";\n'));
  let u = mk(rt); let r = await u.check(); assert.strictEqual(r.status, 'available'); assert.strictEqual(r.latest, '1.48.1');
  await u.install(r); assert.strictEqual(u.last.status, 'ready');
  const dir = path.join(userData, 'updates', '1.48.1');
  assert.ok(fs.existsSync(path.join(dir, 'src', 'app-mode.js'))); assert.ok(!fs.existsSync(path.join(dir, 'avatars')), 'аватары не скачиваются');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'))).electron, '33');
  assert.strictEqual((await u.check()).status, 'ready');
  // 2) запуск main.js из «Program Files» берёт 1.48.1
  const b = boot();
  assert.strictEqual(b.loaded, path.join(dir, 'src', 'app-mode.js')); assert.strictEqual(b.marker, '1.48.1'); assert.strictEqual(b.version, '1.48.1');
  assert.ok(b.nodePath.includes(path.join(BASE, 'node_modules'))); assert.ok(b.wsLoaded, 'библиотеки доступны: ' + b.wsErr);
  assert.strictEqual(b.avatars, path.join(BASE, 'avatars')); assert.strictEqual(b.voskModels, path.join(BASE, 'src', 'models'));
  // 3) без подтверждения: 2-й запуск ещё 1.48.1, 3-й — откат
  rt = runtime.pick(userData, EV); assert.strictEqual(rt.version, '1.48.1'); assert.strictEqual((await mk(rt).check()).status, 'none');
  rt = runtime.pick(userData, EV); assert.strictEqual(rt.updated, false); assert.strictEqual((await mk(rt).check()).status, 'bad');
  // 4) 1.48.2 — ставится, подтверждается, держится, старые папки чистятся
  publish('1.48.2'); u = mk(rt); r = await u.check(); await u.install(r);
  assert.strictEqual(runtime.pick(userData, EV).version, '1.48.2'); runtime.confirm(userData, '1.48.2');
  for (let i = 0; i < 4; i++) assert.strictEqual(runtime.pick(userData, EV).version, '1.48.2');
  assert.ok(!fs.existsSync(path.join(userData, 'updates', '1.48.1')));
  rt = runtime.pick(userData, EV);
  // 5) несовместимые: новая библиотека / другой Electron
  publish('1.49.0', () => { const p = path.join(REPO, 'package.json'); const j = JSON.parse(fs.readFileSync(p)); j.dependencies.newlib = '^1.0.0'; fs.writeFileSync(p, JSON.stringify(j, null, 2)); });
  r = await mk(rt).check(); assert.strictEqual(r.status, 'incompatible'); assert.match(r.text, /библиотеки/);
  publish('1.50.0', () => { const p = path.join(REPO, 'package.json'); const j = JSON.parse(fs.readFileSync(p)); delete j.dependencies.newlib; j.devDependencies.electron = '34.0.0'; fs.writeFileSync(p, JSON.stringify(j, null, 2)); });
  assert.match((await mk(rt).check()).text, /Electron 34/);
  // вернуть совместимость для дальнейшего
  publish('1.50.1', () => { const p = path.join(REPO, 'package.json'); const j = JSON.parse(fs.readFileSync(p)); j.devDependencies.electron = '33.4.11'; fs.writeFileSync(p, JSON.stringify(j, null, 2)); });
  // 6) ветку обновили во время скачивания — не ставим полуготовое
  r = await mk(rt).check(); assert.strictEqual(r.latest, '1.50.1');
  global.__moveDuring = () => publish('1.50.9');
  await assert.rejects(mk(rt).install(r), /сменилась во время скачивания/);
  // откатить ветку на 1.50.1 нельзя (версии только растут) — дальше просто 1.50.9 считается текущей выпущенной
  // 8) битая версия падает при загрузке → main.js помечает её и перезапускается
  publish('1.50.10', () => fs.writeFileSync(path.join(REPO, 'src', 'app-mode.js'), 'throw new Error("boom")'));
  u = mk(rt); r = await u.check(); assert.strictEqual(r.latest, '1.50.10'); await u.install(r);
  const b2 = boot(); assert.ok(b2.relaunched); assert.ok(runtime.loadState(userData).bad.includes('1.50.10'));
  assert.strictEqual(runtime.pick(userData, EV).version, '1.48.2', 'вернулись к последней рабочей');
  // 9) поставили полный установщик новее — скачанная не используется
  setVer(BASE, '1.51.0'); assert.strictEqual(runtime.pick(userData, EV).updated, false); setVer(BASE, '1.48.0');
  // 10) распаковка: ../ не пишется; длинные имена (pax) читаются
  const LONG = 'src/' + 'd'.repeat(120) + '/x.txt';
  fs.mkdirSync(path.join(REPO, path.dirname(LONG)), { recursive: true }); fs.writeFileSync(path.join(REPO, LONG), 'long');
  git('add -A'); git('commit -qm long');
  const files = untar(require('zlib').gunzipSync(cp.execSync('git archive --format=tar.gz --prefix=p/ HEAD', { cwd: REPO, maxBuffer: 1 << 28 })));
  assert.strictEqual(files.find((f) => f.name === 'p/' + LONG).data.toString(), 'long');
  assert.strictEqual(safeRel('../evil'), null); assert.strictEqual(safeRel('/etc/x'), 'etc/x'); assert.strictEqual(safeRel('C:\\x'), null);
  console.log('Цикл обновления (ветка release): все проверки прошли. Запросов к «GitHub»: ' + hits.length);
})().catch((e) => { console.error(e); process.exit(1); });
