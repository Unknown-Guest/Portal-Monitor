const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const d = require('../src/core/diagnose');
const { createLinux } = require('../src/core/linux');
const { createEngine } = require('../src/core/engine');

// A made-up /sys and /proc, and made-up answers from the Linux tools.
function machine(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linux-'));
  const put = (p, text) => { const f = path.join(root, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  put('proc/cpuinfo', 'model name\t: Example CPU\n');
  put('sys/class/dmi/id/board_vendor', 'Example\n');
  put('sys/class/dmi/id/board_name', 'B650\n');
  put('sys/class/dmi/id/bios_date', '08/14/2026\n');
  put('sys/class/hwmon/hwmon0/name', 'k10temp\n');
  put('sys/class/hwmon/hwmon0/temp1_input', '61000\n');
  put('sys/class/hwmon/hwmon0/temp1_label', 'Tctl\n');
  put('sys/class/hwmon/hwmon1/name', 'nct6775\n');
  put('sys/class/hwmon/hwmon1/fan2_input', '900\n');
  put('sys/bus/usb/devices/1-3/idVendor', '1234\n');
  put('sys/bus/usb/devices/1-3/product', 'Stick\n');
  put('sys/bus/usb/devices/1-4/bDeviceClass', '09\n');
  const answers = {
    dmidecode: 'Memory Device\n\tSize: 16 GB\n\tLocator: DIMM 1\n\tBank Locator: BANK 0\n\tSpeed: 6000 MT/s\n\tSerial Number: AB12\n\tPart Number: EX16\n\tConfigured Memory Speed: 4800 MT/s\n\nMemory Device\n\tSize: No Module Installed\n\tLocator: DIMM 2\n',
    lspci: '01:00.0 "VGA compatible controller" "NVIDIA Corporation" "Example GPU" -r01 "" ""\n00:1f.3 "Audio device" "x" "y"\n',
    lsblk: JSON.stringify({ blockdevices: [{ name: 'nvme0n1', path: '/dev/nvme0n1', type: 'disk', size: 1e12, model: 'Example SSD', serial: 'S1', tran: 'nvme', rota: false, children: [{ name: 'nvme0n1p3', path: '/dev/nvme0n1p3', fstype: extra.fstype || 'ext4' }] },
      { name: 'sda', path: '/dev/sda', type: 'disk', size: 16e9, model: 'USB stick', tran: 'usb', rota: true }, { name: 'loop0', path: '/dev/loop0', type: 'disk', size: 5 }] }),
    smartctl: JSON.stringify({ smart_status: { passed: true }, nvme_smart_health_information_log: { percentage_used: 4, media_errors: 0 }, power_on_time: { hours: 90 } }),
  };
  return createLinux({ root, run: async (cmd) => ({ ok: true, out: answers[cmd] || '' }) });
}

test('parts, temperatures and USB ports are read from Linux', async () => {
  const linux = machine();
  const parts = await linux.parts();
  assert.equal(parts.cpu, 'Example CPU');
  assert.deepEqual(parts.sticks.map((s) => [s.serial, s.speed, s.size]), [['AB12', 4800, 16 * 1024 ** 3]]);
  assert.equal(parts.bios.date, '2026-08-14');
  assert.equal(parts.gpus[0].name, 'NVIDIA Example GPU');
  assert.deepEqual(parts.drives.map((x) => [x.path, x.bus]), [['/dev/nvme0n1', 'NVME'], ['/dev/sda', 'USB']]);
  const now = linux.sensors();
  assert.equal(now.values.cpuTemp, 61);
  assert.equal(now.values.gpuTemp, null);
  assert.ok(now.sensors.some((s) => s.kind === 'fan' && s.value === 900));
  assert.deepEqual(JSON.parse(await linux.ask(d.USB)).map((x) => [x.name, x.port]), [['Stick', 'Port 3, hub 1']]);
});

test('the stick itself is not tested, and a locked or unread Windows drive is never a pass', async () => {
  for (const [fstype, words] of [['BitLocker', /BitLocker/], ['ext4', /No Windows drive/]]) {
    const linux = machine({ fstype });
    const engine = createEngine({ usb: true, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'usb-')), ask: linux.ask, bootTime: () => 0, limits: () => ({ cpu: 95, gpu: 90 }),
      openRunner: () => linux.runner({ program: '/nowhere' }), gpu: { stop() {} } });
    await engine.start(['crashes', 'drive:0'], 'quick');
    const { crashes } = engine.data().results;
    assert.equal(crashes.status, 'none');
    assert.match(crashes.detail, words);
    assert.match(engine.data().results['drive:0'].detail, /4% worn/);
    const ids = engine.view().components.map((c) => c.id);
    assert.ok(ids.includes('drive:0') && !ids.includes('drive:1') && !ids.includes('files'));
  }
});

test('blue screen files are judged on their own', () => {
  const r = d.dumpFiles({ windows: 1, dumps: [{ time: 1, code: 0x1a }] });
  assert.equal(r.status, 'fail');
  assert.equal(r.part, 'RAM');
  assert.equal(d.dumpFiles({ windows: 1, dumps: [] }).status, 'none');
});

test('the Windows drive is read with whichever NTFS driver the kernel has', async () => {
  const tried = [];
  const linux = createLinux({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'linux-')), run: async (cmd, args) => {
    if (cmd === 'lsblk') return { ok: true, out: JSON.stringify({ blockdevices: [{ type: 'disk', tran: 'nvme', children: [{ path: '/dev/x', fstype: 'ntfs' }] }] }) };
    if (cmd === 'mount') { tried.push([args[1], args[3].split(',')[0]]); return { ok: args[1] === 'ntfs', out: '' }; }
    return { ok: true, out: '' };
  } });
  const answer = await linux.windows(fs.mkdtempSync(path.join(os.tmpdir(), 'mount-')));
  assert.deepEqual(tried, [['ntfs3', 'ro'], ['ntfs', 'ro']]);
  assert.equal(answer.unread, 0);
});
