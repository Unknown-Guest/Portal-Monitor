const TABS = [['processes', 'Processes'], ['startup', 'Startup'], ['monitor', 'Monitor'], ['history', 'History'], ['test', 'PC health'], ['settings', 'Settings']];
const COLUMNS = [['name', 'Name'], ['cpu', 'CPU'], ['mem', 'Memory'], ['gpu', 'GPU'], ['disk', 'Disk'], ['net', 'Net']];
const SPANS = [[5, '5 min'], [15, '15 min'], [60, '1 hour'], [360, '6 hours'], [1440, '24 hours'], [4320, '3 days'], [10080, '7 days'], [43200, '30 days']];
const HOURS_TEXT = { 1: '1 hour', 6: '6 hours', 12: '12 hours', 24: '24 hours', 72: '3 days', 168: '7 days', 336: '14 days', 720: '30 days' };

let tab = 'processes', state = { apps: [], settings: null }, search = '', sort = 'cpu', down = true;
const open = new Set();
const live = [];   // the last two minutes, for the live graphs

const temp = (c) => degrees(c, state.settings?.fahrenheit);

// ---------- graphs ----------
const NS = 'http://www.w3.org/2000/svg';
const shape = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
// A line per unbroken stretch, so gaps in the record show as gaps.
function graph(values, top, className = 'graph') {
  const svg = shape('svg', { viewBox: '0 0 600 100', preserveAspectRatio: 'none', class: className });
  for (const y of [25, 50, 75]) svg.append(shape('line', { x1: 0, x2: 600, y1: y, y2: y }));
  const step = 600 / Math.max(1, values.length - 1);
  let run = [];
  const draw = () => {
    if (run.length === 1) run.push([run[0][0] + 1.5, run[0][1]]);
    if (run.length) {
      const points = run.map((p) => p.join(',')).join(' ');
      svg.append(shape('polygon', { points: `${run[0][0]},100 ${points} ${run[run.length - 1][0]},100` }), shape('polyline', { points }));
    }
    run = [];
  };
  values.forEach((v, i) => {
    if (v === null || v === undefined) draw();
    else run.push([+(i * step).toFixed(1), +(98 - 96 * Math.min(1, v / top)).toFixed(1)]);
  });
  draw();
  return svg;
}
const ceiling = (values, floor) => Math.max(floor, ...values.filter((v) => v !== null)) * 1.1;

// ---------- processes ----------
const cell = (value, hot) => el('span', { className: `cell${hot ? ' hot' : ''}` }, value);
const figures = (p) => [cell(percent(p.cpu), p.cpu >= 50), cell(bytes(p.mem), p.mem > 4 * 1024 ** 3), cell(percent(p.gpu), p.gpu >= 80), cell(speed(p.disk)), cell(speed(p.net))];
function endButton(app, process) {
  const target = process || app;
  const b = button('End task', () => {
    const go = () => act('end', app.key, process ? process.pid : null);
    if (!target.ask) return go();
    const many = !process && app.processes.length > 1 ? `${app.processes.length} processes` : '';
    ask(`End ${target.name}?`, [many, target.admin ? 'Admin' : ''].filter(Boolean).join(' \u00b7 '), 'End task', go);
  }, 'danger small');
  b.disabled = target.critical;
  return b;
}
function rows() {
  const want = search.trim().toLowerCase();
  const list = state.apps.filter((a) => !want || a.name.toLowerCase().includes(want) || a.path.toLowerCase().includes(want) || a.processes.some((p) => String(p.pid) === want));
  list.sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : (a[sort] ?? -1) - (b[sort] ?? -1) || b.name.localeCompare(a.name)) * (down && sort !== 'name' ? -1 : down ? 1 : -1));
  return list.flatMap((a) => {
    const many = a.processes.length > 1;
    const flip = () => { if (open.has(a.key)) open.delete(a.key); else open.add(a.key); paint(); };
    const row = el('div', { className: 'proc' },
      el('span', { className: 'who' },
        many ? iconButton(open.has(a.key) ? 'Hide processes' : 'Show processes', open.has(a.key) ? 'shut' : 'open', flip, 'bare') : el('span', { className: 'bare' }),
        logo(a.path), el('span', { className: 'name', title: a.path || a.name }, a.name), many ? el('small', {}, String(a.processes.length)) : null),
      figures(a),
      el('span', { className: 'actions' }, a.path ? iconButton(`Open folder of ${a.name}`, 'folder', () => act('folder', a.path), 'small') : el('span', { className: 'small' }), endButton(a)));
    if (!many || !open.has(a.key)) return [row];
    return [row, ...[...a.processes].sort((x, y) => y.cpu - x.cpu || x.pid - y.pid).map((p) => el('div', { className: 'proc child' },
      el('span', { className: 'who' }, el('span', { className: 'name' }, p.name), el('small', {}, `PID ${p.pid}`)), figures(p),
      el('span', { className: 'actions' }, endButton(a, p))))];
  });
}
function processes() {
  const input = el('input', { type: 'search', placeholder: 'Search', value: search, oninput: () => { search = input.value; paint(); } });
  input.setAttribute('aria-label', 'Search');
  return [el('div', { className: 'tools' }, input), el('div', { className: 'proc head' }, COLUMNS.map(([key, label]) => {
    const b = button(label, () => { if (sort === key) down = !down; else { sort = key; down = true; } render(); }, sort === key ? 'sorted' : '');
    if (sort === key) b.append(el('span', { className: down ? 'arrow' : 'arrow up' }));
    return b;
  }), el('span', {})), el('div', { id: 'live' }, rows())];
}

