const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('monitor', {
  call: async (name, ...args) => {
    const r = await ipcRenderer.invoke('api', name, args);
    if (r.error) throw new Error(r.error);
    return r.value;
  },
  on: (fn) => ipcRenderer.on('frame', (_e, data) => fn(data)),
});
