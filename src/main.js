// Точка входа. Один и тот же набор файлов работает в нескольких режимах:
//   VoiceAssistant-Setup.exe         -> установщик
//   VoiceAssistant.exe               -> программа (трей)
//   VoiceAssistant.exe --uninstall   -> удаление
//   --do-install / --do-uninstall    -> внутренние процессы с правами администратора
const { app } = require('electron');
const os = require('os');
const path = require('path');

const has = (f) => process.argv.includes(f);
const exe = path.basename(process.execPath).toLowerCase();

let mode = 'app';
if (has('--do-install')) mode = 'do-install';
else if (has('--do-uninstall')) mode = 'do-uninstall';
else if (has('--uninstall')) mode = 'uninstall';
else if (exe.includes('setup')) mode = 'setup';

if (mode === 'app') {
  // Обновления лежат в папке пользователя (см. runtime.js): берём самую свежую рабочую версию кода.
  const runtime = require('./runtime');
  const userData = path.join(app.getPath('appData'), 'VoiceAssistant');
  let rt = runtime.pick(userData);
  if (rt.updated) {
    // Библиотеки (node_modules) — из установленной программы: скачанная версия их не содержит.
    const Module = require('module');
    process.env.NODE_PATH = [path.join(rt.baseApp, 'node_modules'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
    Module._initPaths();
    app.getVersion = () => rt.version;
  }
  global.__vaRuntime = rt;
  let appMode;
  try {
    appMode = require(path.join(rt.src, 'app-mode.js'));
  } catch (e) {
    if (!rt.updated) throw e;
    // Скачанная версия не загрузилась — отключаем её и перезапускаемся на установленной.
    console.error('update ' + rt.version + ' failed to load: ' + (e && e.stack));
    runtime.markBad(userData, rt.version);
    app.relaunch();
    app.exit(0);
  }
  if (appMode) appMode.start();
} else {
  app.setPath('userData', path.join(os.tmpdir(), 'va-installer')); // не пересекаемся с профилем программы
  require('./setup-mode').start(mode);
}