// ---------- startup ----------
let starting = null;
async function loadStartup() { starting = await act('startup') || []; if (tab === 'startup') render(); }
function startup() {
  if (!starting) return [el('div', { className: 'empty' }, 'Loading')];
  if (!starting.length) return [el('div', { className: 'empty' }, 'Nothing starts with Windows')];
  return [el('div', { className: 'rows' }, [...starting].sort((a, b) => a.name.localeCompare(b.name)).map((s) => el('div', { className: 'item' },
    logo(s.path), el('span', { className: 'grow' }, s.name.replace(/\.lnk$/i, ''), el('small', {}, s.everyone ? 'All users' : 'This user')),
    iconButton(`Open folder of ${s.name}`, 'folder', () => act('folder', s.path), 'small'),
    toggle(s.on, async (on) => { starting = await act('setStartup', s.id, on) || starting; render(); }, `Start ${s.name} with Windows`))))];
}

// ---------- monitor ----------
function card(title, figure, detail, values, top) {
  return el('div', { className: 'card' }, el('h2', {}, title), el('strong', {}, figure), el('span', { className: 'detail' }, detail), graph(values, top));
}
const line = (...parts) => parts.filter(Boolean).join(' \u00b7 ');
function monitorPage() {
  const v = state.values, s = state.sys;
  if (!v) return [el('div', { className: 'empty' }, 'Reading')];
  const past = (key) => [...Array(120 - live.length).fill(null), ...live.map((x) => x[key])];
  const cards = [
    card('CPU', percent(v.cpu), line(v.cpuTemp && temp(v.cpuTemp), v.cpuMhz && ghz(v.cpuMhz), v.cpuPower && watts(v.cpuPower)), past('cpu'), 100),
    card('RAM', percent(v.ram), `${bytes(s.ramUsed)} / ${bytes(s.ramTotal)}`, past('ram'), 100),
    card('GPU', percent(v.gpu), line(v.gpuTemp && temp(v.gpuTemp), v.gpuClock && megahertz(v.gpuClock), v.gpuPower && watts(v.gpuPower)), past('gpu'), 100),
    card('Disk', percent(v.disk), `R ${speed(s.diskRead)} \u00b7 W ${speed(s.diskWrite)}`, past('disk'), 100),
    card('Download', speed(v.down), '', past('down'), ceiling(past('down'), 102400)),
    card('Upload', speed(v.up), '', past('up'), ceiling(past('up'), 102400)),
  ];
  for (const [key, title] of [['cpuTemp', 'CPU temp'], ['gpuTemp', 'GPU temp'], ['driveTemp', 'Drive temp']]) {
    if (v[key] !== null) cards.push(card(title, temp(v[key]), '', past(key), 110));
  }
  if (v.vram !== null) cards.push(card('VRAM', bytes(v.vram), '', past('vram'), ceiling(past('vram'), 1024 ** 3)));
  if (v.fps !== null) cards.push(card('FPS', String(Math.round(v.fps)), v.low ? `1% low ${Math.round(v.low)}` : '', past('fps'), ceiling(past('fps'), 60)));
  const readings = state.sensors.filter((x) => x.kind === 'temp' || x.kind === 'fan').map((x) => el('div', { className: 'item' }, el('span', { className: 'grow' }, x.name, el('small', {}, x.device)),
    el('b', {}, x.kind === 'fan' ? `${Math.round(x.value)} RPM` : temp(x.value))));
  return [el('div', { className: 'cards' }, cards), readings.length ? el('div', { className: 'card' }, el('h2', {}, 'Temperatures and fans'), el('div', {}, readings)) : null];
}

