// Выбор браузера для ссылок. Ищем установленные браузеры по стандартным путям Windows;
// 'default' — браузер Windows по умолчанию (shell.openExternal); 'custom' — свой путь к .exe.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const env = (k) => process.env[k] || '';
const PF = () => [env('ProgramFiles'), env('ProgramFiles(x86)'), env('ProgramW6432')].filter(Boolean);
const LAD = () => env('LOCALAPPDATA');

// id → название, варианты пути, слова, по которым узнаём браузер в голосовой команде
const KNOWN = [
  { id: 'chrome', name: 'Google Chrome', words: ['chrome', 'хром', 'гугл'], paths: () => [...PF().map((p) => path.join(p, 'Google/Chrome/Application/chrome.exe')), path.join(LAD(), 'Google/Chrome/Application/chrome.exe')] },
  { id: 'edge', name: 'Microsoft Edge', words: ['edge', 'эдж', 'едж', 'майкрософт'], paths: () => PF().map((p) => path.join(p, 'Microsoft/Edge/Application/msedge.exe')) },
  { id: 'firefox', name: 'Firefox', words: ['firefox', 'фаерфокс', 'файрфокс', 'мозил', 'mozilla'], paths: () => [...PF().map((p) => path.join(p, 'Mozilla Firefox/firefox.exe')), path.join(LAD(), 'Mozilla Firefox/firefox.exe')] },
  { id: 'operagx', name: 'Opera GX', words: ['gx', 'джи икс', 'джиикс'], paths: () => [path.join(LAD(), 'Programs/Opera GX/opera.exe'), path.join(LAD(), 'Programs/Opera GX/launcher.exe')] },
  { id: 'opera', name: 'Opera', words: ['opera', 'опер'], paths: () => [path.join(LAD(), 'Programs/Opera/opera.exe'), path.join(LAD(), 'Programs/Opera/launcher.exe'), ...PF().map((p) => path.join(p, 'Opera/opera.exe'))] },
  { id: 'brave', name: 'Brave', words: ['brave', 'брейв', 'брэйв'], paths: () => [...PF().map((p) => path.join(p, 'BraveSoftware/Brave-Browser/Application/brave.exe')), path.join(LAD(), 'BraveSoftware/Brave-Browser/Application/brave.exe')] },
  { id: 'vivaldi', name: 'Vivaldi', words: ['vivaldi', 'вивальд'], paths: () => [path.join(LAD(), 'Vivaldi/Application/vivaldi.exe'), ...PF().map((p) => path.join(p, 'Vivaldi/Application/vivaldi.exe'))] },
  { id: 'yandex', name: 'Яндекс Браузер', words: ['yandex', 'яндекс'], paths: () => [path.join(LAD(), 'Yandex/YandexBrowser/Application/browser.exe'), ...PF().map((p) => path.join(p, 'Yandex/YandexBrowser/Application/browser.exe'))] }
];

const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; } };

let cache = null;
// Установленные браузеры: [{ id, name, path }]
function detect(force = false) {
  if (cache && !force) return cache;
  cache = [];
  if (process.platform === 'win32') {
    for (const b of KNOWN) {
      const p = b.paths().find(exists);
      if (p) cache.push({ id: b.id, name: b.name, path: p });
    }
  }
  if (process.platform === 'linux') {
    const { browserPath } = require('./platform-linux');
    for (const b of KNOWN) {
      const p = browserPath(b.id);
      if (p) cache.push({ id: b.id, name: b.name, path: p });
    }
  }
  return cache;
}

// Браузер по слову из голосовой команды («хром», «в опере»). null — не понял.
function fromWord(word) {
  const w = String(word || '').toLowerCase().replace(/ё/g, 'е').trim();
  if (!w) return null;
  if (/умолчани|default|системн|обычн/.test(w)) return 'default';
  for (const b of KNOWN) if (b.id === w || b.words.some((x) => w.includes(x))) return b.id;
  return null;
}

// Открыть ссылку. choice: { browser: 'default'|'custom'|id, customPath }; override — id на один раз.
// Возвращает название браузера. shell — electron.shell (для 'default').
async function open(url, choice = {}, shell, override) {
  const u = String(url || '');
  if (!/^https?:\/\//i.test(u)) { await shell.openExternal(u); return 'по умолчанию'; } // spotify:, tg:// — в своё приложение
  let id = override ? fromWord(override) || override : choice.browser || 'default';
  let exe = null;
  let name = 'браузер по умолчанию';
  if (id === 'custom') {
    if (exists(choice.customPath)) { exe = choice.customPath; name = path.basename(exe, '.exe'); }
  } else if (id !== 'default') {
    const b = detect().find((x) => x.id === id) || detect(true).find((x) => x.id === id);
    if (b) { exe = b.path; name = b.name; } else if (override) {
      const known = KNOWN.find((k) => k.id === id);
      throw new Error(`${known ? known.name : override} не найден на компьютере. Установлены: ${detect().map((x) => x.name).join(', ') || 'только браузер по умолчанию'}.`);
    }
  }
  if (!exe) { await shell.openExternal(u); return name; }
  await new Promise((resolve, reject) => {
    const p = spawn(exe, [u], { detached: true, stdio: 'ignore', windowsHide: false });
    p.once('error', reject);
    p.once('spawn', resolve);
    p.unref();
  });
  return name;
}

module.exports = { detect, open, fromWord, KNOWN };
