// Установка / удаление. Привилегированные части выполняются отдельным процессом с правами администратора.
const { shell } = require('electron');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const APP_NAME = 'Голосовой помощник';
const APP_EXE = 'VoiceAssistant.exe';
const SETUP_EXE = 'VoiceAssistant-Setup.exe';
const REG_KEY = 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VoiceAssistant';
const VERSION = require('../package.json').version;
const LOG = path.join(os.tmpdir(), 'va-install.log');

const destDir = () => path.join(process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files', APP_NAME);
const desktopLnk = () => path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop', APP_NAME + '.lnk');
const startMenuLnk = () =>
  path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs', APP_NAME + '.lnk');
const userDataDir = () => path.join(process.env.APPDATA || '', 'VoiceAssistant');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readInstalledVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(destDir(), 'config.json'), 'utf8')).version || null;
  } catch (_) {
    return null;
  }
}

// Просим уже запущенную программу закрыться (она принимает флаг --quit через single-instance).
async function quitRunningApp(dest) {
  const exe = path.join(dest, APP_EXE);
  if (!fs.existsSync(exe)) return;
  try {
    spawn(exe, ['--quit'], { stdio: 'ignore', windowsHide: true }).unref();
  } catch (_) {}
  await sleep(3000);
}

function makeShortcut(lnk, exe, dest) {
  fs.mkdirSync(path.dirname(lnk), { recursive: true });
  const ok = shell.writeShortcutLink(lnk, 'create', {
    target: exe,
    cwd: dest,
    description: APP_NAME,
    icon: path.join(dest, 'resources', 'app', 'src', 'icon.ico'),
    iconIndex: 0
  });
  if (!ok) throw new Error('Не удалось создать ярлык: ' + lnk);
}

function reg(args) {
  execFileSync('reg.exe', args, { windowsHide: true });
}

async function install() {
  const src = path.dirname(process.execPath);
  const dest = destDir();
  if (path.resolve(src).toLowerCase() === path.resolve(dest).toLowerCase()) throw new Error('Источник и папка установки совпадают');

  await quitRunningApp(dest);
  fs.rmSync(dest, { recursive: true, force: true }); // чистая переустановка; настройки лежат в AppData и не затрагиваются
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: true });

  const appExe = path.join(dest, APP_EXE);
  fs.renameSync(path.join(dest, SETUP_EXE), appExe);
  fs.writeFileSync(
    path.join(dest, 'config.json'),
    JSON.stringify({ version: VERSION, installedAt: new Date().toISOString() }, null, 2)
  );

  makeShortcut(desktopLnk(), appExe, dest);
  makeShortcut(startMenuLnk(), appExe, dest);

  const add = (name, type, value) => reg(['add', REG_KEY, '/v', name, '/t', type, '/d', String(value), '/f']);
  add('DisplayName', 'REG_SZ', APP_NAME);
  add('DisplayVersion', 'REG_SZ', VERSION);
  add('Publisher', 'REG_SZ', APP_NAME);
  add('InstallLocation', 'REG_SZ', dest);
  add('DisplayIcon', 'REG_SZ', path.join(dest, 'resources', 'app', 'src', 'icon.ico'));
  add('UninstallString', 'REG_SZ', `"${appExe}" --uninstall`);
  add('NoModify', 'REG_DWORD', 1);
  add('NoRepair', 'REG_DWORD', 1);
  add('EstimatedSize', 'REG_DWORD', 300000);
}

async function uninstall(purge) {
  const dest = destDir();
  await quitRunningApp(dest);
  fs.rmSync(desktopLnk(), { force: true });
  fs.rmSync(startMenuLnk(), { force: true });
  try { reg(['delete', REG_KEY, '/f']); } catch (_) {}
  if (purge) fs.rmSync(userDataDir(), { recursive: true, force: true });

  // Папку с запущенным удалятором удалить сразу нельзя — отложенно, пока процесс не завершится.
  const d = dest.replace(/'/g, "''");
  const script = `Start-Sleep 3; $d='${d}'; for($i=0;$i -lt 40 -and (Test-Path -LiteralPath $d);$i++){ Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue; Start-Sleep 1 }`;
  spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', script], {
    detached: true, stdio: 'ignore', windowsHide: true
  }).unref();
}

// Запуск самого себя с правами администратора. Коды: 0 — успех, 1223 — отказ в UAC, 2 — ошибка.
function runElevated(args) {
  return new Promise((resolve) => {
    const exe = process.execPath.replace(/'/g, "''");
    const ps = `try { $p = Start-Process -FilePath '${exe}' -ArgumentList '${args}' -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { exit 1223 }`;
    const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true });
    c.on('error', () => resolve(2));
    c.on('close', (code) => resolve(code));
  });
}

function readLog() {
  try { return fs.readFileSync(LOG, 'utf8').trim().split('\n').pop(); } catch (_) { return 'неизвестная ошибка'; }
}
function writeLog(msg) {
  try { fs.writeFileSync(LOG, String(msg)); } catch (_) {}
}

module.exports = {
  APP_EXE, VERSION, destDir, userDataDir, readInstalledVersion,
  install, uninstall, runElevated, readLog, writeLog
};
