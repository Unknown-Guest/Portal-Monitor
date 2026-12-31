const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const d = require('../src/core/diagnose');
const memory = require('../src/core/memtest');
const { faults } = require('../src/core/faults');
const { events } = require('../src/core/windows');
const { judge } = require('../src/core/vkmem');
const overnight = require('../src/core/overnight');
const { createEngine } = require('../src/core/engine');
const { createLinux } = require('../src/core/linux');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pm-'));
// As the overnight memory test writes it.
const report = (errors, serial = 'BS1') => ['Portal Memory Test 9.20 Report', '=======================', '', 'Date: 2026-12-31 05:42:28', '', 'CPU: Example', 'Motherboard: Example B650', `Baseboard Serial: ${serial}`, 'Memory: 32768 MB', '',
  'Per-Test Results:', '  Test 04: [Moving inversions, 1s & 0s            ]  Errors: 0', `  Test 07: [Modulo 20, random pattern             ]  Errors: ${errors}`, '', 'Passes completed: 4', `Errors: ${errors}`, 'ECC Errors: 0', ''].join('\r\n');

test('a memory report counts only for the PC it names', () => {
  const folder = temp();
  fs.writeFileSync(path.join(folder, 'PMMEM_01.TXT'), report(0));
  fs.writeFileSync(path.join(folder, 'PMMEM_02.TXT'), report(3, 'OTHER'));
  const mine = memory.reports(folder, { board: 'Example B650', serial: 'BS1' });
  assert.deepEqual(mine.map((r) => [r.file, r.errors, r.passes]), [['PMMEM_01.TXT', 0, 4]]);
  assert.equal(memory.judge(mine[0]).status, 'pass');
  const bad = memory.judge(memory.parse(report(3)));
  assert.equal(bad.status, 'fail');
  assert.deepEqual(bad.facts, ['Failed: Modulo 20, random pattern']);
  assert.equal(memory.parse('not a report'), null);
});

test('hardware errors logged during a test make it a suspect, never a pass', async () => {
  const log = '[   10.000000] mce: [Hardware Error]: before the test\n[  200.500000] pcieport 0000:00:01.0: AER: Corrected error received\n[  201.000000] usb 1-1: new device';
  assert.deepEqual(faults(log, 100).map((f) => [f.what, f.count]), [['PCIe error', 1]]);
  const engine = createEngine({ usb: true, dir: temp(), bootTime: () => 0, limits: () => ({ cpu: 95, gpu: 90 }), gpu: { stop() {} },
    ask: async () => JSON.stringify({ sticks: [], drives: [], gpus: [], board: 'Example B650', boardSerial: 'BS1', bios: {} }),
    openRunner: async () => ({ send: async () => ({ errors: 0, tested: 2 ** 30, total: 2 ** 34 }), close() {} }), watch: () => async () => faults(log, 100) });
  await engine.start(['ram'], 'quick');
  assert.equal(engine.data().results.ram.status, 'suspect');
  assert.equal(engine.view().verdict.suspected, true);
  assert.ok(engine.view().explained.ram);
  // A report from the stick is read once, and clearing does not bring it back.
  const folder = temp();
  fs.writeFileSync(path.join(folder, 'PMMEM_01.TXT'), report(3));
  engine.memtest(folder);
  assert.equal(engine.data().results.memtest.status, 'fail');
  assert.equal(engine.view().verdict.id, 'memtest');
  engine.clear();
  engine.memtest(folder);
  assert.equal(engine.data().results.memtest, undefined);
});

test('the Windows event log gives the crash history', () => {
  const now = Date.parse('2026-12-31T00:00:00Z');
  const event = (provider, id, when, data = '') => `<Event xmlns="x"><System><Provider Name="${provider}"/><EventID>${id}</EventID><Level>2</Level><TimeCreated SystemTime="${when}"/></System><EventData>${data}</EventData></Event>\n`;
  const xml = event('Microsoft-Windows-WER-SystemErrorReporting', 1001, '2026-12-30T10:00:00.000Z', '<Data Name="param1">0x0000001a (0x1)</Data>')
    + event('Microsoft-Windows-Kernel-Power', 41, '2026-12-29T10:00:00.000Z', '<Data Name="BugcheckCode">0</Data>') + event('disk', 7, '2026-12-28T10:00:00.000Z') + event('disk', 7, '2026-01-01T10:00:00.000Z');
  const found = events(xml, now);
  assert.deepEqual([found.total, found.crashes.length, found.power.length, found.disk], [4, 1, 1, 1]);
  assert.equal(d.crashList(found, [])[0].name, 'MEMORY_MANAGEMENT');
});

