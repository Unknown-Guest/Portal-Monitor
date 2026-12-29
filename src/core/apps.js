// Turns the raw list of processes into apps, and picks the headline figures out of a reading.
const lower = (s) => String(s || '').toLowerCase();

// Ending any of these takes Windows, or the sign-in, down with it.
const CRITICAL = new Set(['system', 'registry', 'memory compression', 'secure system', 'smss.exe', 'csrss.exe', 'wininit.exe',
  'winlogon.exe', 'services.exe', 'lsass.exe', 'lsaiso.exe', 'svchost.exe', 'fontdrvhost.exe', 'dwm.exe', 'sihost.exe', 'msmpeng.exe']);
// Allowed, but worth asking about first.
const IMPORTANT = new Set(['explorer.exe', 'audiodg.exe', 'spoolsv.exe', 'ctfmon.exe', 'taskhostw.exe', 'runtimebroker.exe',
  'startmenuexperiencehost.exe', 'shellexperiencehost.exe', 'searchhost.exe', 'searchapp.exe', 'conhost.exe', 'wmiprvse.exe']);

const critical = (p) => !!(p.critical || p.pid <= 4 || CRITICAL.has(lower(p.name)));

const sum = (list, key) => (list.every((p) => p[key] === null || p[key] === undefined) ? null : list.reduce((n, p) => n + (p[key] || 0), 0));

// Processes from the same program file are one app, as are same-named children of it.
function group(procs) {
  const apps = new Map();
  for (const p of procs) {
    const key = lower(p.path || p.name);
    if (!apps.has(key)) apps.set(key, []);
    apps.get(key).push(p);
  }
  return [...apps].map(([key, list]) => {
    const name = list[0].name || 'Unknown';
    const isCritical = list.some(critical);
    return {
      key, name, path: list[0].path || '',
      cpu: Math.min(100, sum(list, 'cpu') || 0), mem: sum(list, 'mem') || 0, gpu: Math.min(100, sum(list, 'gpu') || 0),
      disk: sum(list, 'disk'), net: sum(list, 'net'),
      critical: isCritical,
      ask: !isCritical && (list.length > 1 || list.some((p) => p.admin || p.locked) || IMPORTANT.has(lower(name))),
      admin: list.some((p) => p.admin || p.locked),
      processes: list.map((p) => ({ pid: p.pid, name: p.name, cpu: p.cpu, mem: p.mem, gpu: p.gpu, disk: p.disk, net: p.net, critical: critical(p), ask: !critical(p) && !!(p.admin || p.locked || IMPORTANT.has(lower(p.name))), admin: !!(p.admin || p.locked) })),
    };
  });
}

const max = (list) => (list.length ? Math.max(...list) : null);
function temperature(sensors, group, preferred) {
  const all = sensors.filter((s) => s.group === group && s.kind === 'temp' && s.value > 0 && s.value < 150);
  const best = preferred && all.find((s) => preferred.test(s.name));
  return best ? best.value : max(all.map((s) => s.value));
}

// The highest reading of one kind, or of the sensor that stands for the whole chip.
function reading(sensors, group, kind, preferred) {
  const all = sensors.filter((s) => s.group === group && s.kind === kind && Number.isFinite(s.value));
  const best = preferred ? all.filter((s) => preferred.test(s.name)) : [];
  return max((best.length ? best : all).map((s) => s.value));
}

// The figures graphed, recorded, warned about and shown in the overlay.
function headline(frame, foreground = 0) {
  const s = frame.sys, sensors = frame.sensors || [];
  const vram = reading(sensors, 'gpu', 'vram', /^gpu memory used$/i);
  return {
    cpu: s.cpu, ram: s.ramTotal ? (100 * s.ramUsed) / s.ramTotal : null, gpu: s.gpu, disk: s.disk,
    down: s.netDown, up: s.netUp,
    cpuTemp: temperature(sensors, 'cpu', /package|tctl|tdie/i),
    gpuTemp: temperature(sensors, 'gpu', /^gpu core$/i),
    driveTemp: temperature(sensors, 'storage'),
    fps: foreground && frame.fps?.[foreground] ? frame.fps[foreground] : null,
    low: foreground && frame.fps?.[foreground] ? frame.fpsLow?.[foreground] ?? null : null,
    cpuMhz: s.cpuMhz ?? null,
    cpuPower: reading(sensors, 'cpu', 'power', /package/i),
    gpuClock: reading(sensors, 'gpu', 'clock', /^gpu core$/i),
    gpuPower: reading(sensors, 'gpu', 'power', /package|^gpu power$/i),
    vram: vram === null ? null : vram * 1024 * 1024,
  };
}
module.exports = { group, headline, critical, temperature, CRITICAL, IMPORTANT };
