'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  call: (name, arg) => ipcRenderer.invoke(name, arg),
  onTraffic: (fn) => ipcRenderer.on('traffic', (_e, t) => fn(t)),
  onRefresh: (fn) => ipcRenderer.on('refresh', () => fn()),
});
