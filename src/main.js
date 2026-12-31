// The USB system has its own, much smaller, way in.
if (process.argv.includes('--usb')) { require('./usb'); return; }
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const electron = require('electron');
const { Settings, HOURS, KEYS } = require('./core/settings');
const { History } = require('./core/history');
const { warnings } = require('./core/warnings');
const { group, headline } = require('./core/apps');
const { source } = require('./core/source');
const { updater } = require('./core/updater');
const startup = require('./core/startup');
const taskmgr = require('./core/taskmgr');
const driver = require('./core/driver');
const os = require('os');
const { createEngine } = require('./core/engine');
const { gpuTest } = require('./core/gpu');
const testRunner = require('./core/runner');
const diagnose = require('./core/diagnose');
const usbmaker = require('./core/usbmaker');
const { report } = require('./core/report');
const ps = require('./core/powershell');

const { app, BrowserWindow, dialog, ipcMain, Menu, Tray, shell, protocol, screen, globalShortcut } = electron;
const hidden = process.argv.includes('--hidden');
const loginItem = { args: ['--hidden'] };
const page = (name) => path.join(__dirname, 'ui', name);
const MARK_KEY = 'Control+Shift+L';
// Room for every overlay line; the rest of the window is clear and lets clicks through.
const OVERLAY = [340, 230];
let win, tray, quitting = false;
const show = () => { if (!win || win.isDestroyed()) return; win.show(); win.restore(); win.focus(); };

protocol.registerSchemesAsPrivileged([{ scheme: 'appicon', privileges: { standard: true, secure: true } }]);

if (process.argv.includes('--restore-taskmgr')) {
  // Run by the uninstaller, which already has admin: puts Ctrl+Shift+Esc back before the app is removed.
  taskmgr.set(app.getPath('exe'), false, ps.run).then(() => app.exit(0), () => app.exit(1));
} else if (process.argv.includes('--self-check')) {
  // Used by the build to prove the installed helper can read this PC.
  app.whenReady().then(() => {
    const got = source({ helper: helperPath(), onFrame: (f) => { got.stop(); app.exit(f.procs.length > 5 && f.sys.ramTotal > 0 ? 0 : 3); } });
    setTimeout(() => app.exit(2), 30000);
  });
} else if (!app.requestSingleInstanceLock() || process.argv.includes('--quit')) app.quit();
else {
  app.on('second-instance', (_e, argv) => (argv.includes('--quit') ? app.quit() : show()));
  app.whenReady().then(start);
  app.on('window-all-closed', () => app.quit());
}

function helperPath() {
  return app.isPackaged ? path.join(process.resourcesPath, 'sensors', 'PortalMonitorSensors.exe') : path.join(__dirname, '..', 'sensors', 'out', 'PortalMonitorSensors.exe');
}

function foregroundPid() {
  if (process.platform !== 'win32') return () => 0;
  const user32 = require('koffi').load('user32.dll');
  const window = user32.func('void * __stdcall GetForegroundWindow()');
  const owner = user32.func('uint32_t __stdcall GetWindowThreadProcessId(void *window, _Out_ uint32_t *pid)');
  return () => { const pid = [0], h = window(); if (h) owner(h, pid); return pid[0]; };
}

