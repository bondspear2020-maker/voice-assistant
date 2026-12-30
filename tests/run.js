#!/usr/bin/env node
// Все проверки программы: node tests/run.js   (из корня репозитория)
// Electron не нужен: его заменяет заглушка. Библиотеки (node_modules) ставятся сами при первом запуске.
'use strict';
const cp = require('child_process'); const fs = require('fs'); const path = require('path');
const APP = path.join(__dirname, '..');
const run = (cmd, args, opts = {}) => { const r = cp.spawnSync(cmd, args, { cwd: APP, encoding: 'utf8', ...opts }); return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || '') }; };
let failed = 0;
const step = (name, fn) => { const r = fn(); console.log((r.ok ? '✓ ' : '✗ ') + name + (r.ok ? '' : '\n' + r.out.split('\n').slice(-25).join('\n'))); if (!r.ok) failed++; };
if (!fs.existsSync(path.join(APP, 'node_modules', 'ws'))) {
  console.log('… ставлю библиотеки (npm install --omit=dev)');
  const r = run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts'], { env: { ...process.env } });
  if (!r.ok) { console.log(r.out); process.exit(1); }
}
// 1) синтаксис всех файлов и скрипта страницы
step('синтаксис src/**/*.js', () => {
  const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!['vendor', 'models', 'avatar-packs'].includes(e.name)) walk(p); } else if (p.endsWith('.js')) files.push(p); } };
  walk(path.join(APP, 'src'));
  for (const f of files) { const r = run(process.execPath, ['--check', f]); if (!r.ok) return { ok: false, out: f + '\n' + r.out }; }
  return { ok: true };
});
step('синтаксис скрипта index.html', () => {
  const html = fs.readFileSync(path.join(APP, 'src', 'index.html'), 'utf8');
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  const tmp = path.join(require('os').tmpdir(), 'va-ui-check.js'); fs.writeFileSync(tmp, m ? m[1] : '');
  return run(process.execPath, ['--check', tmp]);
});
step('журнал версий и package.json', () => {
  try {
    const pkg = require(path.join(APP, 'package.json')); const log = require(path.join(APP, 'src', 'changelog.js'));
    if (log[0].version !== pkg.version) return { ok: false, out: `первая запись changelog (${log[0].version}) ≠ версии package.json (${pkg.version})` };
    if (!log[0].speech) return { ok: false, out: 'у новой версии в changelog нет поля speech (фраза для голоса)' };
    return { ok: true };
  } catch (e) { return { ok: false, out: e.stack }; }
});
// 2) загрузка основного процесса с заглушкой Electron
step('основной процесс загружается', () => run(process.execPath, [path.join(__dirname, 'smoke.js'), APP]));
// 3) модульные тесты и полный цикл обновления
for (const t of ['scene.test.js', 'watch.test.js', 'watch-tool.test.js', 'dev.test.js', 'intents.test.js', 'reminders.test.js', 'llm.test.js', 'cache.test.js', 'cliq.test.js', 'telegram.test.js', 'invoice.test.js', 'sport.test.js', 'dorama.test.js', 'trailer.test.js', 'career.test.js', 'evening.test.js', 'interview.test.js', 'schedule.test.js', 'tunnel.test.js', 'terminal.test.js', 'archive.test.js', 'applications.test.js', 'mock-interview.test.js', 'android-jobs.test.js', ...(process.platform === 'win32' ? [] : ['linux.test.js']), 'update.e2e.js']) {
  step(t, () => run(process.execPath, [path.join(__dirname, t), t === 'watch.test.js' ? path.join(APP, 'src', 'watch.js') : APP], { timeout: 300000 }));
}
console.log(failed ? `\nНе прошло проверок: ${failed}` : '\nВсе проверки прошли.');
process.exit(failed ? 1 : 0);