test('startup files, drive sectors and networks are judged honestly', () => {
  assert.equal(d.startup({ windows: 1, loader: true, system: true, free: 5e10 }).status, 'none');
  assert.equal(d.startup({ windows: 1, loader: false, system: true, free: 5e10 }).status, 'suspect');
  assert.equal(d.startup({ windows: 0, locked: 1 }).status, 'none');
  const read = { read: 100, total: 100, errors: 0 };
  assert.equal(d.drive({}, { health: 'Healthy', moved: 4 }, read).status, 'suspect');
  assert.equal(d.drive({}, { health: 'Healthy', pending: 1 }, read).status, 'fail');
  assert.equal(d.drive({}, { health: 'Healthy', selftest: false }, null).status, 'fail');
  assert.equal(d.adapters({ adapters: [{ name: 'wlan0', wifi: true, networks: 7 }] }).status, 'none');
});

test('the video memory test output is read', () => {
  assert.deepEqual(judge('Error found. Mode INITIAL_READ, total errors 0x1F out of 0x100'), { errors: 31, bytes: 0 });
  assert.equal(judge('1 iteration. Passed 0.9 seconds written: 0.9GB 3GB/sec checked: 1.8GB 2GB/sec').bytes, 1.8e9);
  assert.deepEqual(judge('Standard 5-minute test of 1: llvmpipe\nchecked: 1.0GB'), { none: 'No graphics card could be tested' });
  assert.equal(judge(''), null);
});

test('the processor test runs stress-ng as well, and counts what it says was wrong', { skip: process.platform === 'win32' }, async () => {
  const bin = temp(), helper = path.join(bin, 'pmtest');
  fs.writeFileSync(helper, '#!/bin/sh\nwhile read line; do echo \'{"done":true,"errors":0,"threads":8,"cores":[]}\'; done\n', { mode: 0o755 });
  const started = [];
  const linux = createLinux({ root: temp(), run: async () => ({ ok: true, out: '' }), launch: (cmd, args) => { started.push([cmd, args.at(-1)]); return { done: Promise.resolve({ code: 2, out: 'stress-ng: fail: [1] wrong result\n' }), kill() {} }; } });
  const runner = await linux.runner({ program: helper });
  const r = await runner.send('cpu 60');
  runner.close();
  assert.equal(r.errors, 1);
  assert.deepEqual(started, [['stress-ng', '30s']]);
});

test('overnight restarts into the memory test only with Secure Boot off', async () => {
  for (const [secureBoot, expected] of [[true, 'secure'], [false, 'restarting']]) {
    const stick = temp(), ran = [], notes = [];
    fs.mkdirSync(path.join(stick, 'boot', 'grub'), { recursive: true });
    const engine = { start: async () => {}, data: () => ({ parts: { bios: { secureBoot } } }), note: (...a) => notes.push(a) };
    const night = overnight({ engine, stick, saved: () => {}, run: async (cmd, args) => { ran.push([cmd, ...args].join(' ')); return { ok: true, out: 'BootCurrent: 0003\n' }; } });
    assert.equal(await night.start(), expected);
    if (secureBoot) assert.deepEqual(ran, []);
    else {
      assert.deepEqual(ran, ['efibootmgr', 'efibootmgr -n 0003', 'sync', 'systemctl reboot']);
      const env = fs.readFileSync(path.join(stick, 'boot', 'grub', 'grubenv'), 'utf8');
      assert.equal(env.length, 1024);
      assert.match(env, /next_entry=memtest-night\n/);
    }
  }
});
