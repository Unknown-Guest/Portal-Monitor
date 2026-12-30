const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const d = require('../src/core/diagnose');
const { createEngine } = require('../src/core/engine');
const { report } = require('../src/core/report');
const fake = require('./fake');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tests-'));
function engine(extra = {}) {
  const f = fake();
  const dir = extra.dir || temp();
  return { f, dir, e: createEngine({ dir, openRunner: f.runner, ask: f.ask, gpu: f.gpu, limits: () => ({ cpu: 95, gpu: 90 }), bootTime: () => 0, ...extra }) };
}
const cool = { cpuTemp: 60, gpuTemp: 60 };

test('a short or partial test never passes', async () => {
  const { e } = engine();
  e.reading(cool);
  await e.start(null, 'quick');
  const r = e.data().results;
  for (const id of ['cpu', 'ram', 'gpu', 'vram', 'bios', 'drive:0']) assert.notEqual(r[id].status, 'pass', id);
  assert.equal(r.ram.status, 'fail');
  assert.equal(d.ram({ errors: 0, tested: 1e9, total: 2e9 }).status, 'none');
  assert.equal(d.drive({ health: 'Healthy' }, { readErrors: 0 }, { errors: 0, read: 10, total: 20 }).status, 'none');
});

test('each component can be tested on its own', async () => {
  const { e } = engine();
  e.reading(cool);
  await e.start(['cpu'], 'full');
  assert.deepEqual(Object.keys(e.data().results), ['cpu']);
  assert.equal(e.data().results.cpu.status, 'pass');
  await e.start(['drive:0'], 'full');
  assert.equal(e.data().results['drive:0'].status, 'pass');
  await assert.rejects(e.start(['drive:9'], 'full'), /Unknown test/);
});

test('a load test stops when too hot, and needs a temperature', async () => {
  const { e, f } = engine();
  await e.start(['cpu'], 'full');
  assert.match(e.data().results.cpu.detail, /No CPU temperature/);
  e.reading(cool);
  f.slow = 'cpu';
  const running = e.start(['cpu'], 'full');
  const hot = setInterval(() => e.reading({ cpuTemp: 96 }), 50);
  await running;
  clearInterval(hot);
  assert.equal(e.data().results.cpu.status, 'fail');
  assert.match(e.data().results.cpu.detail, /reached 96/);
});

test('a test cut off by a restart is a fail, by the app closing is not', () => {
  for (const [boot, status] of [[2000, 'fail'], [0, 'none']]) {
    const dir = temp();
    fs.writeFileSync(path.join(dir, 'tests.json'), JSON.stringify({ running: { id: 'cpu', since: 1000 } }));
    assert.equal(engine({ dir, bootTime: () => boot }).e.data().results.cpu.status, status);
  }
});

test('one stick on its own is remembered by its serial', async () => {
  const f = fake();
  const parts = JSON.parse(await f.ask(d.PARTS));
  parts.sticks = [parts.sticks[0]];
  const { e } = engine({ ask: async (s) => (s === d.PARTS ? JSON.stringify(parts) : f.ask(s)) });
  await e.start(['ram'], 'full');
  assert.equal(e.data().sticks.AB12CD34.status, 'fail');
});

test('one blue screen seen twice is counted once', () => {
  const list = d.crashList({ crashes: [{ time: 1000000, text: '0x0000001a (0x1)' }], power: [{ time: 1000500, code: 26 }, { time: 1, code: 0 }] }, [{ time: 1001000, code: 26 }]);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'MEMORY_MANAGEMENT');
});

test('the report escapes what it is given and can hide serials', () => {
  const data = { results: {}, sticks: {}, parts: { cpu: '<script>x</script>', sticks: [{ slot: 'A1', serial: 'SER123', size: 1 }], drives: [] } };
  assert.ok(!report(data, [], {}).includes('<script>'));
  assert.ok(report(data, [], {}).includes('SER123'));
  assert.ok(!report(data, [], { hideSerials: true }).includes('SER123'));
});

test('the verdict names what failed its own test before what the crash log suggests', () => {
  const parts = [{ id: 'crashes', title: 'Crash history' }, { id: 'ram', title: 'RAM' }, { id: 'drive:0', title: 'Drive 0' }];
  assert.equal(d.verdict(parts, {}), null);
  const log = { status: 'fail', next: 'n', part: 'RAM or driver' };
  assert.deepEqual([d.verdict(parts, { crashes: log }).part, d.verdict(parts, { crashes: log }).suspected], ['RAM or driver', true]);
  const both = d.verdict(parts, { crashes: log, ram: { status: 'fail', next: 'r' }, 'drive:0': { status: 'fail', next: 'back up' } });
  assert.deepEqual([both.part, both.next, both.also, both.fail], ['Drive 0', 'back up', ['RAM'], 3]);
  assert.equal(d.verdict(parts, { ram: { status: 'none' } }).part, null);
});

