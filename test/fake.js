// A made-up PC for the automated check and for screenshots.
module.exports = () => {
  let n = 0, gone = new Set();
  const M = 1024 ** 2;
  const wave = (base, size, period) => base + size * Math.sin(n / period) + (n % 7);
  const make = (pid, name, cpu, mem, gpu, extra = {}) => ({ pid, parent: 4, name, path: `C:\\Apps\\${name}`, cpu, mem: mem * M, gpu, disk: cpu * 40000, net: cpu * 9000, ...extra });
  const fake = {
    foreground: 4100, taskmgr: false, driver: false,
    startup: [['OneDrive', true, false], ['Steam', true, false], ['Spotify', false, false], ['Audio Service', true, true]].map(([name, on, everyone], id) => ({ id, name, on, everyone, path: '' })),
    end: (pids) => pids.forEach((p) => gone.add(p)),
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
