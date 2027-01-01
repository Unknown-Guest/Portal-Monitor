// What the USB system can tell about the PC it has started. Reads only. Windows drives are mounted
// read-only, just long enough to copy the front of each blue screen dump.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');
const d = require('./diagnose');
const { faults } = require('./faults');
const { events } = require('./windows');

const exec = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 120000, maxBuffer: 256 << 20 }, (err, out) => resolve({ ok: !err, out: String(out || '') })));

// A tool that runs for a set time. Stopping the test kills it.
const tool = (cmd, args) => {
  let child, out = '';
  const done = new Promise((resolve) => {
    child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (c) => { out = (out + c).slice(-200000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', () => resolve({ code: null, out }));
    child.on('close', (code) => resolve({ code, out }));
  });
  return { done, kill: () => child.kill('SIGKILL') };
};

function createLinux({ root = '/', run = exec, launch = tool, wait = (ms) => new Promise((r) => setTimeout(r, ms)), uptime = () => os.uptime() } = {}) {
  const at = (p) => path.join(root, p);
  const read = (p) => { try { return fs.readFileSync(at(p), 'utf8').trim(); } catch { return ''; } };
  const list = (p) => { try { return fs.readdirSync(at(p)).sort(); } catch { return []; } };
  const json = async (cmd, args) => { try { return JSON.parse((await run(cmd, args)).out); } catch { return null; } };
  const dmi = (name) => read(`sys/class/dmi/id/${name}`);

  function secureBoot() {
    const file = list('sys/firmware/efi/efivars').find((f) => f.startsWith('SecureBoot-'));
    if (!file) return null;
    try { const b = fs.readFileSync(at(`sys/firmware/efi/efivars/${file}`)); return b[b.length - 1] === 1; } catch { return null; }
  }

  async function sticks() {
    const out = (await run('dmidecode', ['-t', '17'])).out;
    return out.split(/\n\s*\n/).filter((block) => /Memory Device/.test(block)).map((block) => {
      const field = (name) => block.match(new RegExp(`^\\s*${name}:\\s*(.*)$`, 'm'))?.[1].trim() || '';
      const size = field('Size').match(/^(\d+)\s*(MB|GB)/);
      return size && { slot: `${field('Locator')} ${field('Bank Locator')}`.trim(), size: Number(size[1]) * (size[2] === 'GB' ? 1024 ** 3 : 1024 ** 2),
        maker: field('Manufacturer'), part: field('Part Number'), serial: field('Serial Number'),
        speed: parseInt(field('Configured Memory Speed'), 10) || null, rated: parseInt(field('Speed'), 10) || null };
    }).filter(Boolean);
  }

  async function disks() {
    const tree = await json('lsblk', ['-J', '-b', '-o', 'NAME,PATH,TYPE,SIZE,MODEL,SERIAL,TRAN,ROTA,FSTYPE']);
    return d.list(tree?.blockdevices);
  }

  async function gpus() {
    const out = (await run('lspci', ['-mm'])).out;
    return out.split('\n').filter((l) => /"(VGA compatible controller|3D controller|Display controller)"/.test(l)).map((l) => {
      const parts = [...l.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
      return { name: `${parts[1]} ${parts[2]}`.replace(/ Corporation| Advanced Micro Devices, Inc\./g, '').trim(), memory: 0, driver: '' };
    });
  }

  // Internal drives only are tested: anything on USB, including this stick, is marked so.
  async function parts() {
    const drives = (await disks()).filter((x) => (x.type === 'disk' || (x.type === 'rom' && x.fstype)) && x.size >= 64e6 && !/^(loop|ram|zram|fd)/.test(x.name));
    return {
      cpu: read('proc/cpuinfo').match(/model name\s*:\s*(.*)/)?.[1].trim() || '',
      board: `${dmi('board_vendor')} ${dmi('board_name')}`.trim(),
      bios: { version: dmi('bios_version'), date: dmi('bios_date').replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2'), secureBoot: secureBoot() },
      sticks: await sticks(),
      gpus: await gpus(),
      drives: drives.map((x, i) => ({ id: i, path: x.path, model: String(x.model || x.name).trim(), serial: String(x.serial || '').trim(), size: x.size,
        type: x.type === 'rom' ? 'Disc' : x.rota ? 'HDD' : 'SSD', bus: String(x.tran || '').toUpperCase(), health: '' })),
      boardSerial: dmi('board_serial'),
      screens: list('sys/class/drm').filter((n) => read(`sys/class/drm/${n}/status`) === 'connected').map((n) => n.replace(/^card\d+-/, '')),
      links: list('sys/bus/pci/devices').filter((n) => read(`sys/bus/pci/devices/${n}/class`).startsWith('0x03')).map((n) => {
        const width = read(`sys/bus/pci/devices/${n}/current_link_width`), most = read(`sys/bus/pci/devices/${n}/max_link_width`);
        return Number(width) > 0 ? `x${width} of x${most}` : null;
      }).filter(Boolean),
      faults: [],
      battery: list('sys/class/power_supply').some((n) => n.startsWith('BAT')),
    };
  }

  // ---------- temperatures and fans ----------
  function sensors() {
    const found = [];
    for (const chip of list('sys/class/hwmon')) {
      const dir = `sys/class/hwmon/${chip}`, name = read(`${dir}/name`);
      const files = list(dir);
      for (const f of files) {
        const m = f.match(/^(temp|fan)(\d+)_input$/);
        if (!m) continue;
        const raw = Number(read(`${dir}/${f}`));
        if (!Number.isFinite(raw)) continue;
        const label = read(`${dir}/${m[1]}${m[2]}_label`) || `${m[1] === 'fan' ? 'Fan' : 'Temperature'} ${m[2]}`;
        if (m[1] === 'fan') found.push({ group: name, kind: 'fan', device: name, name: label, value: raw });
        else if (raw > 0) found.push({ group: name, kind: 'temp', device: name, name: label, value: raw / 1000 });
      }
    }
    const hottest = (chips, labels) => {
      for (const chip of chips) {
        const mine = found.filter((s) => s.kind === 'temp' && s.device === chip);
        if (!mine.length) continue;
        const preferred = mine.filter((s) => labels.test(s.name));
        return Math.max(...(preferred.length ? preferred : mine).map((s) => s.value));
      }
      return null;
    };
    return { values: { cpuTemp: hottest(['k10temp', 'coretemp', 'zenpower'], /^(Tctl|Package)/), gpuTemp: hottest(['amdgpu', 'nouveau', 'i915', 'xe'], /^(edge|Temperature 1|pkg)/) }, sensors: found };
  }

  // ---------- the other questions ----------
  // The stick joins nothing. A port is switched on with addresses and ARP off, so it can see a cable
  // without a single packet of ours leaving, and Wi-Fi is only listened to.
  async function network() {
    const names = list('sys/class/net').filter((n) => fs.existsSync(at(`sys/class/net/${n}/device`)));
    const wireless = (n) => fs.existsSync(at(`sys/class/net/${n}/wireless`)) || fs.existsSync(at(`sys/class/net/${n}/phy80211`));
    const adapters = [];
    for (const n of names) {
      const wifi = wireless(n);
      let networks = null, up = false, speed = '';
      if (wifi) {
        await run('ip', ['link', 'set', n, 'up']);
        const scan = await run('iw', ['dev', n, 'scan', 'passive']);
        if (scan.ok) networks = (scan.out.match(/^BSS /gm) || []).length;
      } else {
        const quiet = (await run('sysctl', ['-w', `net.ipv6.conf.${n}.disable_ipv6=1`])).ok && (await run('ip', ['link', 'set', n, 'arp', 'off'])).ok;
        if (quiet && (await run('ip', ['link', 'set', n, 'up'])).ok) await wait(4000);
        up = read(`sys/class/net/${n}/carrier`) === '1';
        const mbps = Number(read(`sys/class/net/${n}/speed`));
        if (up && mbps > 0) speed = `${mbps} Mbps`;
      }
      adapters.push({ name: n, wifi, up, speed, networks });
    }
    return { adapters, bluetooth: list('sys/class/bluetooth').length, router: null };
  }

  function battery() {
    return { batteries: list('sys/class/power_supply').filter((n) => n.startsWith('BAT')).map((n) => {
      const value = (what) => Number(read(`sys/class/power_supply/${n}/energy_${what}`) || read(`sys/class/power_supply/${n}/charge_${what}`));
      return { design: value('full_design'), full: value('full'), cycles: Number(read(`sys/class/power_supply/${n}/cycle_count`)) };
    }), charger: list('sys/class/power_supply').filter((n) => read(`sys/class/power_supply/${n}/type`) === 'Mains').map((n) => read(`sys/class/power_supply/${n}/online`) === '1')[0] ?? null };
  }

  function usb() {
    return list('sys/bus/usb/devices').filter((n) => /^\d+-[\d.]+$/.test(n)).map((n) => {
      const dir = `sys/bus/usb/devices/${n}`;
      if (read(`${dir}/bDeviceClass`) === '09') return null;   // a hub
      const [bus, ports] = n.split('-');
      return { id: `${read(`${dir}/idVendor`)}:${read(`${dir}/idProduct`)}:${read(`${dir}/serial`)}`, name: `${read(`${dir}/manufacturer`)} ${read(`${dir}/product`)}`.trim() || 'USB device', port: `Port ${ports}, hub ${bus}` };
    }).filter(Boolean);
  }

  // ---------- drives ----------
  async function health(drives) {
    const out = [];
    for (const drive of drives) {
      const s = await json('smartctl', ['-j', '-a', drive.path]);
      if (!s?.smart_status && !s?.nvme_smart_health_information_log) continue;
      const nvme = s.nvme_smart_health_information_log;
      const attribute = (id) => d.list(s.ata_smart_attributes?.table).find((a) => a.id === id)?.raw?.value;
      out.push({ id: drive.id, health: s.smart_status?.passed === false || nvme?.critical_warning > 0 ? 'Unhealthy' : 'Healthy', wear: nvme?.percentage_used ?? null,
        moved: attribute(5) ?? 0, pending: attribute(197) ?? 0,
        temp: s.temperature?.current ?? null, readErrors: nvme?.media_errors ?? attribute(198) ?? 0, writeErrors: 0, hours: s.power_on_time?.hours ?? null });
    }
    return out;
  }

  // The drive's own short self-test: the drive checks itself and nothing on it is written.
  async function selftest(drive, progress, stopped) {
    if (!(await run('smartctl', ['-t', 'short', drive.path])).ok) return { done: true, passed: null };
    for (let i = 0; i < 120 && !stopped(); i++) {
      await wait(5000);
      const s = await json('smartctl', ['-j', '-a', drive.path]);
      const ata = s?.ata_smart_data?.self_test?.status, nvme = s?.nvme_self_test_log;
      const running = nvme ? (nvme.current_self_test_operation?.value || 0) !== 0 : (ata?.value >> 4) === 15;
      progress({ progress: Math.min(95, i * 4), left: null });
      if (running) continue;
      if (nvme) { const code = nvme.table?.[0]?.self_test_result?.value; return { done: true, passed: code === undefined ? null : code === 0 ? true : code >= 5 ? false : null }; }
      return { done: true, passed: ata?.passed ?? null };
    }
    return { done: true, passed: null };
  }

  // ---------- what Windows left behind ----------
  const inside = (folder, ...names) => names.reduce((at_, name) => {
    if (!at_) return null;
    try { const found = fs.readdirSync(at_).find((n) => n.toLowerCase() === name.toLowerCase()); return found ? path.join(at_, found) : null; } catch { return null; }
  }, folder);

  // Kernels differ in which NTFS driver they carry, so each is tried in turn, always read-only.
  async function mounted(mountAt, volume, types, use) {
    fs.mkdirSync(mountAt, { recursive: true });
    for (const type of types) {
      if (!(await run('mount', ['-t', type, '-o', 'ro,noexec,nosuid,nodev', volume.path, mountAt])).ok) continue;
      try { await use(); } finally { await run('umount', [mountAt]); }
      return true;
    }
    return false;
  }

  // Windows drives are mounted read-only, just long enough to read.
  async function windows(mountAt = '/mnt/pm-windows') {
    const answer = { windows: 0, locked: 0, unread: 0, loader: null, system: null, free: null, events: 0, dumps: [], crashes: [], power: [], whea: [], disk: 0, memory: [], newest: 0 };
    const volumes = (await disks()).flatMap((disk) => (disk.children || [disk]).map((v) => ({ ...v, tran: disk.tran }))).filter((v) => v.tran !== 'usb');
    for (const volume of volumes) {
      if (/bitlocker/i.test(volume.fstype || '')) { answer.locked++; continue; }
      if (volume.fstype === 'vfat') {
        await mounted(mountAt, volume, ['vfat'], async () => { if (inside(mountAt, 'EFI', 'Microsoft', 'Boot', 'bootmgfw.efi')) answer.loader = true; else answer.loader ||= false; });
        continue;
      }
      if (volume.fstype !== 'ntfs') continue;
      const opened = await mounted(mountAt, volume, ['ntfs3', 'ntfs', 'ntfs-3g'], async () => {
        if (!inside(mountAt, 'Windows')) return;
        const system = inside(mountAt, 'Windows', 'System32');
        answer.windows++;
        answer.system = !!(system && inside(system, 'winload.efi'));
        try { const s = fs.statfsSync(mountAt); answer.free = s.bavail * s.bsize; } catch {}
        const folder = inside(mountAt, 'Windows', 'Minidump');
        for (const name of folder ? fs.readdirSync(folder).filter((n) => /\.dmp$/i.test(n)) : []) {
          const file = path.join(folder, name), head = Buffer.alloc(0x60);
          const handle = fs.openSync(file, 'r');
          try { fs.readSync(handle, head, 0, head.length, 0); } finally { fs.closeSync(handle); }
          if (head.toString('latin1', 0, 8) === 'PAGEDU64') answer.dumps.push({ time: Math.round(fs.statSync(file).mtimeMs), code: head.readUInt32LE(0x38), file: name });
        }
        const log = system && inside(system, 'winevt', 'Logs', 'System.evtx');
        if (!log) return;
        const out = await run('evtxexport', ['-f', 'xml', log]);
        if (!out.ok) return;
        const found = events(out.out);
        answer.events += found.total;
        for (const key of ['crashes', 'power', 'whea', 'memory']) answer[key].push(...found[key]);
        answer.disk += found.disk;
        answer.newest = Math.max(answer.newest, found.newest);
      });
      if (!opened) answer.unread++;
    }
    answer.dumps.sort((a, b) => b.time - a.time).splice(20);
    return answer;
  }

  // Hardware errors the kernel logs from now until the returned function is called.
  function watch() {
    const from = uptime();
    return async () => faults((await run('dmesg', [])).out, from);
  }

  // Stands where PowerShell stands on Windows: the same questions, answered in the same shape.
  async function ask(script) {
    if (script === d.PARTS) return JSON.stringify(await parts());
    if (script === d.NETWORK) return JSON.stringify(await network());
    if (script === d.BATTERY) return JSON.stringify(battery());
    if (script === d.USB) return JSON.stringify(usb());
    if (script === d.HISTORY) return JSON.stringify({ updates: [], ...await windows() });
    throw new Error('Not available from USB');
  }

  // Stands where the Windows test helper stands.
  async function runner({ program }) {
    let child = null, waiting = null, text = '', closed = false, extra = null;
    const begin = () => {
      child = spawn(program, [], { stdio: ['pipe', 'pipe', 'ignore'] });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        const lines = (text + chunk).split('\n');
        text = lines.pop();
        for (const line of lines) {
          let m;
          try { m = JSON.parse(line); } catch { continue; }
          const w = waiting;
          if (!w) continue;
          if (m.done || m.error) { waiting = null; if (m.error) w.reject(new Error(m.error)); else w.resolve(m); } else w.progress(m);
        }
      });
      const gone = () => { const w = waiting; waiting = null; child = null; w?.reject(new Error('The test stopped')); };
      child.on('close', gone);
      child.on('error', gone);
      child.stdin.on('error', () => {});
    };
    const helper = (line, progress) => {
      if (!child) begin();
      return new Promise((resolve, reject) => { waiting = { resolve, reject, progress }; child.stdin.write(`${line}\n`); });
    };
    const stopped = () => { if (closed) throw new Error('The test stopped'); };
    // Runs a second tester for a set time, saying how far along it is.
    const timed = async (cmd, args, seconds, progress) => {
      stopped();
      extra = launch(cmd, args);
      const started = Date.now();
      const tick = setInterval(() => { const gone = (Date.now() - started) / 1000; progress(Math.min(1, gone / seconds), Math.max(0, seconds - gone)); }, 500);
      try { return await extra.done; } finally { clearInterval(tick); extra = null; stopped(); }
    };

    // Half the time on our own sums, half on stress-ng's many kinds, each of which checks its answers.
    async function cpu(seconds, progress) {
      const half = Math.max(1, Math.floor(seconds / 2));
      const ours = await helper(`cpu ${half}`, (m) => progress({ progress: m.progress / 2, left: (m.left ?? 0) + half }));
      const other = await timed('stress-ng', ['--cpu', '0', '--cpu-method', 'all', '--verify', '--timeout', `${half}s`], half, (share, left) => progress({ progress: 50 + share * 50, left }));
      const wrong = (other.out.match(/^stress-ng: fail:/gm) || []).length;
      return { ...ours, errors: ours.errors + wrong, other: other.code === 0 || wrong > 0 };
    }

    // The long memory test is followed by stressapptest, which works the memory quite differently.
    async function ram(line, progress) {
      const ours = await helper(line, progress);
      if (line !== 'ram 0 4') return ours;
      const free = Number(read('proc/meminfo').match(/MemAvailable:\s*(\d+)/)?.[1]) / 1024;
      const mb = Math.floor(free - Math.max(512, free / 16));
      if (!(mb >= 64)) return ours;
      const other = await timed('stressapptest', ['-s', '300', '-M', String(mb), '-W'], 300, (share, left) => progress({ progress: share * 100, left }));
      const hits = Number(other.out.match(/Found (\d+) hardware incidents/)?.[1] || 0);
      const failed = hits || (/Status: FAIL/.test(other.out) && /Report Error/.test(other.out) ? 1 : 0);
      return { ...ours, errors: ours.errors + failed, patterns: failed ? [...d.list(ours.patterns), 'stressapptest'] : ours.patterns };
    }

    return {
      send: async (command, progress = () => {}) => {
        stopped();
        const [kind, id, limit] = command.split(' ');
        const drives = (await parts()).drives;
        if (kind === 'health') return { done: true, drives: await health(drives) };
        if (kind === 'cpu') return cpu(Number(id), progress);
        if (kind === 'ram') return ram(command, progress);
        if (kind !== 'read' && kind !== 'selftest') throw new Error('Unknown test');
        const drive = drives.find((x) => x.id === Number(id) && x.bus !== 'USB');
        if (!drive) throw new Error('No such drive');
        if (kind === 'selftest') { const r = await selftest(drive, progress, () => closed); stopped(); return r; }
        return helper(`read ${drive.path} ${Number(limit)}`, progress);
      },
      close: () => { closed = true; extra?.kill(); child?.kill('SIGKILL'); const w = waiting; waiting = null; w?.reject(new Error('The test stopped')); },
    };
  }

  return { ask, runner, sensors, parts, windows, watch };
}
module.exports = { createLinux };
