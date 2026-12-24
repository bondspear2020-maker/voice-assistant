// Мост окна трейлера (trailer.html)
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('trailer', {
  onState: (cb) => ipcRenderer.on('trailer:state', (_e, m) => cb(m)),
  close: () => ipcRenderer.send('trailer:close'),
  page: () => ipcRenderer.send('trailer:page'),
  watch: (where) => ipcRenderer.send('trailer:watch', where === 'all' ? 'all' : 'main'),
  failed: () => ipcRenderer.send('trailer:failed'),
  leave: () => ipcRenderer.send('trailer:leave')
});
