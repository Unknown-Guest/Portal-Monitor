// What the PC was doing earlier. Kept only here, in one file an hour, with a small per-minute copy for long ranges.
const fs = require('fs');
const path = require('path');

const FIELDS = ['cpu', 'ram', 'gpu', 'disk', 'down', 'up', 'cpuTemp', 'gpuTemp', 'driveTemp', 'fps', 'low', 'cpuMhz', 'cpuPower', 'gpuClock', 'gpuPower', 'vram'];
const HOUR = 3600000, MINUTE = 60000;
const hourName = (t) => `h-${Math.floor(t / HOUR)}.jsonl`;
const dayName = (t) => `d-${Math.floor(t / (24 * HOUR))}.jsonl`;
const round = (n) => (n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 10) / 10);

// The busiest apps by every measure, so whatever caused a spike is in the record.
function busiest(apps, each = 6) {
  const keep = new Set();
  for (const key of ['cpu', 'mem', 'gpu', 'disk', 'net']) {
    for (const a of [...apps].sort((x, y) => (y[key] || 0) - (x[key] || 0)).slice(0, each)) if (a[key] > 0) keep.add(a);
  }
  return [...keep].map((a) => [a.name, a.path, round(a.cpu), a.mem, round(a.gpu), round(a.disk), round(a.net)]);
}

// Keeps the highest figure of each kind, so a short spike is not averaged away.
const peak = (into, values) => values.forEach((v, i) => {
  if (v === null || v === undefined) return;
  // For frames a second the bad moment is the lowest, not the highest.
  const worse = FIELDS[i] === 'fps' || FIELDS[i] === 'low' ? v < into[i] : v > into[i];
  if (into[i] === null || into[i] === undefined || worse) into[i] = v;
});

const lines = (file) => {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) if (line) { try { out.push(JSON.parse(line)); } catch {} }
  return out;
};

class History {
  constructor(dir, { hours = () => 24, now = Date.now } = {}) {
    this.dir = path.join(dir, 'history');
    this.hours = hours;
    this.now = now;
    this.paused = false;
    this.minute = null;
    this.apps = 0;
    this.pruned = 0;
    fs.mkdirSync(this.dir, { recursive: true });
    this.prune();
  }

  write(name, row) { try { fs.appendFileSync(path.join(this.dir, name), `${JSON.stringify(row)}\n`); } catch {} }

  add(values, apps) {
    if (this.paused) return;
    const t = this.now();
    const s = FIELDS.map((f) => round(values[f]));
    this.write(hourName(t), { t, s });
    if (t - this.apps >= 5000) { this.apps = t; this.write(hourName(t), { t, a: busiest(apps) }); }
    const minute = Math.floor(t / MINUTE) * MINUTE;
    if (this.minute && this.minute.t !== minute) this.flush();
    if (!this.minute) this.minute = { t: minute, s: FIELDS.map(() => null) };
    peak(this.minute.s, s);
    if (t - this.pruned > 10 * MINUTE) this.prune();
  }

  flush() { if (this.minute) this.write(dayName(this.minute.t), this.minute); this.minute = null; }
  pause(on) { if (on) this.flush(); this.paused = !!on; }
  mark() { const t = this.now(); this.write(hourName(t), { t, m: 1 }); this.write(dayName(t), { t, m: 1 }); return t; }

  files(prefix) {
    try { return fs.readdirSync(this.dir).filter((f) => f.startsWith(prefix) && f.endsWith('.jsonl')); } catch { return []; }
  }

  prune() {
    const t = this.pruned = this.now();
    const from = t - this.hours() * HOUR;
    for (const [prefix, size] of [['h-', HOUR], ['d-', 24 * HOUR]]) {
      for (const file of this.files(prefix)) {
        if ((Number(file.slice(2, -6)) + 1) * size < from) fs.rmSync(path.join(this.dir, file), { force: true });
      }
    }
  }

  clear() { for (const f of [...this.files('h-'), ...this.files('d-')]) fs.rmSync(path.join(this.dir, f), { force: true }); this.minute = null; }

  size() {
    return [...this.files('h-'), ...this.files('d-')].reduce((n, f) => { try { return n + fs.statSync(path.join(this.dir, f)).size; } catch { return n; } }, 0);
  }

  // The stretch from `from` to `to` in at most `points` steps. Gaps (paused, closed, asleep) stay empty.
  range(from, to, points = 600) {
    from = Math.max(from, this.now() - this.hours() * HOUR);
    const long = to - from > 6 * HOUR;
    const [prefix, size] = long ? ['d-', 24 * HOUR] : ['h-', HOUR];
    const step = Math.max(long ? MINUTE : 1000, (to - from) / points);
    const buckets = new Array(Math.ceil((to - from) / step)).fill(null);
    const marks = [];
    const put = (row) => {
      if (row.t < from || row.t >= to) return;
      if (row.m) marks.push(row.t);
      if (!row.s) return;
      const i = Math.floor((row.t - from) / step);
      buckets[i] ||= FIELDS.map(() => null);
      peak(buckets[i], row.s);
    };
    for (let n = Math.floor(from / size); n <= Math.floor(to / size); n++) lines(path.join(this.dir, `${prefix}${n}.jsonl`)).forEach(put);
    if (long && this.minute) put(this.minute);
    return { from, to, step, fields: FIELDS, points: buckets, marks };
  }

  // Which apps were busy at one moment.
  at(t) {
    let best = null;
    for (const n of [t - HOUR, t, t + HOUR]) {
      for (const row of lines(path.join(this.dir, hourName(n)))) if (row.a && (!best || Math.abs(row.t - t) < Math.abs(best.t - t))) best = row;
    }
    if (!best || Math.abs(best.t - t) > 90000) return null;
    return { t: best.t, apps: best.a.map(([name, file, cpu, mem, gpu, disk, net]) => ({ name, path: file, cpu, mem, gpu, disk, net })) };
  }
}
module.exports = { History, busiest, FIELDS };
