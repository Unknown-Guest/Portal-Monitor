// The person's choices, kept in one small file. Anything unexpected falls back to the default.
const fs = require('fs');
const path = require('path');

// What the overlay can be switched with, in case another program already holds one of them.
const KEYS = ['Control+Shift+O', 'Control+Alt+O', 'Control+Shift+F9', 'Control+Shift+F10', 'Control+Alt+F12'];
const DEFAULTS = {
  startWithWindows: false, keepRecording: false, hours: 24, fahrenheit: false,
  warn: true, warnCpuTemp: 90, warnGpuTemp: 85, warnDriveTemp: 70, warnUsage: 95, warnSeconds: 60,
  testCpuMax: 95, testGpuMax: 90,
  overlay: { on: false, fps: true, cpu: true, gpu: true, ram: true, storage: true, storageShows: 'temp', low: false, clocks: false, power: false, vram: false, corner: 'top-left', opacity: 85, key: KEYS[0] },
};
const HOURS = [1, 6, 12, 24, 72, 168, 336, 720];
const RANGE = { warnCpuTemp: [40, 110], warnGpuTemp: [40, 110], warnDriveTemp: [30, 100], warnUsage: [50, 100], warnSeconds: [5, 600], testCpuMax: [60, 95], testGpuMax: [60, 90] };
const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

function clean(input, base = DEFAULTS) {
  const out = structuredClone(base);
  for (const key of ['startWithWindows', 'keepRecording', 'fahrenheit', 'warn']) if (typeof input?.[key] === 'boolean') out[key] = input[key];
  if (HOURS.includes(input?.hours)) out.hours = input.hours;
  for (const [key, [low, high]] of Object.entries(RANGE)) if (Number.isFinite(input?.[key])) out[key] = Math.min(high, Math.max(low, Math.round(input[key])));
  const o = input?.overlay;
  for (const key of ['on', 'fps', 'cpu', 'gpu', 'ram', 'storage', 'low', 'clocks', 'power', 'vram']) if (typeof o?.[key] === 'boolean') out.overlay[key] = o[key];
  if (['temp', 'usage'].includes(o?.storageShows)) out.overlay.storageShows = o.storageShows;
  if (KEYS.includes(o?.key)) out.overlay.key = o.key;
  if (CORNERS.includes(o?.corner)) out.overlay.corner = o.corner;
  if (Number.isFinite(o?.opacity)) out.overlay.opacity = Math.min(100, Math.max(30, Math.round(o.opacity)));
  return out;
}

class Settings {
  constructor(dir) {
    this.file = path.join(dir, 'settings.json');
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    this.data = clean(saved);
  }

  set(input) {
    this.data = clean(input, this.data);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.new`, JSON.stringify(this.data));
    fs.renameSync(`${this.file}.new`, this.file);
    return this.data;
  }
}
module.exports = { Settings, clean, DEFAULTS, HOURS, RANGE, CORNERS, KEYS };