test('the stick guide walks through each stick and keeps a failure', async () => {
  const f = fake();
  const all = JSON.parse(await f.ask(d.PARTS));
  let fitted = all.sticks, errors = 5;
  const { e } = engine({
    ask: async (s) => (s === d.PARTS ? JSON.stringify({ ...all, sticks: fitted }) : f.ask(s)),
    openRunner: async () => ({ send: async () => ({ done: true, errors, tested: 1e9, total: 2e9 }), close() {} }),
  });
  await e.start(['ram'], 'full');
  assert.deepEqual(e.view().guide.step, { test: false, serial: 'AB12CD34' });
  fitted = [all.sticks[0]];
  await e.loadParts();
  assert.deepEqual(e.view().guide.step, { test: true, serial: 'AB12CD34' });
  await e.start(['ram'], 'full');
  errors = 0;
  await e.start(['ram'], 'quick');
  const guide = e.view().guide;
  assert.deepEqual(guide.faulty, ['AB12CD34']);
  assert.deepEqual(guide.step, { test: false, serial: 'AB12CD35' });
  e.clear();
  assert.equal(e.view().guide, null);
});

test('the temperature limits can only be lowered', () => {
  const { clean } = require('../src/core/settings');
  assert.deepEqual([clean({ testCpuMax: 200, testGpuMax: 200 }).testCpuMax, clean({ testGpuMax: 200 }).testGpuMax, clean({ testCpuMax: 80 }).testCpuMax], [95, 90, 80]);
});

test('every failure is explained, with what was found', async () => {
  const { e } = engine();
  e.reading(cool);
  await e.start(['crashes', 'ram'], 'quick');
  const { explained } = e.view();
  assert.deepEqual(Object.keys(explained).sort(), ['crashes', 'ram']);
  assert.match(explained.crashes.what, /3 different stop codes/);
  assert.ok(explained.crashes.found.some((x) => x.includes('MEMORY_MANAGEMENT')) && explained.crashes.found.some((x) => x.includes('Example display driver')));
  assert.ok(explained.ram.found.some((x) => x.includes('1 bit position')));
  assert.ok(explained.ram.steps.some((x) => x.includes('one stick at a time')));
  assert.ok(report(e.data(), e.view().components, {}).includes('What is wrong'));
});

test('every stop code has a plain meaning, and heat is explained as cooling', () => {
  const { MEANING, explain } = require('../src/core/explain');
  for (const code of Object.keys(d.STOPS)) assert.ok(MEANING[code], `no meaning for ${code}`);
  const data = { results: { cpu: { status: 'fail', detail: 'Stopped: CPU reached 96\u00b0C' } } };
  assert.match(explain('cpu', data, 'CPU').what, /temperature reached its limit/);
  assert.equal(explain('cpu', { results: { cpu: { status: 'none' } } }, 'CPU'), null);
});

test('nothing is listed that the PC does not have', () => {
  const { e } = engine();
  const ids = () => e.view().components.map((c) => c.id);
  e.devices({ speakers: true, microphone: false });
  assert.ok(ids().includes('speakers') && !ids().includes('microphone'));
});

test('a PC with no battery is not asked to test one', async () => {
  const { e } = engine();
  await e.loadParts();
  assert.ok(!e.view().components.some((c) => c.id === 'battery'));
});

test('a fan that stops under load is a fail; no fan reading is never a pass', async () => {
  const run = async (speeds) => {
    const { e, f } = engine();
    const fan = (value, name = 'Fan 1') => [{ kind: 'fan', device: 'Board', name, value }];
    e.reading(cool, fan(speeds.before));
    f.slow = 'cpu';
    const running = e.start(['cooling'], 'full');
    let n = 0;
    const feed = setInterval(() => { e.reading(cool, fan(speeds.during)); if (++n > 40) f.slow = null; }, 5);
    await running;
    clearInterval(feed);
    return e.data().results.cooling;
  };
  const stopped = await run({ before: 900, during: 0 });
  assert.equal(stopped.status, 'fail');
  assert.match(stopped.detail, /Fan stopped under load/);
  assert.equal((await run({ before: 900, during: 1400 })).status, 'pass');
  assert.equal((await run({ before: 0, during: 0 })).status, 'none', 'an empty header counted as a fan');
});
