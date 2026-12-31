// Runs the tests one at a time, watches temperatures, and saves after every step so nothing is lost
// if the PC or the app stops part way.
const fs = require('fs');
const path = require('path');
const d = require('./diagnose');
const memory = require('./memtest');
const { explain } = require('./explain');

const TITLES = { crashes: 'Crash history', boot: 'Windows startup', memtest: 'Memory, overnight', cpu: 'CPU', ram: 'RAM', gpu: 'GPU', vram: 'Video memory', files: 'File system', cooling: 'Cooling and fans',
  power: 'Power supply', board: 'Motherboard', bios: 'BIOS', battery: 'Battery', network: 'Network', usb: 'USB ports', speakers: 'Speakers',
  microphone: 'Microphone', display: 'Display', keyboard: 'Keyboard', mouse: 'Mouse', webcam: 'Webcam', touch: 'Touchscreen' };
const HANDS = ['usb', 'speakers', 'microphone', 'display', 'keyboard', 'mouse', 'webcam', 'touch'];
// The tests that bear on each kind of trouble. 'drive' stands for every internal drive.
const PROBLEMS = {
  Crashes: ['crashes', 'boot', 'cpu', 'ram', 'drive', 'cooling', 'board', 'bios'],
  Freezes: ['crashes', 'drive', 'cpu', 'ram', 'cooling', 'power', 'board'],
  'Won\u2019t start': ['crashes', 'boot', 'drive', 'ram', 'board', 'bios'],
  Slow: ['drive', 'cpu', 'ram', 'cooling', 'bios', 'battery'],
  'Games or graphics': ['crashes', 'gpu', 'vram', 'cooling', 'power', 'ram'],
};
// Seconds of load: [quick, full].
const SECONDS = { cpu: [60, 900], gpu: [45, 900], vram: [30, 360], cooling: [90, 600], power: [90, 600] };
const LOADS = { cpu: ['cpu'], gpu: ['gpu'], vram: ['gpu'], cooling: ['cpu', 'gpu'], power: ['cpu', 'gpu'] };
const TEMP = { cpu: 'cpuTemp', gpu: 'gpuTemp' };

const read = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };

