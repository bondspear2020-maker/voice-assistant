const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mic', {
  onCommand: (cb) => ipcRenderer.on('mic:cmd', (_e, msg) => cb(msg)),
  reply: (msg) => ipcRenderer.send('mic:reply', msg),
  chunk: (buf) => ipcRenderer.send('mic:chunk', buf)
});
