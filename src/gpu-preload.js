// The hidden graphics-test window can only be told to start, and say how it went.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('bench', {
  start: (fn) => ipcRenderer.once('gpu-start', (_e, job) => fn(job)),
  say: (message) => ipcRenderer.send('gpu-say', message),
});