// ---------- history ----------
let range = 60, data = null, chosen = null, detail = null;
const TRACKS = [['CPU', 'cpu', 100, percent], ['RAM', 'ram', 100, percent], ['GPU', 'gpu', 100, percent], ['Disk', 'disk', 100, percent],
  ['Download', 'down', 0, speed], ['Upload', 'up', 0, speed], ['CPU temp', 'cpuTemp', 110, (v) => temp(v)], ['GPU temp', 'gpuTemp', 110, (v) => temp(v)],
  ['Drive temp', 'driveTemp', 110, (v) => temp(v)], ['FPS', 'fps', 0, (v) => frames(v)], ['1% low', 'low', 0, (v) => frames(v)],
  ['CPU speed', 'cpuMhz', 0, ghz], ['CPU power', 'cpuPower', 0, watts], ['GPU speed', 'gpuClock', 0, megahertz], ['GPU power', 'gpuPower', 0, watts], ['VRAM', 'vram', 0, bytes]];
const frames = (v) => (v === null ? '\u2014' : String(Math.round(v)));
async function loadHistory() {
  const to = Date.now() + 1000;
  data = await act('history', to - range * 60000, to);
  if (tab === 'history') render();
}
async function choose(t) {
  chosen = t;
  detail = await act('historyAt', t);
  render();
}
const stamp = (t) => new Date(t).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
function track([title, key, top, format]) {
  const at = data.fields.indexOf(key);
  const values = data.points.map((p) => (p ? p[at] : null));
  if (values.every((v) => v === null)) return null;
  const index = chosen === null ? -1 : Math.floor((chosen - data.from) / data.step);
  const last = [...values].reverse().find((v) => v !== null);
  const box = el('div', { className: 'plot' }, graph(values, top || ceiling(values, 1)));
  const at_ = (t, className) => {
    if (t < data.from || t > data.to) return;
    const mark = el('i', { className });
    mark.style.left = `${(100 * (t - data.from)) / (data.to - data.from)}%`;
    box.append(mark);
  };
  data.marks.forEach((t) => at_(t, 'mark'));
  if (chosen !== null) at_(chosen, 'cursor');
  box.onclick = (e) => { const r = box.getBoundingClientRect(); choose(data.from + ((e.clientX - r.left) / r.width) * (data.to - data.from)); };
  return el('div', { className: 'track' }, el('span', { className: 'label' }, title), box, el('b', {}, format(index >= 0 ? values[index] ?? null : last ?? null)));
}
function history_() {
  const spans = SPANS.filter(([m]) => m <= state.settings.hours * 60);
  const tools = el('div', { className: 'tools' },
    el('div', { className: 'chips' }, spans.map(([m, label]) => button(label, () => { range = m; chosen = detail = null; loadHistory(); }, range === m ? 'on' : ''))),
    el('span', { className: 'grow' }),
    button('That lagged', async () => { await act('mark'); loadHistory(); }, '', 'pin'),
    button(state.paused ? 'Carry on' : 'Pause', async () => { await act('pause', !state.paused); state.paused = !state.paused; loadHistory(); }, state.paused ? 'primary' : '', state.paused ? 'play' : 'pause'));
  if (!data) return [tools, el('div', { className: 'empty' }, 'Loading')];
  const tracks = TRACKS.map(track).filter(Boolean);
  const times = el('div', { className: 'times' }, el('span', {}, stamp(data.from)), el('span', {}, stamp(data.to)));
  const marks = data.marks.length ? el('div', { className: 'chips' }, data.marks.slice(-12).map((t) => button(stamp(t), () => choose(t), '', 'pin'))) : null;
  const then = chosen === null ? null : el('div', { className: 'card' }, el('h2', {}, stamp(detail?.t ?? chosen)),
    detail ? [el('div', { className: 'proc head then' }, COLUMNS.map(([, label]) => el('span', {}, label))),
      ...detail.apps.sort((a, b) => b.cpu - a.cpu || b.mem - a.mem).map((a) => el('div', { className: 'proc then' },
        el('span', { className: 'who' }, logo(a.path), el('span', { className: 'name' }, a.name)), figures(a)))] : el('div', { className: 'empty' }, 'Not recorded'));
  return [tools, marks, tracks.length ? el('div', { className: 'card tracks' }, tracks, times) : el('div', { className: 'empty' }, 'Nothing recorded yet'), then];
}

