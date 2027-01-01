const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('listen', {
  chunk: (who, buf) => ipcRenderer.send('listen:chunk', who, buf),
  ended: (who) => ipcRenderer.send('listen:ended', who)
});
