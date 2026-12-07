// Linux: запуск программ по «виндовым» именам, автозапуск, окна через wmctrl (подменный wmctrl в PATH).
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path'); const cp = require('child_process');
const APP = process.argv[2];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lin-'));
const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin);
const log = path.join(tmp, 'log.txt');
const exe = (name, body) => { const f = path.join(bin, name); fs.writeFileSync(f, '#!/bin/sh\n' + body + '\n'); fs.chmodSync(f, 0o755); };
exe('gnome-calculator', `echo calc "$@" >> ${log}`);
exe('libreoffice', `echo lo "$@" >> ${log}`);
// живой процесс, чей pid покажет wmctrl
const victim = cp.spawn('sleep', ['30'], { detached: true, stdio: 'ignore' }); victim.unref();
exe('wmctrl', `if [ "$1" = "-lpx" ]; then
  [ -f ${tmp}/closed ] || echo "0x01 0 ${victim.pid} gnome-calculator.Gnome-calculator host Калькулятор"
  echo "0x02 0 ${process.pid} nautilus.Nautilus host Загрузки"
  echo "0x03 -1 1 gnome-shell.Gnome-shell host панель"
elif [ "$1" = "-ic" ]; then echo close "$2" >> ${log}; [ "$2" = "0x01" ] && touch ${tmp}/closed; fi`);
process.env.PATH = bin + ':' + process.env.PATH;
process.env.HOME = tmp;

const P = require(APP + '/src/platform-linux.js');
const W = require(APP + '/src/winctl-linux.js');
const shell = { openPath: async () => '' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  assert.match(await P.openApp('calc', shell), /gnome-calculator/);
  assert.match(await P.openApp('winword', shell), /libreoffice --writer/);
  await assert.rejects(P.openApp('notepad', shell), /установите одну из них/);
  await assert.rejects(P.openApp('nosuchprog', shell), /не найдена/);
  await wait(300);
  assert.match(fs.readFileSync(log, 'utf8'), /calc\s*\nlo --writer/);
  assert.ok(P.procNames('chrome').includes('chromium'));

  // автозапуск
  assert.ok(!P.autostartEnabled());
  P.setAutostart(true);
  assert.match(fs.readFileSync(path.join(tmp, '.config/autostart/voice-assistant.desktop'), 'utf8'), /Exec=".*" --hidden/);
  assert.ok(P.autostartEnabled());
  P.setAutostart(false); assert.ok(!P.autostartEnabled());

  // окна
  const o = await W.listOpen();
  assert.deepStrictEqual(o.apps.map((a) => a.pid), [victim.pid]);
  assert.deepStrictEqual(o.folders.map((f) => f.title), ['Загрузки']);
  assert.match(await W.closeApp({ name: 'calculatorapp' }), /^Закрыто/);
  assert.match(fs.readFileSync(log, 'utf8'), /close 0x01/);
  await assert.rejects(W.closeApp({ name: 'firefox' }), /Не нашла открытую программу/);
  assert.match(await W.closeFolders({ all: true }), /Закрыто окон файлового менеджера: 1 \(Загрузки\)/);
  await assert.rejects(W.closeFolders({ title: 'Документы' }), /Такая папка не открыта/);
  try { process.kill(victim.pid); } catch (_) {}
  console.log('linux: ok');
})().catch((e) => { console.error(e); process.exit(1); });