// ---------- settings ----------
let info = null;
async function loadInfo() { info = await act('info'); if (tab === 'settings') render(); }
const save = async (input) => { state.settings = await act('settings', input) || state.settings; render(); };
const setting = (label, control) => el('div', { className: 'item' }, el('span', { className: 'grow' }, label), control);
const flip = (label, checked, onchange) => setting(label, toggle(checked, onchange, label));
function select(label, options, value, onchange) {
  const s = el('select', { onchange: () => onchange(s.value) }, options.map(([v, text]) => el('option', { value: v, selected: String(v) === String(value) }, text)));
  s.setAttribute('aria-label', label);
  return setting(label, s);
}
function shortcut(value, onchange) {
  const row = select('Shortcut', state.keys.map((k) => [k, k.replace('Control', 'Ctrl')]), value, onchange);
  if (state.keyTaken) row.insertBefore(el('b', { className: 'taken' }, 'In use'), row.lastChild);
  return row;
}
function number(label, value, onchange) {
  const input = el('input', { type: 'number', value, className: 'number-input', onchange: () => onchange(Number(input.value)) });
  input.setAttribute('aria-label', label);
  return setting(label, input);
}
let installing = false;
function installButton() {
  const b = button(installing ? 'Installing' : 'Install', async () => {
    installing = true; render();
    await act('installDriver');
    installing = false; render();
  }, 'small');
  b.disabled = installing;
  b.id = 'install-driver';
  return b;
}
function settings() {
  const s = state.settings, o = s.overlay, overlay = (change) => save({ overlay: change });
  const group = (title, ...kids) => el('div', { className: 'card' }, el('h2', {}, title), el('div', {}, kids));
  return [el('div', { className: 'columns' },
    group('General',
      flip('Start with Windows', s.startWithWindows, (v) => save({ startWithWindows: v })),
      flip('Keep recording when closed', s.keepRecording, (v) => save({ keepRecording: v })),
      flip('Open with Ctrl+Shift+Esc', !!info?.taskmgr, async (v) => { await act('setTaskmgr', v); loadInfo(); }),
      select('Temperature', [['c', '\u00b0C'], ['f', '\u00b0F']], s.fahrenheit ? 'f' : 'c', (v) => save({ fahrenheit: v === 'f' }))),
    group('History',
      select('Keep', (info?.hours || [s.hours]).map((h) => [h, HOURS_TEXT[h]]), s.hours, (v) => save({ hours: Number(v) }).then(loadInfo)),
      setting('On disk', el('b', {}, bytes(info?.historyBytes))),
      setting('Delete history', button('Delete', () => ask('Delete history?', '', 'Delete', async () => { await act('clearHistory'); data = chosen = detail = null; loadInfo(); }), 'danger small'))),
    group('Overlay',
      flip('Overlay', o.on, (v) => overlay({ on: v })), shortcut(o.key, (v) => overlay({ key: v })),
      flip('FPS', o.fps, (v) => overlay({ fps: v })), flip('CPU', o.cpu, (v) => overlay({ cpu: v })), flip('GPU', o.gpu, (v) => overlay({ gpu: v })),
      flip('RAM', o.ram, (v) => overlay({ ram: v })), flip('Storage', o.storage, (v) => overlay({ storage: v })),
      flip('1% low FPS', o.low, (v) => overlay({ low: v })), flip('Clock speeds', o.clocks, (v) => overlay({ clocks: v })),
      flip('Power', o.power, (v) => overlay({ power: v })), flip('VRAM', o.vram, (v) => overlay({ vram: v })),
      select('Storage shows', [['temp', 'Temperature'], ['usage', 'Usage']], o.storageShows, (v) => overlay({ storageShows: v })),
      select('Position', [['top-left', 'Top left'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left'], ['bottom-right', 'Bottom right']], o.corner, (v) => overlay({ corner: v })),
      select('Opacity', [30, 50, 70, 85, 100].map((n) => [n, `${n}%`]), o.opacity, (v) => overlay({ opacity: Number(v) }))),
    group('Warnings',
      flip('Warnings', s.warn, (v) => save({ warn: v })),
      number('CPU \u00b0C', s.warnCpuTemp, (v) => save({ warnCpuTemp: v })), number('GPU \u00b0C', s.warnGpuTemp, (v) => save({ warnGpuTemp: v })),
      number('Drive \u00b0C', s.warnDriveTemp, (v) => save({ warnDriveTemp: v })), number('Usage %', s.warnUsage, (v) => save({ warnUsage: v })),
      number('Usage seconds', s.warnSeconds, (v) => save({ warnSeconds: v }))),
    group('Tests',
      number('Stop at CPU \u00b0C', s.testCpuMax, (v) => save({ testCpuMax: v })), number('Stop at GPU \u00b0C', s.testGpuMax, (v) => save({ testGpuMax: v }))),
    group('Portal Monitor',
      setting('CPU', el('b', { id: 'own-cpu' }, state.own ? `${state.own.cpu.toFixed(1)}%` : '\u2014')),
      setting('RAM', el('b', { id: 'own-mem' }, state.own ? bytes(state.own.mem) : '\u2014')),
      setting('Sensors', el('b', {}, state.admin ? 'Full' : 'Limited')),
      setting('PawnIO driver', state.driver ? el('b', {}, 'Installed') : installButton()),
      setting(`Version ${info?.version || ''}`, info?.ready ? button('Restart to update', () => act('install'), 'small primary') : button('Check', async () => { await act('checkUpdates'); setTimeout(loadInfo, 3000); }, 'small')),
      info?.status ? setting('Update', el('b', {}, info.status)) : null))];
}

// ---------- the page ----------
const PAGES = { processes, startup, monitor: monitorPage, history: history_, test: testPage, settings };
function chrome() {
  document.body.classList.toggle('framed', !!state.titlebar);
  $('#nav').replaceChildren(...TABS.map(([key, label]) => button(label, () => {
    tab = key;
    $('#main').scrollTop = 0;
    if (key === 'startup') loadStartup();
    if (key === 'history') loadHistory();
    if (key === 'settings') loadInfo();
    render();
  }, tab === key ? 'on' : '', key)));
  [...$('#nav').children].forEach((b) => { b.title = b.textContent; });
  $('#sub').textContent = state.paused ? 'Recording paused' : '';
  $('#sub').classList.toggle('paused', !!state.paused);
}
function banner() {
  return state.warnings?.length ? el('div', { id: 'warnings' }, state.warnings.map((w) => el('div', { className: 'banner' },
    el('span', { className: 'grow' }, w.label), el('b', {}, w.unit === 'temp' ? temp(w.value) : percent(w.value))))) : el('div', { id: 'warnings', hidden: true });
}
function render() {
  chrome();
  if (!state.settings) return;
  const focused = document.activeElement?.type === 'search';
  const at = focused ? document.activeElement.selectionStart : 0;
  const scroll = $('#main').scrollTop;
  $('#main').replaceChildren(el('h1', {}, TABS.find(([k]) => k === tab)[1]), banner(), ...PAGES[tab]().flat().filter(Boolean));
  $('#main').scrollTop = scroll;
  if (focused) { const i = $('input[type=search]'); i?.focus(); i?.setSelectionRange(at, at); }
}
// Redraws only what moves, so a click or a typed word is never lost under a new reading.
let held = false;
function paint() {
  $('#warnings')?.replaceWith(banner());
  if (tab === 'processes') { if (!held) $('#live')?.replaceChildren(...rows()); }
  else if (tab === 'monitor') render();
  else if (tab === 'test') { if (state.test.rev !== drawn && !held) render(); }
  // Redrawn once when the driver turns up, which can be some seconds after installing it.
  else if (tab === 'settings' && !!$('#install-driver') && state.driver) render();
  // And when the shortcut has switched the overlay, or become free or taken.
  else if (tab === 'settings' && ($('[aria-label="Overlay"]')?.checked !== state.settings.overlay.on || !!$('.taken') !== state.keyTaken)) render();
  else if (tab === 'settings' && state.own && $('#own-cpu')) { $('#own-cpu').textContent = `${state.own.cpu.toFixed(1)}%`; $('#own-mem').textContent = bytes(state.own.mem); }
}
document.addEventListener('pointerdown', () => { held = true; });
document.addEventListener('pointerup', () => setTimeout(() => { held = false; }, 50));

// The USB system is the PC health page and a way to turn the PC off.
function usbScreen() {
  TABS.splice(0, TABS.length, ['test', 'PC health']);
  tab = 'test';
  const power = (label, what) => button(label, () => ask(`${label}?`, '', label, () => act('power', what)));
  $('#rail').append(el('div', { className: 'power' }, power('Restart', 'restart'), power('Shut down', 'off')));
}
function receive(next) {
  const first = !state.settings;
  state = next;
  if (first && next.usb) { usbScreen(); chrome(); }
  if (next.values) { live.push(next.values); if (live.length > 120) live.shift(); }
  $('#sub').textContent = state.paused ? 'Recording paused' : '';
  $('#sub').classList.toggle('paused', !!state.paused);
  if (first) render(); else paint();
}
window.monitor.on(receive);
call('state').then(receive);
setInterval(() => { if (tab === 'history' && !state.paused && chosen === null && !document.hidden) loadHistory(); }, 5000);