function start() {
  app.setAppUserModelId('app.portal.monitor');
  const dataDir = process.env.PORTAL_MONITOR_DATA || app.getPath('userData');
  // The automated check feeds the app made-up readings.
  const test = !app.isPackaged && process.env.PORTAL_MONITOR_TEST ? require(path.resolve(process.env.PORTAL_MONITOR_FAKE))() : null;
  const settings = new Settings(dataDir);
  const history = new History(dataDir, { hours: () => settings.data.hours });
  const warn = warnings();
  const front = test ? () => test.foreground : foregroundPid();
  const installDir = path.dirname(app.getPath('exe')).toLowerCase();
  const updates = updater({ app, autoUpdater: app.isPackaged ? require('electron-updater').autoUpdater : null });

  let frame = null, apps = [], values = null, active = [], startupItems = [];
  const send = (w, channel, data) => { if (w && !w.isDestroyed()) w.webContents.send(channel, data); };
  const engine = createEngine({
    dir: dataDir,
    openRunner: test ? test.runner : (admin) => testRunner.open({ helper: helperPath(), admin }),
    ask: test ? test.ask : ps.run,
    gpu: test ? test.gpu : gpuTest({ BrowserWindow, ipcMain }),
    // Ceilings for the load tests. They can only be set lower than 95 and 90.
    limits: () => ({ cpu: settings.data.testCpuMax, gpu: settings.data.testGpuMax }),
    bootTime: () => Date.now() - os.uptime() * 1000,
  });

  // --- Portal Monitor's own cost ---
  const own = () => {
    const mine = frame.procs.filter((p) => /^portalmonitorsensors\.exe$/i.test(p.name) || (p.path && p.path.toLowerCase().startsWith(installDir + path.sep)));
    return { cpu: mine.reduce((n, p) => n + p.cpu, 0), mem: mine.reduce((n, p) => n + p.mem, 0) };
  };
  const state = () => ({
    ready: !!frame, keys: KEYS, keyTaken: !bound, admin: !!frame?.admin, driver: !!frame?.driver, values, apps,
    sensors: frame?.sensors || [], sys: frame?.sys, warnings: active, paused: history.paused, own: frame ? own() : null,
    settings: settings.data, test: engine.view(), update: updates.get(), titlebar: process.platform === 'win32',
  });

  // --- the overlay and the warning box: our own windows on top, never anything inside a game ---
  const float = (file, options) => {
    const w = new BrowserWindow({
      frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true, focusable: false, show: false, hasShadow: false,
      alwaysOnTop: true, ...options, webPreferences: { preload: path.join(__dirname, 'float-preload.js'), contextIsolation: true, sandbox: true },
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.loadFile(page(file));
    return w;
  };
  let overlay, alertBox, alertTimer;
  const place = (w, corner, width, height) => {
    const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    w.setBounds({ x: corner.endsWith('left') ? a.x + 12 : a.x + a.width - width - 12, y: corner.startsWith('top') ? a.y + 12 : a.y + a.height - height - 12, width, height });
  };
  const overlayData = () => ({ values, show: settings.data.overlay, fahrenheit: settings.data.fahrenheit });
  const syncOverlay = () => {
    const o = settings.data.overlay;
    if (!o.on) { overlay?.destroy(); overlay = null; return; }
    if (!overlay || overlay.isDestroyed()) {
      overlay = float('overlay.html', { width: OVERLAY[0], height: OVERLAY[1] });
      overlay.setIgnoreMouseEvents(true);
      overlay.webContents.once('did-finish-load', () => { place(overlay, settings.data.overlay.corner, ...OVERLAY); send(overlay, 'show', overlayData()); overlay.showInactive(); });
    } else { place(overlay, o.corner, ...OVERLAY); send(overlay, 'show', overlayData()); }
  };
  const warnBox = (list) => {
    const data = { warnings: list, fahrenheit: settings.data.fahrenheit };
    const height = 46 + list.length * 24;
    const present = () => { place(alertBox, 'bottom-right', 320, height); send(alertBox, 'show', data); alertBox.showInactive(); };
    if (!alertBox || alertBox.isDestroyed()) { alertBox = float('alert.html', { width: 320, height }); alertBox.webContents.once('did-finish-load', present); } else present();
    clearTimeout(alertTimer);
    alertTimer = setTimeout(() => alertBox?.hide(), 8000);
  };
  ipcMain.on('open', () => { alertBox?.hide(); show(); });

  const onFrame = (f) => {
    frame = f;
    // Taken by another program: try again now and then, in case it has since closed.
    if (!bound && ++waited % 10 === 0) bindKey();
    apps = group(f.procs);
    values = headline(f, front());
    history.add(values, apps);
    engine.reading(values, f.sensors || []);
    const w = warn(values, settings.data);
    active = w.active;
    if (w.fresh.length) warnBox(w.fresh);
    if (overlay) send(overlay, 'show', overlayData());
    if (win?.isVisible()) send(win, 'frame', state());
    tray?.setToolTip(active.length ? `Portal Monitor \u2013 ${active.map((a) => a.label).join(', ')}`.slice(0, 120) : 'Portal Monitor');
  };
  let feed = null;

  // --- icons of running and startup programs ---
  const icons = new Map();
  const known = (file) => apps.some((a) => a.path === file) || startupItems.some((s) => s.path === file);
  protocol.handle('appicon', async (request) => {
    const file = decodeURIComponent(new URL(request.url).pathname.slice(1));
    const none = () => new Response('', { status: 404 });
    if (!known(file)) return none();
    if (!icons.has(file)) icons.set(file, app.getFileIcon(file).then((i) => (i.isEmpty() ? null : i.toPNG())).catch(() => null));
    const png = await icons.get(file);
    return png ? new Response(png, { headers: { 'content-type': 'image/png' } }) : none();
  });

  // --- ending programs ---
  const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
  const endProcesses = async (list) => {
    if (list.some((p) => p.critical)) throw new Error('Windows needs that one');
    const pids = list.map((p) => Number(p.pid) | 0).filter((p) => p > 4 && p !== process.pid);
    if (!pids.length) return;
    if (test) return test.end(pids);
    const args = ['/F', ...pids.flatMap((p) => ['/PID', String(p)])];
    const ok = await new Promise((resolve) => execFile(taskkill, args, { windowsHide: true }, (err) => resolve(!err)));
    // Some are already gone by now; only ask for admin if one that needs it is still running.
    if (!ok && list.some((p) => p.admin)) await ps.elevated(`& ${ps.quote(taskkill)} ${args.join(' ')}\nif($LASTEXITCODE -ne 0){ exit 1 }`);
    else if (!ok) {
      const alive = pids.filter((p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } });
      if (alive.length) throw new Error('Could not end it');
    }
  };
  // The window names what to end; the processes are looked up afresh here.
  const end = async (key, pid) => {
    const found = apps.find((a) => a.key === key);
    if (!found) throw new Error('It has already closed');
    if (pid === undefined || pid === null) {
      if (found.critical) throw new Error('Windows needs that one');
      return endProcesses(found.processes);
    }
    return endProcesses(found.processes.filter((p) => p.pid === pid));
  };

  // --- the overlay's keyboard shortcut ---
  let bound = null, waited = 0, pressed = 0;
  const onKey = () => {
    // Holding the keys down makes Windows repeat them, which would switch it off and straight back on.
    const now = Date.now(), repeat = now - pressed < 700;
    pressed = now;
    if (repeat) return;
    api.settings({ overlay: { on: !settings.data.overlay.on } });
    // So the switch in Settings follows the keys.
    send(win, 'frame', state());
  };
  function bindKey() {
    const want = settings.data.overlay.key;
    if (bound === want) return;
    if (bound) globalShortcut.unregister(bound);
    bound = globalShortcut.register(want, onKey) ? want : null;
  }

  // --- the test USB stick ---
  const maker = usbmaker.createMaker({
    ask: test ? test.ask : ps.run, elevated: test ? test.elevated : ps.elevated, fetch: test ? test.fetch : (...a) => electron.net.fetch(...a),
    dir: path.join(dataDir, 'usb'), every: test ? 100 : 2000,
  });
  let found = [];
  const findReports = async () => {
    const roots = test ? [test.stick] : [JSON.parse((await ps.run(usbmaker.STICKS)) || '[]')].flat().map((d) => `${d}\\`);
    return (found = usbmaker.reports(roots));
  };
  // A report is a page from a stick, so it is shown with scripts off and no way out of it.
  const showReport = (file) => {
    const view = new BrowserWindow({ width: 900, height: 800, backgroundColor: '#000000', icon: page('icon.png'), webPreferences: { javascript: false, sandbox: true, contextIsolation: true, partition: 'report' } });
    view.setMenu(null);
    view.webContents.session.webRequest.onBeforeRequest((d, done) => done({ cancel: !d.url.startsWith('file:') }));
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('will-navigate', (e) => e.preventDefault());
    view.loadFile(file).catch(() => view.close());
  };

  const exe = app.getPath('exe');
  const api = {
    state,
    end,
    folder: (file) => { if (!known(file) || !fs.existsSync(file)) throw new Error('No folder for that'); shell.showItemInFolder(file); },
    startup: async () => (startupItems = test ? test.startup : await startup.list()),
    setStartup: async (id, on) => {
      const item = startupItems.find((s) => s.id === id);
      if (!item) throw new Error('Unknown');
      if (test) { item.on = !!on; return startupItems; }
      await startup.set(item, !!on);
      return (startupItems = await startup.list());
    },
    history: (from, to) => history.range(Number(from), Number(to)),
    historyAt: (t) => history.at(Number(t)),
    pause: (on) => { history.pause(on); return history.paused; },
    mark: () => history.mark(),
    clearHistory: () => history.clear(),
    settings: (input) => {
      settings.set(input);
      history.prune();
      if (input?.startWithWindows !== undefined && app.isPackaged) app.setLoginItemSettings({ ...loginItem, openAtLogin: settings.data.startWithWindows });
      syncOverlay();
      bindKey();
      return settings.data;
    },
    info: async () => ({
      ...updates.get(), historyBytes: history.size(), hours: HOURS,
      taskmgr: test ? !!test.taskmgr : process.platform === 'win32' && app.isPackaged ? await taskmgr.status(exe) : false,
    }),
    setTaskmgr: async (on) => {
      if (test) { test.taskmgr = !!on; return; }
      if (!app.isPackaged) throw new Error('Installed app only');
      await taskmgr.set(exe, !!on);
    },
    installDriver: async () => {
      if (test) { test.driver = true; return; }
      if (!app.isPackaged) throw new Error('Installed app only');
      await driver.install(ps.elevated);
    },
    testWarnings: (ids, mode) => engine.warnings(ids || null, mode === 'full' ? 'full' : 'quick'),
    // Runs on in the background; the window follows it from the readings.
    testStart: (ids, mode, allowNoTemp) => {
      if (engine.busy()) throw new Error('A test is already running');
      engine.start(Array.isArray(ids) ? ids.map(String) : null, mode === 'full' ? 'full' : 'quick', !!allowNoTemp)
        .catch((e) => send(win, 'problem', e.message)).finally(() => send(win, 'frame', state()));
    },
    testStop: () => engine.stop(),
    testClear: () => engine.clear(),
    testDevices: (found) => engine.devices(found),
    testRecord: (id, status, detail) => engine.record(String(id), String(status), detail),
    testUsb: async () => diagnose.list(JSON.parse(await (test ? test.ask : ps.run)(diagnose.USB))),
    testReport: async (hideSerials) => {
      const to = test ? { filePath: path.join(dataDir, 'report.html') } : await dialog.showSaveDialog(win, { defaultPath: 'PortalMonitor report.html', filters: [{ name: 'Report', extensions: ['html'] }] });
      if (to.canceled || !to.filePath) return false;
      fs.writeFileSync(to.filePath, report(engine.data(), engine.view().components, { hideSerials: !!hideSerials }));
      return true;
    },
    usbDrives: async () => {
      const drives = await maker.list();
      try { const r = await maker.release(); return { drives, version: r.version, size: r.size }; } catch (e) { return { drives, problem: e.message }; }
    },
    usbMake: (number, id, typed) => maker.start(Number(number), String(id), String(typed)),
    usbJob: () => maker.job(),
    usbReports: async () => (await findReports()).map((r, i) => ({ id: i, pc: r.pc, when: r.when })),
    // Only a report that was just listed, or one picked in Windows' own file box.
    usbOpenReport: async (id) => {
      if (id === null || id === undefined) {
        const picked = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Report', extensions: ['html'] }] });
        if (picked.canceled) return false;
        showReport(picked.filePaths[0]);
      } else {
        if (!found[id]) throw new Error('That report has gone');
        showReport(found[id].file);
      }
      return true;
    },
    checkUpdates: () => updates.check(),
    install: () => { quitting = true; require('electron-updater').autoUpdater.quitAndInstall(true, true); },
  };
  ipcMain.handle('api', async (e, name, args) => {
    if (!win || e.sender !== win.webContents) return { error: 'Not allowed' };
    if (!Object.hasOwn(api, name)) return { error: 'Unknown' };
    try { return { value: await api[name](...args) }; } catch (err) { return { error: err.message }; }
  });

  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1180, height: 800, minWidth: 720, minHeight: 480, show: false, backgroundColor: '#000000', icon: page('icon.png'),
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#000000', symbolColor: '#ffffff', height: 30 } } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Closing ends the app, and the recording, unless asked to carry on in the tray.
  win.on('close', (e) => {
    if (quitting) return;
    if (settings.data.keepRecording) { e.preventDefault(); win.hide(); } else app.quit();
  });
  win.on('show', () => send(win, 'frame', state()));
  win.once('ready-to-show', () => { if (!hidden) win.show(); });

  tray = new Tray(page('icon.png'));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open', click: show },
    { label: 'Overlay', click: () => api.settings({ overlay: { on: !settings.data.overlay.on } }) },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
  tray.on('click', show);

  bindKey();
  globalShortcut.register(MARK_KEY, () => history.mark());

  app.on('before-quit', () => { quitting = true; engine.stop(); history.flush(); feed?.stop(); overlay?.destroy(); alertBox?.destroy(); });
  win.loadFile(page('index.html')).then(() => {
    if (test) { const tick = () => onFrame(test.frame()); tick(); setInterval(tick, 1000); } else feed = source({ helper: helperPath(), onFrame });
    syncOverlay();
    // Name the parts as soon as the page is up.
    engine.loadParts().catch(() => {});
    if (test) require(path.resolve(process.env.PORTAL_MONITOR_TEST))({ app, win, api, history, test, overlay: () => overlay, alert: () => alertBox });
  });
}
