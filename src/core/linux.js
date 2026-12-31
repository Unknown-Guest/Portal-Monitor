// What the USB system can tell about the PC it has started. Reads only. Windows drives are mounted
// read-only, just long enough to copy the front of each blue screen dump.
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const d = require('./diagnose');

const exec = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 120000, maxBuffer: 16 << 20 }, (err, out) => resolve({ ok: !err, out: String(out || '') })));

function createLinux({ root = '/', run = exec } = {}) {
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
    const drives = (await disks()).filter((x) => x.type === 'disk' && x.size >= 64e6 && !/^(loop|ram|zram|fd|sr)/.test(x.name));
    return {
      cpu: read('proc/cpuinfo').match(/model name\s*:\s*(.*)/)?.[1].trim() || '',
      board: `${dmi('board_vendor')} ${dmi('board_name')}`.trim(),
      bios: { version: dmi('bios_version'), date: dmi('bios_date').replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2'), secureBoot: secureBoot() },
      sticks: await sticks(),
      gpus: await gpus(),
      drives: drives.map((x, i) => ({ id: i, path: x.path, model: String(x.model || x.name).trim(), serial: String(x.serial || '').trim(), size: x.size,
        type: x.rota ? 'HDD' : 'SSD', bus: String(x.tran || '').toUpperCase(), health: '' })),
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
  async function network() {
    const adapters = list('sys/class/net').filter((n) => fs.existsSync(at(`sys/class/net/${n}/device`))).map((n) => {
      const speed = Number(read(`sys/class/net/${n}/speed`));
      return { name: n, up: read(`sys/class/net/${n}/carrier`) === '1', speed: speed > 0 ? `${speed} Mbps` : '' };
    });
    return { adapters, router: null };
  }

  function battery() {
    return { batteries: list('sys/class/power_supply').filter((n) => n.startsWith('BAT')).map((n) => {
      const value = (what) => Number(read(`sys/class/power_supply/${n}/energy_${what}`) || read(`sys/class/power_supply/${n}/charge_${what}`));
      return { design: value('full_design'), full: value('full'), cycles: Number(read(`sys/class/power_supply/${n}/cycle_count`)) };
    }) };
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
      out.push({ id: drive.id, health: s.smart_status?.passed === false ? 'Unhealthy' : 'Healthy', wear: nvme?.percentage_used ?? null,
        temp: s.temperature?.current ?? null, readErrors: nvme?.media_errors ?? attribute(198) ?? 0, writeErrors: 0, hours: s.power_on_time?.hours ?? null });
    }
    return out;
  }

  // ---------- Windows' blue screen dumps ----------
  async function dumps(mountAt = '/mnt/pm-windows') {
    const answer = { windows: 0, locked: 0, dumps: [] };
    const volumes = (await disks()).flatMap((disk) => (disk.children || [disk]).map((v) => ({ ...v, tran: disk.tran })));
    for (const volume of volumes) {
      if (/bitlocker/i.test(volume.fstype || '')) { answer.locked++; continue; }
      if (volume.fstype !== 'ntfs') continue;
      fs.mkdirSync(mountAt, { recursive: true });
      if (!(await run('mount', ['-t', 'ntfs3', '-o', 'ro,noexec,nosuid,nodev', volume.path, mountAt])).ok) continue;
      try {
        const windows = fs.readdirSync(mountAt).find((n) => n.toLowerCase() === 'windows');
        if (!windows) continue;
        answer.windows++;
        const folder = fs.readdirSync(path.join(mountAt, windows)).find((n) => n.toLowerCase() === 'minidump');
        if (!folder) continue;
        for (const name of fs.readdirSync(path.join(mountAt, windows, folder)).filter((n) => /\.dmp$/i.test(n))) {
          const file = path.join(mountAt, windows, folder, name);
          const head = Buffer.alloc(0x60);
          const handle = fs.openSync(file, 'r');
          try { fs.readSync(handle, head, 0, head.length, 0); } finally { fs.closeSync(handle); }
          if (head.toString('latin1', 0, 8) === 'PAGEDU64') answer.dumps.push({ time: Math.round(fs.statSync(file).mtimeMs), code: head.readUInt32LE(0x38), file: name });
        }
      } finally { await run('umount', [mountAt]); }
    }
    answer.dumps.sort((a, b) => b.time - a.time).splice(20);
    return answer;
  }

  // Stands where PowerShell stands on Windows: the same questions, answered in the same shape.
  async function ask(script) {
    if (script === d.PARTS) return JSON.stringify(await parts());
    if (script === d.NETWORK) return JSON.stringify(await network());
    if (script === d.BATTERY) return JSON.stringify(battery());
    if (script === d.USB) return JSON.stringify(usb());
    if (script === d.HISTORY) return JSON.stringify({ crashes: [], power: [], whea: [], updates: [], disk: 0, memory: [], ...await dumps() });
    throw new Error('Not available from USB');
  }

  // Stands where the Windows test helper stands.
  async function runner({ program }) {
    let child = null, waiting = null, text = '', closed = false;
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
    return {
      send: async (command, progress = () => {}) => {
        if (closed) throw new Error('The test stopped');
        const [kind, id, limit] = command.split(' ');
        const drives = (await parts()).drives;
        if (kind === 'health') return { done: true, drives: await health(drives) };
        if (kind !== 'cpu' && kind !== 'ram' && kind !== 'read') throw new Error('Unknown test');
        let line = command;
        if (kind === 'read') {
          const drive = drives.find((x) => x.id === Number(id) && x.bus !== 'USB');
          if (!drive) throw new Error('No such drive');
          line = `read ${drive.path} ${Number(limit)}`;
        }
        if (!child) begin();
        return new Promise((resolve, reject) => { waiting = { resolve, reject, progress }; child.stdin.write(`${line}\n`); });
      },
      close: () => { closed = true; child?.kill('SIGKILL'); const w = waiting; waiting = null; w?.reject(new Error('The test stopped')); },
    };
  }

  return { ask, runner, sensors, parts, dumps };
}
module.exports = { createLinux };
