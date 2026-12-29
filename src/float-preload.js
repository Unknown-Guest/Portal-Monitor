// The overlay and warning windows can only listen, and ask to open the app.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('float', {
  on: (fn) => ipcRenderer.on('show', (_e, data) => fn(data)),
  open: () => ipcRenderer.send('open'),
});
