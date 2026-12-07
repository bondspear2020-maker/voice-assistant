'use strict';
// Linux: то, что в Windows делают PowerShell, explorer.exe и реестр.
//  - запуск программ по «виндовым» именам (notepad, calc, chrome…) — первой найденной из списка замен;
//  - автозапуск — файл ~/.config/autostart/voice-assistant.desktop;
//  - браузеры — по командам в PATH.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// Имя программы (как его знают Claude и обработчик) → чем запустить на Linux и как называется её процесс.
const APPS = {
  notepad: { run: ['gnome-text-editor', 'gedit', 'xed', 'kate', 'mousepad', 'pluma', 'featherpad', 'kwrite'], label: 'Текстовый редактор' },
  calc: { run: ['gnome-calculator', 'kcalc', 'galculator', 'mate-calc', 'qalculate-gtk'], label: 'Калькулятор' },
  calculatorapp: { run: ['gnome-calculator', 'kcalc', 'galculator', 'mate-calc', 'qalculate-gtk'] },
  chrome: { run: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'], proc: ['chrome', 'chromium', 'chromium-browser'] },
  firefox: { run: ['firefox', 'firefox-esr'], proc: ['firefox', 'firefox-esr', 'firefox-bin'] },
  msedge: { run: ['microsoft-edge', 'microsoft-edge-stable'], proc: ['msedge', 'microsoft-edge'] },
  telegram: { run: ['telegram-desktop', 'Telegram', 'telegram'], proc: ['telegram-desktop', 'telegram', 'Telegram'] },
  mspaint: { run: ['pinta', 'kolourpaint', 'drawing', 'gimp'] },
  winword: { run: [['libreoffice', '--writer'], ['soffice', '--writer']], proc: ['soffice.bin', 'soffice', 'libreoffice'] },
  excel: { run: [['libreoffice', '--calc'], ['soffice', '--calc']], proc: ['soffice.bin', 'soffice', 'libreoffice'] },
  taskmgr: { run: ['gnome-system-monitor', 'plasma-systemmonitor', 'ksysguard', 'xfce4-taskmanager', 'mate-system-monitor', 'lxtask'] },
  control: { run: ['gnome-control-center', 'systemsettings', 'cinnamon-settings', 'xfce4-settings-manager', 'mate-control-center', 'lxqt-config'] },
  phpstorm64: { run: ['phpstorm', 'phpstorm.sh'], proc: ['phpstorm', 'phpstorm.sh', 'java'] },
  explorer: { run: [['xdg-open', os.homedir()]] }
};
// Файловые менеджеры — это «Проводник» на Linux.
const FILE_MANAGERS = ['nautilus', 'org.gnome.nautilus', 'nemo', 'thunar', 'dolphin', 'caja', 'pcmanfm', 'pcmanfm-qt', 'konqueror', 'files'];

function which(cmd) {
  if (!cmd) return null;
  if (cmd.includes('/')) return fs.existsSync(cmd) ? cmd : null;
  for (const dir of String(process.env.PATH || '/usr/local/bin:/usr/bin:/bin:/snap/bin').split(':').concat(['/snap/bin', '/var/lib/flatpak/exports/bin', path.join(os.homedir(), '.local/bin')])) {
    const p = path.join(dir, cmd);
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch (_) {}
  }
  return null;
}

function launch(file, args = []) {
  const child = spawn(file, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

// Запустить программу по имени («notepad», «firefox», «gimp») или открыть путь. → текст результата
async function openApp(target, shell) {
  const t = String(target || '').trim();
  const known = APPS[t.toLowerCase().replace(/\.exe$/, '')];
  if (known) {
    for (const c of known.run) {
      const [cmd, ...args] = Array.isArray(c) ? c : [c];
      const p = which(cmd);
      if (p) { launch(p, args); return `Запущено: ${path.basename(p)}${args.length ? ' ' + args.join(' ') : ''}`; }
    }
    throw new Error(`Не нашла программу для «${t}». Подходящие: ${known.run.map((c) => (Array.isArray(c) ? c[0] : c)).join(', ')} — установите одну из них.`);
  }
  const p = which(t) || which(t.toLowerCase());
  if (p) { launch(p); return `Запущено: ${path.basename(p)}`; }
  if (fs.existsSync(t)) {
    const err = await shell.openPath(t);
    if (err) throw new Error(err);
    return `Открыто: ${t}`;
  }
  throw new Error(`Программа «${t}» не найдена.`);
}

// Имена процессов, под которыми живёт программа (для закрытия).
function procNames(name) {
  const k = String(name || '').toLowerCase().replace(/\.exe$/, '');
  const a = APPS[k];
  if (!a) return [k];
  return [...new Set([k, ...(a.proc || []), ...a.run.map((c) => path.basename(Array.isArray(c) ? c[0] : c))])];
}

// ---------- автозапуск ----------
const AUTOSTART = () => path.join(os.homedir(), '.config', 'autostart', 'voice-assistant.desktop');
function execPath() { return process.env.APPIMAGE || process.execPath; }
function autostartEnabled() { try { return fs.readFileSync(AUTOSTART(), 'utf8').includes('Exec='); } catch (_) { return false; } }
function setAutostart(on) {
  const f = AUTOSTART();
  if (!on) { try { fs.unlinkSync(f); } catch (_) {} return; }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, [
    '[Desktop Entry]', 'Type=Application', 'Name=Голосовой помощник', `Exec="${execPath()}" --hidden`,
    'Icon=voice-assistant', 'X-GNOME-Autostart-enabled=true', 'Terminal=false', ''
  ].join('\n'));
}

// ---------- браузеры ----------
const BROWSERS = {
  chrome: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'],
  edge: ['microsoft-edge', 'microsoft-edge-stable'],
  firefox: ['firefox', 'firefox-esr'],
  opera: ['opera'],
  operagx: [],
  brave: ['brave-browser', 'brave'],
  vivaldi: ['vivaldi', 'vivaldi-stable'],
  yandex: ['yandex-browser', 'yandex-browser-stable']
};
function browserPath(id) { for (const c of BROWSERS[id] || []) { const p = which(c); if (p) return p; } return null; }

module.exports = { APPS, FILE_MANAGERS, which, openApp, procNames, autostartEnabled, setAutostart, browserPath, launch };
