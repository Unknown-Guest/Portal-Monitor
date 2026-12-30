const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { group, headline } = require('../src/core/apps');
const { History } = require('../src/core/history');
const { warnings } = require('../src/core/warnings');
const { clean, DEFAULTS, Settings } = require('../src/core/settings');
const startup = require('../src/core/startup');
const taskmgr = require('../src/core/taskmgr');
const { quote } = require('../src/core/powershell');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-'));
const proc = (pid, name, extra = {}) => ({ pid, name, path: `C:\\A\\${name}`, cpu: 1, mem: 10, gpu: 0, disk: 5, net: 2, ...extra });

test('processes of one program are one app, and Windows own cannot be ended', () => {
  const apps = group([proc(10, 'a.exe'), proc(11, 'a.exe'), proc(12, 'lsass.exe'), proc(13, 'x.exe', { critical: true }), proc(14, 'explorer.exe'), proc(15, 'solo.exe'), proc(16, 'high.exe', { admin: true })]);
  const by = Object.fromEntries(apps.map((a) => [a.name, a]));
  assert.equal(by['a.exe'].processes.length, 2);
  assert.equal(by['a.exe'].cpu, 2);
  assert.ok(by['a.exe'].ask && by['explorer.exe'].ask && by['high.exe'].ask);
  assert.ok(!by['solo.exe'].ask);
  assert.ok(by['lsass.exe'].critical && by['x.exe'].critical);
  assert.equal(group([proc(1, 'a.exe', { disk: null })])[0].disk, null);
});

test('headline temperatures prefer the whole chip, and frames come from the app in front', () => {
  const s = (grp, name, value) => ({ group: grp, kind: 'temp', name, value });
  const v = headline({ sys: { cpu: 5, ramUsed: 1, ramTotal: 4 }, sensors: [s('cpu', 'Core 1', 90), s('cpu', 'CPU Package', 70), s('gpu', 'GPU Hot Spot', 95), s('gpu', 'GPU Core', 60)], fps: { 7: 144 } }, 7);
  assert.deepEqual([v.cpuTemp, v.gpuTemp, v.driveTemp, v.ram, v.fps], [70, 60, null, 25, 144]);
});

test('speeds, power, video memory and 1% low are picked out', () => {
  const s = (kind, name, value) => ({ group: 'gpu', kind, name, value });
  const v = headline({ sys: { cpu: 5, ramUsed: 1, ramTotal: 4, cpuMhz: 4200 }, fps: { 7: 100 }, fpsLow: { 7: 60 },
    sensors: [s('clock', 'GPU Memory', 9000), s('clock', 'GPU Core', 2500), s('power', 'GPU Package', 200), s('vram', 'D3D Dedicated Memory Used', 900), s('vram', 'GPU Memory Used', 1024)] }, 7);
  assert.deepEqual([v.cpuMhz, v.cpuPower, v.gpuClock, v.gpuPower, v.vram, v.low], [4200, null, 2500, 200, 1024 ** 3, 60]);
});

test('the driver installer only runs the exact file expected', () => {
  const s = require('../src/core/driver').script();
  assert.ok(s.indexOf('ComputeHash') < s.indexOf('Start-Process') && s.includes('1F519A22E47187F70A1379A48CA604981C4FCF694F4E65B734AAA74A9FBA3032'));
});

test('only a known overlay shortcut is accepted', () => {
  const { clean } = require('../src/core/settings');
  assert.equal(clean({ overlay: { key: 'Control+Alt+O' } }).overlay.key, 'Control+Alt+O');
  assert.equal(clean({ overlay: { key: 'A' } }).overlay.key, 'Control+Shift+O');
});

