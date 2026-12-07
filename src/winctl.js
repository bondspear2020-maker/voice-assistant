// Управление окнами Windows через PowerShell: список открытых программ и папок, закрытие.
// Параметры передаются в скрипт как base64-JSON, а сам скрипт — через -EncodedCommand,
// поэтому никакие имена/пути не попадают в командную строку как код.
// Скрипты совместимы с Windows PowerShell 5.1 (он есть в любой Windows 10/11).
const { spawn } = require('child_process');

const PS_EXE = process.env.VA_PS || 'powershell.exe';

// Эти процессы закрывать нельзя: без них ломается Windows или сама программа.
const PROTECTED = new Set([
  'explorer', 'system', 'idle', 'csrss', 'winlogon', 'wininit', 'services', 'lsass', 'smss', 'svchost', 'dwm',
  'fontdrvhost', 'sihost', 'ctfmon', 'taskhostw', 'searchhost', 'searchapp', 'startmenuexperiencehost',
  'shellexperiencehost', 'textinputhost', 'runtimebroker', 'applicationframehost', 'securityhealthsystray',
  'voiceassistant', 'voiceassistant-setup', 'powershell', 'pwsh', 'conhost'
]);

const PRELUDE = `$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
function Out-Json($o) { [Console]::Out.Write(($o | ConvertTo-Json -Depth 4 -Compress)) }
`;

function runPs(script, args = {}, timeoutMs = 20000) {
  if (process.platform !== 'win32' && !process.env.VA_PS) {
    return Promise.reject(new Error('Управление окнами работает только в Windows.'));
  }
  const argB64 = Buffer.from(JSON.stringify(args), 'utf8').toString('base64');
  const full = `${PRELUDE}$A = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${argB64}')) | ConvertFrom-Json\n${script}`;
  const encoded = Buffer.from(full, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const c = spawn(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      windowsHide: true
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { c.kill(); reject(new Error('PowerShell не ответил вовремя.')); }, timeoutMs);
    c.stdout.on('data', (d) => (out += d.toString('utf8')));
    c.stderr.on('data', (d) => (err += d.toString('utf8')));
    c.on('error', (e) => { clearTimeout(timer); reject(new Error('Не удалось запустить PowerShell: ' + e.message)); });
    c.on('close', () => {
      clearTimeout(timer);
      const text = out.trim();
      if (!text) return reject(new Error('PowerShell не вернул результат.' + (err ? ' ' + err.trim().slice(0, 200) : '')));
      try { resolve(JSON.parse(text)); } catch (_) { reject(new Error('Непонятный ответ PowerShell: ' + text.slice(0, 200))); }
    });
  });
}

const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const normName = (s) => String(s || '').trim().toLowerCase().replace(/\.exe$/, '');
const normPath = (p) => String(p || '').trim().replace(/[\\/]+$/, '').toLowerCase();

// ---------- Список открытого ----------
const LIST_PS = `
$apps = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
  [pscustomobject]@{ name = $_.ProcessName; pid = $_.Id; title = $_.MainWindowTitle } })
$folders = @()
try {
  $sh = New-Object -ComObject Shell.Application
  foreach ($w in @($sh.Windows())) {
    if ($w.FullName -notlike '*explorer.exe') { continue }
    $p = $null; try { $p = $w.Document.Folder.Self.Path } catch {}
    $folders += [pscustomobject]@{ title = $w.LocationName; path = $p }
  }
} catch {}
Out-Json ([pscustomobject]@{ apps = $apps; folders = $folders })
`;

async function listOpen() {
  const r = await runPs(LIST_PS);
  return { apps: arr(r.apps), folders: arr(r.folders) };
}

// ---------- Закрытие программы ----------
// mode 'graceful': CloseMainWindow (как нажать ✕; программа может спросить о сохранении), повторяем,
//   пока у процессов с этим именем есть окна (у Chrome, Word и т.п. окон бывает несколько).
// mode 'force': Stop-Process -Force.
const CLOSE_PS = `
$names = @($A.names); $pids = @($A.pids | ForEach-Object { [int]$_ })
function Targets { @(Get-Process | Where-Object { ($names -contains $_.ProcessName.ToLower()) -or ($pids -contains $_.Id) }) }
if ($A.force) {
  Targets | ForEach-Object { Stop-Process -Id $_.Id -Force }
  for ($i = 0; $i -lt 8; $i++) { if (@(Targets).Count -eq 0) { break }; Start-Sleep -Milliseconds 300 }
} else {
  for ($i = 0; $i -lt 6; $i++) {
    $ws = @(Targets | Where-Object { $_.MainWindowHandle -ne 0 })
    if ($ws.Count -eq 0) { break }
    $ws | ForEach-Object { [void]$_.CloseMainWindow() }
    Start-Sleep -Milliseconds 800
  }
}
$left = @(Targets | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [pscustomobject]@{ name = $_.ProcessName; pid = $_.Id; title = $_.MainWindowTitle } })
$alive = @(Targets).Count
Out-Json ([pscustomobject]@{ left = $left; alive = $alive })
`;

