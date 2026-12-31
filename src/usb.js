// Portal Monitor as the USB system runs it: full screen, the PC health page only, on whatever PC the stick
// has started. Everything is saved to the stick. Nothing goes anywhere else.
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const { createLinux } = require('./core/linux');
const { createEngine } = require('./core/engine');
const { gpuTest } = require('./core/gpu');
const { vkMemory } = require('./core/vkmem');
const overnight = require('./core/overnight');
const { report } = require('./core/report');
const diagnose = require('./core/diagnose');

const stick = process.env.PORTAL_MONITOR_STICK || '/run/live/medium';
const linux = createLinux();
const sh = (cmd, args) => new Promise((resolve) => execFile(cmd, args, () => resolve()));

app.on('window-all-closed', () => app.quit());
app.whenReady().then(async () => {
  // Each PC the stick has tested keeps its own results.
  const board = ['board_serial', 'product_uuid', 'product_name'].map((n) => { try { return fs.readFileSync(`/sys/class/dmi/id/${n}`, 'utf8'); } catch { return ''; } }).join('');
  const reports = path.join(stick, 'reports');
  await sh('mount', ['-o', 'remount,rw,flush', stick]);
  let dir = path.join(reports, `pc-${crypto.createHash('sha256').update(board).digest('hex').slice(0, 8)}`);
  try { fs.mkdirSync(dir, { recursive: true }); } catch { dir = path.join(os.tmpdir(), 'reports'); }

  let win = null;
  const engine = createEngine({
    usb: true,
    dir,
    openRunner: () => linux.runner({ program: app.isPackaged ? path.join(process.resourcesPath, 'pmtest') : process.env.PORTAL_MONITOR_PMTEST }),
    ask: linux.ask,
    gpu: vkMemory({ program: app.isPackaged ? path.join(process.resourcesPath, 'memtest_vulkan') : process.env.PORTAL_MONITOR_VKMEM || 'memtest_vulkan', cwd: os.tmpdir(), fallback: gpuTest({ BrowserWindow, ipcMain }) }),
    watch: linux.watch,
    limits: () => ({ cpu: 95, gpu: 90 }),
    bootTime: () => Date.now() - os.uptime() * 1000,
  });
  let now = linux.sensors();
  const state = () => ({ usb: true, apps: [], warnings: [], settings: { fahrenheit: false }, driver: true, admin: true, sensors: now.sensors, values: null, test: engine.view() });
  const tick = () => {
    now = linux.sensors();
    engine.reading(now.values, now.sensors);
    if (win && !win.isDestroyed()) win.webContents.send('frame', state());
  };

  const saveReport = (hideSerials) => {
    fs.writeFileSync(path.join(dir, 'report.html'), report(engine.data(), engine.view().components, { hideSerials: !!hideSerials }));
    return `reports/${path.basename(dir)}/report.html`;
  };
  const night = overnight({ engine, stick, run: (cmd, args) => new Promise((resolve) => execFile(cmd, args, (err, out) => resolve({ ok: !err, out: String(out || '') }))), saved: () => saveReport(false) });
  const api = {
    state,
    overnight: () => {
      if (engine.busy()) throw new Error('A test is already running');
      night.start().catch((e) => { if (win) win.webContents.send('problem', e.message); }).finally(() => tick());
    },
    testWarnings: (ids, mode) => engine.warnings(ids || null, mode === 'full' ? 'full' : 'quick'),
    testStart: (ids, mode, allowNoTemp) => {
      if (engine.busy()) throw new Error('A test is already running');
      engine.start(Array.isArray(ids) ? ids.map(String) : null, mode === 'full' ? 'full' : 'quick', !!allowNoTemp)
        .then(() => saveReport(false), (e) => { if (win) win.webContents.send('problem', e.message); })
        .finally(() => tick());
    },
    testStop: () => { night.cancel(); engine.stop(); },
    testClear: () => engine.clear(),
    testDevices: (found) => engine.devices(found),
    testRecord: (id, status, detail) => { engine.record(String(id), String(status), detail); saveReport(false); },
    testUsb: async () => diagnose.list(JSON.parse(await linux.ask(diagnose.USB))),
    testReport: async (hideSerials) => { const where = saveReport(hideSerials); await sh('sync', []); return where; },
    power: async (what) => { engine.stop(); await sh('sync', []); await sh('systemctl', [what === 'restart' ? 'reboot' : 'poweroff']); },
  };
  ipcMain.handle('api', async (e, name, args) => {
    if (!win || e.sender !== win.webContents) return { error: 'Not allowed' };
    if (!Object.hasOwn(api, name)) return { error: 'Unknown' };
    try { return { value: await api[name](...args) }; } catch (err) { return { error: err.message }; }
  });

  Menu.setApplicationMenu(null);
  const { width, height } = require('electron').screen.getPrimaryDisplay().bounds;
  win = new BrowserWindow({ x: 0, y: 0, width, height, frame: false, backgroundColor: '#000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Small screens are common on the PCs this has to run on.
  win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(Math.min(1, width / 1180)));
  await win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  engine.loadParts().then(() => { engine.memtest(stick); if (fs.existsSync(path.join(dir, 'tests.json'))) saveReport(false); tick(); }, () => {});
  setInterval(tick, 1000);
  if (fs.existsSync(path.join(stick, 'pm-selftest'))) require('./usb-selftest')({ app, win, engine, linux, dir, saveReport, sh });
});
