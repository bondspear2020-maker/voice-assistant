// Удержание Ctrl+Alt (одиночные модификаторы Electron globalShortcut не ловит).
// Скрытый PowerShell опрашивает состояние клавиш Ctrl/Alt. Событие DOWN приходит, если Ctrl+Alt зажаты вместе
// 250 мс БЕЗ других клавиш (чтобы не срабатывать на Ctrl+Alt+Del и т.п.), UP — когда любую из них отпустили.
// Какие именно клавиши нажимаются, не читается и не записывается.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PS_SCRIPT = `param([int]$ParentPid)
$src = @'
using System;
using System.Diagnostics;
using System.Threading;
using System.Runtime.InteropServices;
public static class K {
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int v);
  static bool D(int k) { return (GetAsyncKeyState(k) & 0x8000) != 0; }
  static bool Other() {
    for (int k = 0x08; k <= 0xFE; k++) {
      if (k == 0x11 || k == 0x12 || (k >= 0xA2 && k <= 0xA5)) continue;
      if (D(k)) return true;
    }
    return false;
  }
  static bool ParentGone(int pid) {
    try { return Process.GetProcessById(pid).HasExited; } catch (Exception) { return true; }
  }
  public static void Run(int pid) {
    bool armed = false, dirty = false, down = false;
    DateTime t0 = DateTime.MinValue, lastCheck = DateTime.Now;
    Console.WriteLine("READY");
    while (true) {
      Thread.Sleep(20);
      if ((DateTime.Now - lastCheck).TotalSeconds >= 2) {
        lastCheck = DateTime.Now;
        if (ParentGone(pid)) return;
      }
      bool ctrl = D(0xA2) || D(0xA3);
      bool alt = D(0xA4) || D(0xA5);
      if (ctrl && alt && !armed) { armed = true; dirty = false; down = false; t0 = DateTime.Now; }
      if (armed) {
        if (!down && Other()) dirty = true;
        if (!down && !dirty && ctrl && alt && (DateTime.Now - t0).TotalMilliseconds >= 250) {
          down = true;
          Console.WriteLine("DOWN");
        }
        if (!ctrl || !alt) {
          if (down) Console.WriteLine("UP");
          armed = false; down = false;
        }
      }
    }
  }
}
'@
Add-Type -TypeDefinition $src
[K]::Run($ParentPid)
`;

let child = null;

function start(userDataDir, { onDown, onUp }, onLog = () => {}) {
  if (process.platform !== 'win32') return;
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    const file = path.join(userDataDir, 'hotkey.ps1');
    fs.writeFileSync(file, PS_SCRIPT, 'utf8');
    child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', file, String(process.pid)],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line === 'DOWN') onDown();
        else if (line === 'UP') onUp();
        else if (line) onLog('hotkey: ' + line);
      }
    });
    child.stderr.on('data', (d) => onLog('hotkey error: ' + d.toString().trim()));
    child.on('exit', () => { child = null; });
    child.on('error', (e) => onLog('hotkey spawn error: ' + e.message));
  } catch (e) {
    onLog('hotkey start failed: ' + e.message);
  }
}

function stop() {
  if (child) { try { child.kill(); } catch (_) {} child = null; }
}

module.exports = { start, stop, PS_SCRIPT };
