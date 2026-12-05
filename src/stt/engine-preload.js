const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('engine', {
  onCommand: (cb) => ipcRenderer.on('vosk:cmd', (_e, msg) => cb(msg)),
  reply: (msg) => ipcRenderer.send('vosk:reply', msg),
  partial: (text) => ipcRenderer.send('vosk:partial', text)
});
