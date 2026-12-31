// A made-up PC for the automated check and for screenshots.
module.exports = () => {
  let n = 0, gone = new Set();
  const M = 1024 ** 2;
  const wave = (base, size, period) => base + size * Math.sin(n / period) + (n % 7);
  const make = (pid, name, cpu, mem, gpu, extra = {}) => ({ pid, parent: 4, name, path: `C:\\Apps\\${name}`, cpu, mem: mem * M, gpu, disk: cpu * 40000, net: cpu * 9000, ...extra });
  const fake = {
    foreground: 4100, looks: 0, taskmgr: false, driver: false,
    startup: [['OneDrive', true, false], ['Steam', true, false], ['Spotify', false, false], ['Audio Service', true, true]].map(([name, on, everyone], id) => ({ id, name, on, everyone, path: '' })),
    end: (pids) => pids.forEach((p) => gone.add(p)),
    // The tests, over the same made-up PC.
    ask: async (script) => {
      const hour = 3600000, t = Date.now();
      const is = (part) => script === require('../src/core/diagnose')[part];
      if (is('PARTS')) return JSON.stringify({ cpu: 'Example CPU 8-Core', board: 'Example B650 board', bios: { version: 'F10', date: '2026-08-14', secureBoot: true },
        sticks: [{ slot: 'DIMM 1 BANK 0', size: 16 * 1024 * M, maker: 'Example', part: 'EX16G6000', serial: 'AB12CD34', speed: 4800, rated: 6000 }, { slot: 'DIMM 1 BANK 1', size: 16 * 1024 * M, maker: 'Example', part: 'EX16G6000', serial: 'AB12CD35', speed: 4800, rated: 6000 }],
        gpus: [{ name: 'Example GPU 16GB', memory: 16 * 1024 * M, driver: '32.0.15' }],
        drives: [{ id: 0, model: 'Example SSD 2TB', serial: 'E1000123', size: 2e12, type: 'SSD', bus: 'NVMe', health: 'Healthy' }], faults: [], battery: false });
      if (is('HISTORY')) return JSON.stringify({ crashes: [{ time: t - 5 * hour, text: '0x0000001a (0x1, 0x2, 0x3, 0x4)' }, { time: t - 30 * hour, text: '0x00000050 (0x1, 0x2, 0x3, 0x4)' }, { time: t - 80 * hour, text: '0x0000012b (0x1, 0x2, 0x3, 0x4)' }], power: [], whea: [], disk: 0, memory: [], updates: [{ time: t - 90 * hour, name: 'Example display driver 32.0' }] });
      const maker = require('../src/core/usbmaker');
      if (script === maker.DRIVES) return JSON.stringify([{ number: 2, id: 'USBSTOR-1', name: 'Example Stick 16GB', size: 15.6e9, letters: ['E'], readOnly: false }, { number: 3, id: 'USBSTOR-2', name: 'Old Stick', size: 1e9, letters: [], readOnly: false }]);
      if (script.includes('PORTALPC')) return String(fake.written += 30);
      if (is('NETWORK')) return JSON.stringify({ adapters: [{ name: 'Example Wi-Fi', up: true, speed: '866.7 Mbps' }], router: true });
      if (is('USB')) {
        const here = [{ id: 'USB\\VID_1\\A', name: 'Example Mouse', port: 'Port 1, hub 1' }];
        if (++fake.looks > 1) here.push({ id: 'USB\\VID_2\\B', name: 'Example Drive', port: 'Port 3, hub 1' });
        return JSON.stringify(here);
      }
      return '{}';
    },
    runner: async () => {
      let stopped = null;
      return {
        send: (command, progress) => new Promise((resolve, reject) => {
          stopped = reject;
          const [kind] = command.split(' ');
          const answer = { dumps: { dumps: [] }, health: { drives: [{ id: 0, health: 'Healthy', wear: 3, hours: 1240, readErrors: 0, writeErrors: 0 }] },
            read: { errors: 0, read: 2e12, total: 2e12 }, files: { result: 'NoErrorsFound' }, cpu: { errors: 0, threads: 16, rounds: 5000 },
            ram: { errors: 37, tested: 22 * 1024 * M, total: 32 * 1024 * M, bits: 1, patterns: ['all ones', 'random data'] } }[kind];
          let at = 0;
          const timer = setInterval(() => {
            if (++at < 4 || fake.slow === kind) return progress({ progress: Math.min(90, at * 20), left: 540 });
            clearInterval(timer);
            resolve({ done: true, ...answer });
          }, 120);
          stopped = () => { clearInterval(timer); reject(new Error('The test stopped')); };
        }),
        close: () => stopped?.(new Error('The test stopped')),
      };
    },
    written: 0, erased: null,
    // The download and the admin part of making a stick.
    fetch: async (url) => {
      const zip = Buffer.alloc(100, 7), sum = require('crypto').createHash('sha256').update(zip).digest('hex');
      if (url.includes('/releases')) return new Response(JSON.stringify([{ tag_name: 'v1.0.1', assets: [] }, { tag_name: 'usb-1.0.3', assets: [{ name: 'PortalMonitorUSB.zip', size: 100, browser_download_url: 'zip' }, { name: 'PortalMonitorUSB.zip.sha256', browser_download_url: 'sum' }] }]));
      return new Response(url === 'sum' ? `${sum}  PortalMonitorUSB.zip` : zip);
    },
    elevated: async (script) => { fake.erased = script; await new Promise((r) => setTimeout(r, 1200)); },
    stick: require('path').join(require('os').tmpdir(), 'pm-fake-stick'),
    gpu: { run: async () => ({ errors: 0, bytes: 1024 * M }), stop: () => {} },
    frame() {
      n++;
      const procs = [
        make(4, 'System', 1.2, 30, 0, { path: '', critical: true }),
        make(612, 'csrss.exe', 0.4, 6, 0, { critical: true, admin: true }),
        make(4100, 'Game.exe', wave(34, 8, 5), 5300, wave(78, 10, 4)),
        make(2200, 'chrome.exe', wave(6, 3, 3), 620, 3), make(2201, 'chrome.exe', 2.1, 410, 0), make(2202, 'chrome.exe', 0.8, 290, 0),
        make(3000, 'Discord.exe', 3.1, 480, 1), make(3300, 'Spotify.exe', 1.4, 330, 0), make(1500, 'explorer.exe', 0.9, 160, 0),
        make(5000, 'Stuck App.exe', 24, 900, 0), make(900, 'Backup.exe', 0.2, 70, 0, { admin: true }),
      ].filter((p) => !gone.has(p.pid));
      return {
        t: Date.now(), admin: true, driver: fake.driver, procs, fps: { 4100: wave(118, 18, 6) }, fpsLow: { 4100: wave(82, 9, 5) },
        sys: { cpuMhz: wave(4300, 250, 5), cpu: wave(52, 16, 7), ramUsed: 11.4 * 1024 * M, ramTotal: 16 * 1024 * M, gpu: wave(80, 9, 4), disk: wave(14, 12, 3), diskRead: 22 * M, diskWrite: 3 * M, netDown: wave(900, 500, 5) * 1024, netUp: wave(80, 40, 4) * 1024 },
        sensors: [['cpu', 'temp', 'Example CPU', 'CPU Package', wave(66, 7, 9)], ['gpu', 'temp', 'Example GPU', 'GPU Core', wave(71, 4, 8)], ['storage', 'temp', 'Example SSD', 'Temperature', 44],
          ['board', 'fan', 'Example board', 'CPU Fan', 1320], ['gpu', 'fan', 'Example GPU', 'GPU Fan', 1650],
          ['cpu', 'power', 'Example CPU', 'CPU Package', wave(88, 12, 6)], ['gpu', 'clock', 'Example GPU', 'GPU Core', wave(2550, 80, 7)],
          ['gpu', 'power', 'Example GPU', 'GPU Package', wave(215, 20, 5)], ['gpu', 'vram', 'Example GPU', 'GPU Memory Used', wave(6900, 150, 9)]].map(([group, kind, device, name, value]) => ({ group, kind, device, name, value })),
      };
    },
  };
  return fake;
};
