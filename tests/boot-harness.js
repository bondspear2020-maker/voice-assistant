// Запуск main.js «как в Windows», но с заглушкой Electron: какой app-mode загрузится и откуда берутся файлы.
const Module = require('module'); const path = require('path');
const [BASE, appData] = process.argv.slice(2);
const res = { relaunched: false };
const app = { getPath: (k) => (k === 'appData' ? appData : appData), getVersion: () => require(path.join(BASE, 'package.json')).version, relaunch: () => { res.relaunched = true; }, exit: () => {}, on: () => {}, quit: () => {}, setPath: () => {}, requestSingleInstanceLock: () => true, whenReady: () => new Promise(() => {}) };
const stub = new Proxy({}, { get: (_, k) => k === 'app' ? app : k === 'ipcMain' ? { handle() {}, on() {} } : k === 'protocol' ? { registerSchemesAsPrivileged() {}, handle() {} } : k === 'safeStorage' ? { isEncryptionAvailable: () => false } : function () {} });
const orig = Module._load; Module._load = function (r, ...a) { if (r === 'electron') return stub; return orig.call(this, r, ...a); };
try { Object.defineProperty(process.versions, 'electron', { value: '33.4.11', enumerable: true }); } catch (e) { console.error('cannot set electron version: ' + e.message); }
process.argv.push('--app');
require(path.join(BASE, 'src', 'main.js'));
const rt = global.__vaRuntime;
res.loaded = Object.keys(require.cache).find((k) => k.endsWith(path.join('src', 'app-mode.js')));
res.marker = global.__marker; res.version = app.getVersion(); res.nodePath = process.env.NODE_PATH || '';
const runtime = require(path.join(BASE, 'src', 'runtime.js'));
res.avatars = runtime.resolve(rt, 'avatars');
res.voskModels = runtime.resolve(rt, path.join('src', 'models'));
try { require.resolve('ws', { paths: [rt.src] }); res.wsLoaded = !!Object.keys(require.cache).find((k) => k.includes(path.join('node_modules', 'ws'))) || !!require(require.resolve('ws', { paths: [rt.src] })); } catch (e) { res.wsLoaded = false; res.wsErr = e.message; }
console.log(JSON.stringify(res));
setTimeout(() => process.exit(0), 50);
