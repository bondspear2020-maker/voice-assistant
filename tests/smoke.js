const Module = require('module'); const orig = Module._load;
const handlers = {};
const stub = new Proxy({}, { get: (_, k) => k === 'ipcMain' ? { handle: (n, f) => (handlers[n] = f), on: () => {} } : k === 'app' ? { getPath: () => require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'va-smoke-')), getVersion: () => '1.46.0', on: () => {}, whenReady: () => new Promise(() => {}) } : k === 'safeStorage' ? { isEncryptionAvailable: () => false } : function () {} });
Module._load = function (req, ...a) { if (req === 'electron') return stub; return orig.call(this, req, ...a); };
require(process.argv[2] + '/src/app-mode.js');
console.log('app-mode загружается без ошибок');
