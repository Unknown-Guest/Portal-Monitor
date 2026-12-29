// Runs on a real Windows PC with Portal Monitor installed (the build machine). Checks the parts that
// cannot be faked: the service's readings, startup switches and the Ctrl+Shift+Esc setting.
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const assert = require('assert');
const ps = require('../../src/core/powershell');
const startup = require('../../src/core/startup');
const taskmgr = require('../../src/core/taskmgr');
const driver = require('../../src/core/driver');
const { group, headline } = require('../../src/core/apps');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exe = path.join(process.env.ProgramFiles, 'Portal Monitor', 'Portal Monitor.exe');
const KEY = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\taskmgr.exe';
const debuggerValue = async () => (await ps.run(`(Get-ItemProperty -LiteralPath ${ps.quote(KEY)} -ErrorAction SilentlyContinue).Debugger\nexit 0`)).trim();

async function readings() {
  const frames = [];
  const socket = net.connect('\\\\.\\pipe\\PortalMonitorSensors');
  let rest = '';
  socket.setEncoding('utf8');
  socket.on('data', (d) => { const parts = (rest + d).split('\n'); rest = parts.pop(); parts.forEach((l) => frames.push(JSON.parse(l))); });
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  // Make some disk and network traffic of our own to be seen.
  const server = net.createServer((c) => c.resume()).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const client = net.connect(server.address().port, '127.0.0.1');
  const file = path.join(os.tmpdir(), 'monitor-check.bin');
  const block = Buffer.alloc(4 * 1024 * 1024, 7);
  for (let i = 0; i < 40; i++) {
    const fd = fs.openSync(file, 'w'); fs.writeSync(fd, block); fs.fsyncSync(fd); fs.closeSync(fd);
    client.write(block.subarray(0, 256 * 1024));
    await sleep(250);
  }
  client.destroy(); server.close(); socket.destroy(); fs.rmSync(file, { force: true });
  assert.ok(frames.length >= 5, `only ${frames.length} readings`);
  const last = frames[frames.length - 1];
  const mine = frames.map((f) => f.procs.find((p) => p.pid === process.pid)).filter(Boolean);
  const v = headline(last);
  console.log(JSON.stringify({ admin: last.admin, driver: last.driver, processes: last.procs.length, apps: group(last.procs).length, sensors: last.sensors, values: v }));
  assert.ok(last.sys.cpuMhz > 500, 'no processor speed');
  assert.ok(last.admin, 'the service is not running as admin');
  assert.ok(last.procs.length > 20 && last.sys.ramTotal > 1e9);
  assert.ok(mine.length && mine.some((p) => p.mem > 1e6 && p.path.toLowerCase().endsWith('node.exe')), 'own process not read properly');
  assert.ok(mine.some((p) => p.disk > 0), 'no per-app disk figure');
  assert.ok(mine.some((p) => p.net > 0), 'no per-app network figure');
  assert.ok(last.procs.some((p) => p.critical), 'no critical process marked');
  assert.ok(v.cpu >= 0 && v.cpu <= 100 && v.ram > 0);
}

async function startups() {
  const run = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  // A fresh Windows account may not have the list yet.
  await ps.run(`if (-not (Test-Path ${ps.quote(run)})) { New-Item -Path ${ps.quote(run)} -Force | Out-Null }\nexit 0`);
  await ps.run(`New-ItemProperty -LiteralPath ${ps.quote(run)} -Name "Monitor O'Check" -Value '"C:\\Windows\\notepad.exe"' -Force | Out-Null`);
  const find = async () => (await startup.list()).find((s) => s.name === "Monitor O'Check");
  let item = await find();
  assert.ok(item?.on && item.path === 'C:\\Windows\\notepad.exe', JSON.stringify(item));
  await startup.set(item, false);
  assert.equal((await find()).on, false);
  await startup.set(item, true);
  assert.equal((await find()).on, true);
  await ps.run(`Remove-ItemProperty -LiteralPath ${ps.quote(run)} -Name "Monitor O'Check"`);
}

// Fetches and installs the real driver, as the Install button does (the build machine is already admin).
async function driverInstall() {
  await assert.rejects(ps.run(driver.script(driver.URL, '0'.repeat(64))), (e) => /Not the expected file/.test(e.cause));
  await driver.install(ps.run);
  const there = await ps.run("Test-Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\PawnIO'");
  assert.equal(there.trim(), 'True', 'the driver is not there after installing');
  await sleep(5000);
  assert.equal((await ps.run('(Get-Service PortalMonitorSensors).Status')).trim(), 'Running');
}

async function shortcut() {
  assert.equal(await debuggerValue(), '');
  await taskmgr.set(exe, true);
  assert.ok(await taskmgr.status(exe));
  await taskmgr.set(exe, false);
  assert.equal(await debuggerValue(), '');
  // Another program's choice is kept and put back.
  await ps.run(`New-Item -Path ${ps.quote(KEY)} -Force | Out-Null\nNew-ItemProperty -LiteralPath ${ps.quote(KEY)} -Name Debugger -Value 'C:\\other.exe' -Force | Out-Null`);
  await taskmgr.set(exe, true);
  await taskmgr.set(exe, false);
  assert.equal(await debuggerValue(), 'C:\\other.exe');
  await ps.run(`Remove-ItemProperty -LiteralPath ${ps.quote(KEY)} -Name Debugger`);
}

(async () => {
  if (process.argv[2] === 'on') { await taskmgr.set(exe, true); assert.ok(await taskmgr.status(exe)); return; }
  if (process.argv[2] === 'gone') { assert.equal(await debuggerValue(), '', 'uninstalling left Task Manager replaced'); return; }
  for (const part of [readings, startups, driverInstall, readings, shortcut]) {
    console.log(`checking ${part.name}`);
    await part();
  }
  console.log('windows checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