test('history records, pauses, keeps spikes and forgets old hours', () => {
  let now = 1000 * 3600000 + 1000;
  const h = new History(temp(), { hours: () => 24, now: () => now });
  const apps = group([proc(10, 'busy.exe', { cpu: 80 })]);
  for (let i = 0; i < 30; i++) { h.add({ cpu: i === 7 ? 99 : 10, fps: i === 7 ? 12 : 60 }, apps); now += 1000; }
  const r = h.range(now - 60000, now, 6);
  assert.equal(Math.max(...r.points.filter(Boolean).map((p) => p[0])), 99);
  assert.equal(Math.min(...r.points.filter(Boolean).map((p) => p[9])), 12);
  assert.equal(h.at(now - 25000).apps[0].name, 'busy.exe');
  const size = h.size();
  h.pause(true);
  h.add({ cpu: 1 }, apps);
  assert.ok(h.size() >= size);
  const paused = h.size();
  h.add({ cpu: 1 }, apps);
  assert.equal(h.size(), paused);
  h.pause(false);
  const t = h.mark();
  assert.deepEqual(h.range(now - 60000, now + 1000).marks, [t]);
  // The long view comes from the per-minute copy and keeps the spike too.
  h.flush();
  assert.equal(Math.max(...h.range(now - 24 * 3600000, now + 1000).points.filter(Boolean).map((p) => p[0] ?? 0)), 99);
  now += 60 * 3600000;
  h.prune();
  assert.equal(h.size(), 0);
});

test('warnings wait, fire once, then stay quiet', () => {
  let now = 0;
  const w = warnings(() => now);
  const hot = { cpu: 100, cpuTemp: 95 };
  assert.equal(w(hot, DEFAULTS).fresh.length, 0);
  now = 11000;
  assert.deepEqual(w(hot, DEFAULTS).fresh.map((x) => x.id), ['cpuTemp']);
  now = 61000;
  assert.deepEqual(w(hot, DEFAULTS).fresh.map((x) => x.id), ['cpu']);
  now = 62000;
  assert.equal(w(hot, DEFAULTS).fresh.length, 0);
  assert.equal(w(hot, DEFAULTS).active.length, 2);
  assert.equal(w(hot, { ...DEFAULTS, warn: false }).active.length, 0);
});

test('settings start off where asked and refuse nonsense', () => {
  assert.ok(!DEFAULTS.startWithWindows && !DEFAULTS.keepRecording && !DEFAULTS.overlay.on && !DEFAULTS.fahrenheit);
  const s = clean({ hours: 999, warnCpuTemp: 5000, overlay: { corner: 'middle', opacity: 1 } });
  assert.deepEqual([s.hours, s.warnCpuTemp, s.overlay.corner, s.overlay.opacity], [24, 110, 'top-left', 30]);
  const dir = temp();
  new Settings(dir).set({ overlay: { fps: false } });
  assert.equal(new Settings(dir).data.overlay.fps, false);
});

test('startup commands name their program, and names cannot break out of a script', async () => {
  assert.equal(startup.program('"C:\\Program Files\\A\\a.exe" --x'), 'C:\\Program Files\\A\\a.exe');
  assert.equal(startup.program('%ProgramFiles%\\A B\\a.exe /min', { PROGRAMFILES: 'C:\\P' }), 'C:\\P\\A B\\a.exe');
  assert.equal(quote("a'; calc; '"), "'a''; calc; '''");
  assert.ok(startup.toggleScript('user-run', "O'Brien", false).includes("-Name 'O''Brien'"));
  assert.ok(startup.toggleScript('machine-run', 'x', true).includes('$data[0]=2'));
  const list = await startup.list(async () => JSON.stringify([{ source: 'machine-run', name: 'n', command: 'c.exe', on: true }, { source: 'odd', name: 'n' }]));
  assert.equal(list.length, 1);
  assert.ok(list[0].everyone);
});

test('Ctrl+Shift+Esc keeps what was there and only removes its own', async () => {
  const exe = 'C:\\Program Files\\Portal Monitor\\Portal Monitor.exe';
  assert.ok(taskmgr.onScript(exe).includes('PreviousDebugger'));
  assert.ok(taskmgr.offScript().includes('$now -eq $saved.Debugger'));
  assert.ok(await taskmgr.status(exe, async () => `${taskmgr.command(exe)}\r\n`));
  assert.ok(!(await taskmgr.status(exe, async () => '"C:\\other.exe"')));
});
