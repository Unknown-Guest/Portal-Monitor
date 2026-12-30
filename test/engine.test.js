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
