// The graphics test lives in a hidden window of our own, which is closed to stop it.
const path = require('path');

function gpuTest({ BrowserWindow, ipcMain }) {
  let win = null, finish = null, report = null;
  ipcMain.on('gpu-say', (e, message) => {
    if (!win || e.sender !== win.webContents) return;
    if (message.done) end(message.done); else report?.(message);
  });
  function end(result) {
    const f = finish, w = win;
    finish = win = report = null;
    if (w && !w.isDestroyed()) w.destroy();
    f?.(result);
  }
  return {
    run: (job, progress) => new Promise((resolve) => {
      end({ none: 'Stopped' });
      finish = resolve;
      report = progress;
      win = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, '..', 'gpu-preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
      win.webContents.once('did-finish-load', () => win?.webContents.send('gpu-start', job));
      // The drawing process dying mid-test is the card (or its driver) giving up.
      win.webContents.once('render-process-gone', () => end({ lost: true }));
      win.loadFile(path.join(__dirname, '..', 'ui', 'gpu.html'));
    }),
    stop: () => end({ none: 'Stopped' }),
  };
}
module.exports = { gpuTest };