function createEngine({ dir, openRunner, ask, gpu, limits, bootTime, now = Date.now, usb = false, watch = null }) {
  const file = path.join(dir, 'tests.json');
  const saved = read(file, {});
  const store = { results: saved.results || {}, sticks: saved.sticks || {}, known: saved.known || {}, fans: saved.fans || {}, parts: saved.parts || null, history: saved.history || null, dumps: saved.dumps || [], running: saved.running || null, seen: saved.seen || [] };
  // What the window says is there; assumed present until it says otherwise.
  let present = { speakers: true, microphone: true, webcam: false, touch: false };
  let rev = 0, run = null, values = null, seen = now();

  const save = () => {
    rev++;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file}.new`, JSON.stringify(store));
    fs.renameSync(`${file}.new`, file);
  };
  // What the last judged run said is kept, so a repair can be seen to have worked (or not).
  const put = (id, r, mode) => {
    const old = store.results[id];
    const was = old && old.status !== 'none' && old.status !== r.status ? old.status : old?.status === r.status ? old.was : old?.was;
    store.results[id] = { ...r, at: now(), mode, ...(was && was !== r.status ? { was } : {}) };
    save();
  };

  // Something was left running: either the PC went down during it, or only the app did.
  if (store.running) {
    const { id, since } = store.running;
    store.running = null;
    put(id, bootTime() > since ? d.result('fail', 'The PC restarted during this test', 'Check cooling and power, then run it again')
      : d.result('none', 'The app closed during this test'), 'full');
  }

  const drives = () => d.list(store.parts?.drives).filter((x) => x.bus !== 'USB');
  const title = (id) => (id.startsWith('drive:') ? `Drive ${id.slice(6)}` : usb && id === 'crashes' ? 'Blue screen files' : TITLES[id]);
  const known = (id) => (!!TITLES[id] && id !== 'memtest' && !(usb && id === 'files') && !(!usb && id === 'boot')) || drives().some((x) => `drive:${x.id}` === id);
  const needsAdmin = (id, mode) => id.startsWith('drive:') || id === 'files' || id === 'crashes';
  const plan = (mode) => ['crashes', ...(usb ? ['boot'] : []), 'board', 'bios', ...drives().map((x) => `drive:${x.id}`), 'network', ...(store.parts?.battery ? ['battery'] : []),
    'cpu', 'ram', 'gpu', 'vram', ...(mode === 'full' ? [...(usb ? [] : ['files']), 'cooling', 'power'] : [])];
  const problem = (name) => plan('full').filter((id) => PROBLEMS[name]?.includes(id.split(':')[0]));

  // Some boards report no serial, or a row of zeros.
  const usable = (serial) => !!serial && !/^(none|unknown|0+)$/i.test(serial);

  async function loadParts() {
    store.parts = JSON.parse(await ask(d.PARTS));
    // Sticks are remembered while others are taken out to be tried one at a time.
    const sticks = d.list(store.parts.sticks);
    for (const s of sticks) if (usable(s.serial)) store.known[s.serial] = { slot: s.slot, part: s.part, size: s.size };
    save();
    return store.parts;
  }

  // ---------- temperatures ----------
  // Called once a second with the latest readings.
  function reading(v, sensors = []) {
    values = v;
    seen = now();
    const fans = sensors.filter((x) => x.kind === 'fan');
    // A fan that has ever been seen turning is known to exist. An empty header also reads zero.
    for (const f of fans) {
      const key = `${f.device} \u00b7 ${f.name}`;
      if (f.value > 0 && !store.fans[key]) { store.fans[key] = { gpu: /gpu|graphics|geforce|radeon|arc /i.test(`${f.group || ''} ${f.device} ${f.name}`) }; save(); }
    }
    // The highest of everything while each test runs.
    if (run?.peaks) {
      for (const [chip, key] of Object.entries(TEMP)) {
        const t = v[key];
        if (t !== null && t !== undefined) run.peaks.temps[chip] = Math.max(run.peaks.temps[chip] ?? 0, Math.round(t));
      }
      for (const f of fans) if (f.value > 0) run.peaks.fans[f.name] = Math.max(run.peaks.fans[f.name] ?? 0, Math.round(f.value));
    }
    if (!run?.load) return;
    rev++;
    for (const f of fans) {
      const key = `${f.device} \u00b7 ${f.name}`, known = store.fans[key];
      if (!known) continue;
      const seenFan = (run.load.fans[key] ||= { max: 0, still: 0 });
      seenFan.max = Math.max(seenFan.max, f.value);
      // Graphics card fans rest until the card is warm, so they are only expected to turn when it is hot.
      const expected = !known.gpu || v.gpuTemp >= 75;
      seenFan.still = expected && !(f.value > 0) ? seenFan.still + 1 : 0;
      if (seenFan.still >= 30) seenFan.stopped = true;
    }
    for (const chip of run.load.chips) {
      const t = v[TEMP[chip]];
      if (t !== null && t !== undefined) {
        run.load.peak[chip] = Math.max(run.load.peak[chip] ?? 0, t);
        run.load.missed[chip] = 0;
        if (t >= limits()[chip]) halt(`${chip.toUpperCase()} reached ${Math.round(t)}\u00b0C`, chip);
      } else if (run.load.peak[chip] !== undefined && ++run.load.missed[chip] >= 5) halt(`${chip.toUpperCase()} temperature stopped reading`);
    }
  }
  // Also if the readings themselves stop arriving.
  const watchdog = () => { if (run?.load && now() - seen > 8000) halt('The sensors stopped reading'); };
  function halt(why, hot) {
    if (!run?.load || run.load.stopped) return;
    run.load.stopped = { why, hot };
    run.load.cancel();
  }

  // What the person should be asked before these tests start.
  function warnings(ids, mode) {
    const chips = [...new Set((ids || plan(mode)).flatMap((id) => LOADS[id] || []))];
    return { noTemp: chips.filter((c) => values?.[TEMP[c]] === null || values?.[TEMP[c]] === undefined) };
  }

  // ---------- running ----------
  async function runnerFor() {
    if (run.runner) return run.runner;
    try { run.runner = await openRunner(run.admin); } catch (e) {
      if (!run.admin) throw e;
      // No admin: carry on with what can be done without it.
      run.admin = false;
      run.refused = true;
      run.runner = await openRunner(false);
    }
    return run.runner;
  }
  const progress = (share, left) => { run.share = share; run.left = left; rev++; };
  const command = async (line) => {
    const runner = await runnerFor();
    try { return await runner.send(line, (m) => progress(m.progress, m.left)); } catch (e) {
      if (e.message === 'The test stopped' && run.runner === runner) run.runner = null;
      throw e;
    }
  };

  // Load tests: the processor in the helper, the graphics card in a hidden window, or both at once.
  async function loaded(id, mode, allowNoTemp) {
    const chips = LOADS[id], seconds = SECONDS[id][mode === 'full' ? 1 : 0];
    const missing = warnings([id]).noTemp;
    if (missing.length && (mode === 'full' || !allowNoTemp)) return d.result('none', `No ${missing.join(' or ').toUpperCase()} temperature reading`, missing.includes('cpu') ? 'Install the PawnIO driver in Settings' : '');
    if (chips.includes('cpu')) await runnerFor();
    const jobs = {};
    run.load = { chips, peak: {}, missed: {}, fans: {}, stopped: null, cancel: () => { if (chips.includes('cpu')) { run.runner?.close(); run.runner = null; } gpu.stop(); } };
    seen = now();
    const started = now();
    const tick = setInterval(() => { watchdog(); if (run?.load && chips.length > 1) progress(Math.min(100, ((now() - started) / 10) / seconds), Math.max(0, seconds - (now() - started) / 1000)); }, 500);
    try {
      if (chips.includes('cpu')) jobs.cpu = command(`cpu ${seconds}`);
      if (chips.includes('gpu')) {
        const card = d.list(store.parts?.gpus).reduce((n, g) => Math.max(n, g.memory || 0), 0);
        const memory = id === 'vram' ? Math.min(12 * 1024 ** 3, mode === 'full' ? card * 0.7 : 1024 ** 3) : 512 * 1024 ** 2;
        jobs.gpu = gpu.run({ kind: id === 'vram' ? 'memory' : 'load', seconds, memory: Math.max(256 * 1024 ** 2, memory) }, (p) => { if (chips.length === 1) progress(p.progress, p.left); });
      }
      const done = Object.fromEntries(await Promise.all(Object.entries(jobs).map(async ([k, job]) => [k, await job])));
      if (run.load.stopped) throw new Error('stopped');
      return judgeLoad(id, mode === 'full', done, run.load.peak, run.load.fans);
    } catch (e) {
      // Let the other half finish failing before moving on.
      run.load.cancel();
      await Promise.allSettled(Object.values(jobs));
      const s = run.load.stopped;
      if (s?.hot) return d.result('fail', `Stopped: ${s.why}`, `Clean dust, check the ${s.hot === 'cpu' ? 'CPU cooler' : 'graphics card fans'}`);
      if (s) return d.result('none', `Stopped: ${s.why}`);
      throw e;
    } finally {
      clearInterval(tick);
      run.load = null;
    }
  }

  function judgeCooling(full, peak, fans) {
    const all = Object.entries(fans);
    const stopped = all.filter(([, f]) => f.stopped).map(([name]) => name);
    const facts = all.map(([name, f]) => `${name}: ${f.stopped ? 'stopped under load' : f.max ? `up to ${Math.round(f.max)} RPM` : 'did not turn'}`);
    if (stopped.length) return { ...d.result('fail', `Fan stopped under load: ${stopped.join(', ')}`, 'Check that fan is spinning and plugged in'), facts, part: 'Fan' };
    const turning = all.filter(([, f]) => f.max > 0).length;
    if (!full || peak.cpu === undefined || peak.gpu === undefined) return { ...d.result('none', 'Not every temperature was tested in full'), facts };
    if (!turning) return { ...d.result('none', 'Temperatures stayed under the limits. No fan speed could be read'), facts };
    return { ...d.result('pass', `Stayed under the limits \u00b7 ${d.count(turning, 'fan')} turning`), facts };
  }

  function judgeLoad(id, full, done, peak, fans) {
    const temps = Object.entries(peak).map(([k, v]) => `${k.toUpperCase()} peak ${Math.round(v)}\u00b0C`).join(' \u00b7 ');
    const join = (r) => ({ ...r, detail: [r.detail, temps].filter(Boolean).join(' \u00b7 ') });
    if (done.cpu?.errors) return join(d.cpu(done.cpu, full));
    if (id === 'cooling' && !done.gpu?.lost && !done.gpu?.errors) return join(judgeCooling(full, peak, fans));
    if (done.gpu?.lost) return join(d.result('fail', 'The graphics card stopped responding', 'Reinstall the graphics driver, remove any overclock'));
    if (done.gpu?.none) return join(d.result('none', done.gpu.none));
    if (done.gpu?.errors) return join(d.result('fail', d.count(done.gpu.errors, 'wrong value'), 'Remove any overclock, then contact the card\u2019s warranty'));
    if (id === 'cpu') return join(d.cpu(done.cpu, full));
    if (id === 'gpu') return join(full ? d.result('pass', 'No wrong values under load') : d.result('none', 'Short run: no wrong values'));
    if (id === 'vram') return join(d.result('none', `No errors in ${d.gb(done.gpu.bytes)}`));
    const off = d.powerOffs(store.history);
    return join(d.result('none', `No restart under load. Software cannot pass a power supply${off ? ` \u00b7 ${d.count(off, 'sudden power-off')} in 30 days` : ''}`, off ? 'Check power cables and the power supply' : ''));
  }

  async function step(id, mode, allowNoTemp) {
    if (LOADS[id]) return loaded(id, mode, allowNoTemp);
    if (id === 'crashes') {
      store.history = JSON.parse(await ask(d.HISTORY));
      if (usb) {
        store.dumps = d.list(store.history.dumps);
        // Windows' own event log says more than the dump files alone.
        if (!store.history.events) return d.dumpFiles(store.history);
        const r = d.crashes(store.history, store.dumps);
        return r.status === 'pass' ? d.result('pass', 'Nothing logged in Windows in 30 days') : r;
      }
      if (run.admin) await runnerFor();
      if (run.admin) store.dumps = (await command('dumps')).dumps;
      return d.crashes(store.history, store.dumps);
    }
    if (id === 'board') return d.board(store.parts, store.history || JSON.parse(await ask(d.HISTORY)));
    if (id === 'bios') return setup();
    if (id === 'boot') { store.history ||= JSON.parse(await ask(d.HISTORY)); return d.startup(store.history); }
    if (id === 'battery') {
      const found = JSON.parse(await ask(d.BATTERY)), r = d.battery(found);
      return found.charger === undefined || found.charger === null ? r : { ...r, detail: `${r.detail} \u00b7 ${found.charger ? 'charger connected' : 'no charger detected'}` };
    }
    if (id === 'network') {
      const found = JSON.parse(await ask(d.NETWORK));
      // The stick joins no network, so it can only say which adapters are there.
      return usb ? d.adapters(found) : d.network(found);
    }
    if (id === 'ram') {
      const r = d.ram(await command(mode === 'full' ? (usb ? 'ram 0 4' : 'ram 0 2') : 'ram 2048 1'));
      // With one stick fitted, the result belongs to that stick.
      const sticks = d.list(store.parts?.sticks);
      // A stick that has failed stays failed, however a later run goes.
      if (sticks.length === 1 && usable(sticks[0].serial) && !(store.sticks[sticks[0].serial]?.status === 'fail' && r.status !== 'fail')) {
        store.sticks[sticks[0].serial] = { slot: sticks[0].slot, part: sticks[0].part, status: r.status, detail: r.detail, mode, at: now() };
      }
      return r;
    }
    if (run.admin) await runnerFor();
    if (id === 'files') return run.admin ? d.files(await command('files')) : d.result('none', 'Needs admin');
    const info = drives().find((x) => `drive:${x.id}` === id);
    if (!run.admin) return d.drive(info, null, null);
    const health = d.list((await command('health')).drives).find((x) => x.id === info.id);
    const sofar = d.drive(info, health, null);
    // A drive that already reports trouble is not worked any harder: back it up first.
    if (mode !== 'full' || sofar.status === 'fail') return sofar;
    if (usb && info.type !== 'Disc') {
      const own = (await command(`selftest ${info.id}`)).passed;
      if (own === false) return d.drive(info, { ...health, selftest: false }, null);
    }
    return d.drive(info, health, await command(`read ${info.id} 0`));
  }

  // How the PC is set up, and whether its clock can be believed.
  function setup() {
    const r = d.bios(store.parts);
    const extra = [d.list(store.parts?.screens).length && `screen on ${d.list(store.parts.screens).join(', ')}`,
      d.list(store.parts?.links).length && `graphics link ${d.list(store.parts.links).join(', ')}`].filter(Boolean);
    const behind = usb && store.history?.newest && now() < store.history.newest - 2 * 86400000;
    const detail = [r.detail, ...extra].filter(Boolean).join(' \u00b7 ');
    return behind ? d.result('suspect', `The PC\u2019s clock is behind what Windows last recorded \u00b7 ${detail}`, 'Set the clock in the BIOS; if it drifts again, replace the motherboard battery') : { ...r, detail };
  }

  // The hardware itself complaining during a test turns a pass or an unknown into a suspect.
  function withFaults(r, found) {
    const said = found.map((f) => `${f.what}${f.count > 1 ? ` (${f.count} times)` : ''}`).join(', ');
    const facts = [...(r.facts || []), ...found.map((f) => `Logged: ${f.line}`)];
    if (r.status === 'fail') return { ...r, facts };
    return { ...r, facts, status: 'suspect', detail: `${said} during this test \u00b7 ${r.detail}`, next: r.next || 'Run it again; if the error returns, have that part checked' };
  }

  // The overnight memory test runs outside this system; its reports are read from the stick afterwards.
  function memtest(folder) {
    if (!store.parts) return;
    for (const report of memory.reports(folder, { board: store.parts.board, serial: store.parts.boardSerial })) {
      const key = `${report.file} ${report.date} ${report.passes} ${report.errors}`;
      if (store.seen.includes(key)) continue;
      store.seen.push(key);
      const r = memory.judge(report);
      put('memtest', r, 'full');
      const sticks = d.list(store.parts.sticks);
      if (sticks.length === 1 && usable(sticks[0].serial) && r.status === 'fail') {
        store.sticks[sticks[0].serial] = { slot: sticks[0].slot, part: sticks[0].part, status: 'fail', detail: r.detail, mode: 'full', at: now() };
        save();
      }
    }
  }
  const note = (id, status, detail, next = '') => put(id, d.result(status, detail, next), 'full');

  async function start(ids, mode, allowNoTemp) {
    if (run) throw new Error('A test is already running');
    run = { queue: [], done: 0, total: 0, runner: null, load: null, stop: false, id: null, share: null, left: null };
    rev++;
    try {
      await loadParts();
      const queue = ids || plan(mode);
      if (usb && queue.includes('crashes')) store.history = null;
      if (!queue.every(known) || queue.some((id) => HANDS.includes(id))) throw new Error('Unknown test');
      Object.assign(run, { queue, total: queue.length, admin: queue.some(needsAdmin) });
      for (const id of queue) {
        if (run.stop) break;
        Object.assign(run, { id, share: null, left: null });
        store.running = { id, since: now() };
        save();
        let r;
        run.peaks = { temps: {}, fans: {} };
        const logged = watch?.();
        try { r = await step(id, mode, allowNoTemp); } catch (e) { r = run.stop ? d.result('none', 'Stopped') : d.result('none', e.message); }
        const found = logged ? await logged().catch(() => []) : [];
        if (run.stop) r = d.result('none', 'Stopped');
        else if (run.refused && needsAdmin(id) && r.status === 'pass' && id !== 'crashes') r = d.result('none', 'Needs admin');
        if (found.length) r = withFaults(r, found);
        const peaks = run.peaks;
        run.peaks = null;
        if (LOADS[id] || id === 'ram' || id.startsWith('drive:')) r = { ...r, peaks };
        store.running = null;
        put(id, r, mode);
        run.done++;
      }
    } finally {
      run?.runner?.close();
      run = null;
      store.running = null;
      save();
    }
  }

  function stop() {
    if (!run) return;
    run.stop = true;
    run.load?.cancel();
    run.runner?.close();
    run.runner = null;
  }

  function devices(found) {
    present = { speakers: found?.speakers !== false, microphone: found?.microphone !== false, webcam: !!found?.webcam, touch: !!found?.touch };
    rev++;
  }

  // A test the person judged themselves.
  function record(id, status, detail) {
    if (!HANDS.includes(id) || !['pass', 'fail', 'none'].includes(status)) throw new Error('Unknown test');
    put(id, d.result(status, String(detail || '').slice(0, 200), status === 'fail' ? 'Try another cable or port, then contact the warranty' : ''), 'full');
  }

  const guess = (id, mode) => (SECONDS[id] ? SECONDS[id][mode === 'full' ? 1 : 0] : id === 'ram' ? (mode === 'full' ? (usb ? 900 : 600) : 30) : id.startsWith('drive:') && mode === 'full' ? (drives().find((x) => `drive:${x.id}` === id)?.size || 0) / 1.5e9 : id === 'files' ? 360 : 10);
  const total = (mode) => Math.round(plan(mode).reduce((n, id) => n + guess(id, mode), 0));

  // The time still to come: what is left of this test, then a guess for each one waiting.
  function timeLeft(mode) {
    if (!run) return null;
    return Math.round((run.left ?? guess(run.id || '', mode)) + run.queue.slice(run.done + 1).reduce((n, id) => n + guess(id, mode), 0));
  }

  let currentMode = 'quick';
  const temps = () => (run?.load ? run.load.chips.map((chip) => ({ chip, now: values?.[TEMP[chip]] ?? null, max: limits()[chip] })) : []);
  // Nothing is listed that this PC does not have.
  const fitted_ = (id) => (usb && id === 'files' ? false : id === 'battery' ? !store.parts || !!store.parts.battery : present[id] !== false);
  const view = () => {
    const components = [...['crashes', ...(usb ? ['boot', 'memtest'] : []), 'cpu', 'ram', 'gpu', 'vram'], ...drives().map((x) => `drive:${x.id}`), 'files', 'cooling', 'power', 'board', 'bios', 'battery', 'network', ...HANDS].filter(fitted_).map((id) => {
      const timed = !!(SECONDS[id] || id === 'ram' || id.startsWith('drive:'));
      const times = timed ? [guess(id, 'quick'), guess(id, 'full')] : null;
      return { id, title: title(id), hands: HANDS.includes(id), timed, times, outside: id === 'memtest', group: HANDS.includes(id) ? 'Hands-on' : id === 'crashes' || id === 'boot' ? 'History' : 'Hardware' };
    });
    const fitted = d.list(store.parts?.sticks).map((s) => s.serial);
    const explained = Object.fromEntries(components.map((c) => [c.id, explain(c.id, store, c.title)]).filter(([, x]) => x));
    return {
      rev, parts: store.parts, results: store.results, sticks: store.sticks, components, explained,
      verdict: d.verdict(components, store.results), guide: d.stickGuide(store.known, store.sticks, fitted, store.results),
      totals: { quick: total('quick'), full: total('full') },
      problems: usb ? Object.fromEntries(Object.keys(PROBLEMS).map((name) => [name, problem(name)])) : null,
      running: run ? { id: run.id, title: run.id ? title(run.id) : 'Reading parts', share: run.share, step: run.done + 1, steps: run.total, left: run.total ? timeLeft(currentMode) : null, temps: temps() } : null,
    };
  };

  // Forget what was found, for a fresh start after a repair.
  function clear() {
    if (run) throw new Error('A test is already running');
    // Overnight memory reports already read stay read, so clearing does not bring old results back.
    Object.assign(store, { results: {}, sticks: {}, known: {}, fans: {}, history: null, dumps: [] });
    save();
  }

  return {
    view, record, devices, clear, stop, reading, warnings, loadParts, title, memtest, note,
    start: (ids, mode, allowNoTemp) => { currentMode = mode; return start(ids, mode, allowNoTemp); },
    data: () => store,
    busy: () => !!run,
  };
}
module.exports = { createEngine, TITLES, HANDS, SECONDS };
