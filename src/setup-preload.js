const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('setup:info'),
  install: (key) => ipcRenderer.invoke('setup:install', key),
  uninstall: (purge) => ipcRenderer.invoke('setup:uninstall', purge),
  launch: () => ipcRenderer.invoke('setup:launch'),
  open: (url) => ipcRenderer.invoke('setup:open', url),
  close: () => ipcRenderer.invoke('setup:close')
});
