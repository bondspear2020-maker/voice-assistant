const { app, BrowserWindow, Menu, ipcMain, shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const core = require('./installer-core');

function start(mode) {
  // Процессы-помощники с правами администратора: без окон, выполняют работу и завершаются с кодом.
  if (mode === 'do-install' || mode === 'do-uninstall') {
    app.whenReady().then(async () => {
      try {
        if (mode === 'do-install') await core.install();
        else await core.uninstall(process.argv.includes('--purge'));
        app.exit(0);
      } catch (e) {
        core.writeLog(e && e.message ? e.message : e);
        app.exit(2);
      }
    });
    return;
  }

  const uninstalling = mode === 'uninstall';

  // Ключ Claude уже сохранён прежней установкой — спрашивать его снова не нужно.
  function hasSavedKey() {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(core.userDataDir(), 'settings.json'), 'utf8'));
      return !!s.apiKey;
    } catch (_) { return false; }
  }

  ipcMain.handle('setup:info', () => ({
    mode,
    version: core.VERSION,
    installed: core.readInstalledVersion(),
    hasKey: hasSavedKey()
  }));

  ipcMain.handle('setup:install', async (_e, key) => {
    const code = await core.runElevated('--do-install');
    if (code !== 0) return { ok: false, canceled: code === 1223, error: core.readLog() };
    if (key) {
      // Ключ передаётся программе файлом в профиле пользователя; при первом запуске она его зашифрует и удалит файл.
      fs.mkdirSync(core.userDataDir(), { recursive: true });
      fs.writeFileSync(path.join(core.userDataDir(), 'pending-key.txt'), key, 'utf8');
    }
    return { ok: true };
  });

  ipcMain.handle('setup:uninstall', async (_e, purge) => {
    const code = await core.runElevated(purge ? '--do-uninstall --purge' : '--do-uninstall');
    return { ok: code === 0, canceled: code === 1223, error: core.readLog() };
  });

  ipcMain.handle('setup:launch', () => {
    spawn(path.join(core.destDir(), core.APP_EXE), [], { detached: true, stdio: 'ignore' }).unref();
    app.quit();
  });
  ipcMain.handle('setup:open', (_e, url) => {
    if (/^https:\/\/console\.anthropic\.com\//.test(url)) shell.openExternal(url);
  });
  ipcMain.handle('setup:close', () => app.quit());

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    const win = new BrowserWindow({
      width: 680,
      height: 470,
      resizable: false,
      maximizable: false,
      center: true,
      autoHideMenuBar: true,
      icon: path.join(__dirname, 'icon-win.png'),
      title: uninstalling ? 'Удаление «Голосовой помощник»' : `Установка «Голосовой помощник» — версия ${core.VERSION}`,
      backgroundColor: '#f4f5f7',
      webPreferences: { preload: path.join(__dirname, 'setup-preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    win.on('page-title-updated', (e) => e.preventDefault());
    win.loadFile(path.join(__dirname, 'setup.html'));
  });
  app.on('window-all-closed', () => app.quit());
}

module.exports = { start };