const EXISTS_PS = `Out-Json ([pscustomobject]@{ found = @(Get-Process -Name $A.name | ForEach-Object { $_.Id }) })`;

function listApps(apps) {
  return apps.map((a) => `${a.name} (PID ${a.pid}): ${a.title}`).join('\n');
}

async function closeApp({ name, pid, force } = {}) {
  let names = [];
  let pids = [];
  let label = '';

  if (pid) {
    const { apps } = await listOpen();
    const app = apps.find((a) => a.pid === Number(pid));
    if (!app) throw new Error(`Окно процесса с PID ${pid} не найдено.`);
    if (PROTECTED.has(normName(app.name))) throw new Error(`${app.name} — системный процесс, его закрывать нельзя.`);
    pids = [Number(pid)];
    label = app.title || app.name;
  } else {
    const n = normName(name);
    if (!n) throw new Error('Не указано, какую программу закрыть.');
    if (PROTECTED.has(n)) {
      throw new Error(n === 'explorer'
        ? 'Процесс Проводника закрывать нельзя (пропадёт панель задач). Для окон папок используй close_folder.'
        : `${n} — системный процесс, его закрывать нельзя.`);
    }
    const { apps } = await listOpen();
    const usable = apps.filter((a) => !PROTECTED.has(normName(a.name)));
    let hits = usable.filter((a) => normName(a.name) === n);
    if (!hits.length) hits = usable.filter((a) => normName(a.name).includes(n) || a.title.toLowerCase().includes(n));
    if (hits.length) {
      const distinct = [...new Set(hits.map((a) => normName(a.name)))];
      if (distinct.length > 1) {
        throw new Error(`Под «${name}» подходит несколько программ. Уточни, какую закрыть:\n${listApps(hits)}`);
      }
      names = distinct;
      label = hits[0].name;
    } else {
      // Окна нет — может, программа живёт в трее или фоне: ищем процесс по точному имени.
      const r = await runPs(EXISTS_PS, { name: n });
      if (!arr(r.found).length) {
        throw new Error(`Не нашёл открытую программу «${name}». Открыто сейчас:\n${listApps(usable) || '(ничего)'}`);
      }
      if (!force) throw new Error(`У «${n}» нет открытого окна (работает в фоне или в трее). Закрыть её можно только принудительно (force).`);
      names = [n];
      label = n;
    }
  }

  const r = await runPs(CLOSE_PS, { names, pids, force: !!force }, 30000);
  const left = arr(r.left);
  if (force) return r.alive ? `Не удалось завершить ${label} (возможно, нужны права администратора).` : `Закрыто принудительно: ${label}`;
  if (left.length) {
    return `${label}: закрыты не все окна — осталось: ${left.map((a) => a.title).join('; ')}. ` +
      'Возможно, программа спрашивает о сохранении. Можно закрыть принудительно (force), но несохранённое пропадёт.';
  }
  return `Закрыто: ${label}`;
}

// ---------- Закрытие окон Проводника ----------
const CLOSE_FOLDERS_PS = `
$closed = @(); $open = @()
try {
  $sh = New-Object -ComObject Shell.Application
  foreach ($w in @($sh.Windows())) {
    if ($w.FullName -notlike '*explorer.exe') { continue }
    $p = $null; try { $p = $w.Document.Folder.Self.Path } catch {}
    $pn = ''; if ($p) { $pn = $p.TrimEnd('\\', '/').ToLower() }
    $t = [string]$w.LocationName
    $hit = $A.all -or ($A.path -and $pn -eq $A.path) -or ($A.title -and $t.ToLower().Contains($A.title))
    if ($hit) { $closed += $t; $w.Quit() } else { $open += $t }
  }
} catch {}
Out-Json ([pscustomobject]@{ closed = $closed; open = $open })
`;

async function closeFolders({ path: p, title, all, resolvedPath } = {}) {
  const args = {
    all: !!all,
    path: normPath(resolvedPath || p),
    title: String(title || '').trim().toLowerCase()
  };
  if (!args.all && !args.path && !args.title) throw new Error('Не указано, какую папку закрыть.');
  const r = await runPs(CLOSE_FOLDERS_PS, args);
  const closed = arr(r.closed);
  const open = arr(r.open);
  if (!closed.length) {
    throw new Error(open.length ? `Такая папка не открыта. Открыты: ${open.join(', ')}` : 'Открытых окон Проводника нет.');
  }
  return `Закрыто окон Проводника: ${closed.length} (${closed.join(', ')})`;
}

// На Linux — своя реализация через wmctrl (тот же интерфейс).
module.exports = process.platform === 'linux' ? require('./winctl-linux') : { listOpen, closeApp, closeFolders, runPs, PROTECTED };
