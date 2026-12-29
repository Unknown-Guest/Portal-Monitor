// Says when something has been too hot or flat out for long enough to matter.
const RULES = [
  { id: 'cpuTemp', label: 'CPU temperature', unit: 'temp', limit: 'warnCpuTemp', seconds: 10 },
  { id: 'gpuTemp', label: 'GPU temperature', unit: 'temp', limit: 'warnGpuTemp', seconds: 10 },
  { id: 'driveTemp', label: 'Drive temperature', unit: 'temp', limit: 'warnDriveTemp', seconds: 10 },
  { id: 'cpu', label: 'CPU maxed out', unit: '%', limit: 'warnUsage' },
  { id: 'ram', label: 'RAM maxed out', unit: '%', limit: 'warnUsage' },
  { id: 'disk', label: 'Disk maxed out', unit: '%', limit: 'warnUsage' },
];
const QUIET = 10 * 60000;

function warnings(now = Date.now) {
  const since = {}, told = {};
  return (values, settings) => {
    const t = now(), active = [], fresh = [];
    for (const rule of RULES) {
      const value = values[rule.id];
      if (!settings.warn || value === null || value === undefined || value < settings[rule.limit]) { delete since[rule.id]; continue; }
      since[rule.id] ??= t;
      if (t - since[rule.id] < (rule.seconds ?? settings.warnSeconds) * 1000) continue;
      const warning = { id: rule.id, label: rule.label, unit: rule.unit, value };
      active.push(warning);
      if (told[rule.id] === undefined || t - told[rule.id] > QUIET) { told[rule.id] = t; fresh.push(warning); }
    }
    return { active, fresh };
  };
}
module.exports = { warnings, RULES };
