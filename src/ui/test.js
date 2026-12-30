// The Test page. The hands-on tests run here; everything else is run by the app and shown here.
const RESULT = { pass: 'Pass', fail: 'Fail', none: 'Not tested' };
let hideSerials = false, drawn = -1;

const span = (s) => (s === null || s === undefined ? '' : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.ceil(s / 60)} min` : `${Math.round(s)} s`);

// Asks what needs asking, then starts.
async function begin(ids, mode) {
  const needs = await act('testWarnings', ids, mode);
  if (!needs) return;
  const go = async (allow) => { await act('testStart', ids, mode, allow); };
  const cpu = needs.noTemp.includes('cpu') && !state.driver;
  if (cpu) return ask('Install PawnIO first?', 'Without it there is no CPU temperature', 'Continue without', () => go(mode === 'quick'), ['Install', async () => { await act('installDriver'); }]);
  if (needs.noTemp.length && mode === 'quick') return ask('No temperature reading', `${needs.noTemp.join(' and ').toUpperCase()}: run the short load test anyway?`, 'Run', () => go(true));
  go(false);
}

function detailsOf(c) {
  const p = state.test.parts;
  if (!p) return '';
  if (c.id === 'cpu') return p.cpu;
  if (c.id === 'gpu' || c.id === 'vram') return [p.gpus].flat().filter(Boolean).map((g) => g.name).join(', ');
  if (c.id === 'ram') return [p.sticks].flat().filter(Boolean).map((s) => `${s.slot}: ${s.part} ${s.serial}`).join(' \u00b7 ');
  if (c.id === 'board') return p.board;
  if (c.id.startsWith('drive:')) { const x = [p.drives].flat().find((q) => `drive:${q.id}` === c.id); return x ? `${x.model} \u00b7 ${bytes(x.size)}` : ''; }
  return '';
}

function details(c, x) {
  const b = button('Details', () => showWhy(x), 'small danger');
  b.setAttribute('aria-label', `Details ${c.title}`);
  return b;
}

function testRow(c) {
  const t = state.test, r = t.results[c.id], busy = !!t.running, now = t.running?.id === c.id;
  const run = (label, mode) => {
    const b = button(label, () => (c.hands ? HANDS_ON[c.id]() : begin([c.id], mode)), 'small');
    b.disabled = busy;
    b.setAttribute('aria-label', `${label} ${c.title}`);
    if (c.times) b.append(el('small', {}, span(c.times[mode === 'full' ? 1 : 0])));
    return b;
  };
  return el('div', { className: `item test ${r?.status || 'none'}` },
    el('b', { className: 'verdict' }, now ? 'Testing' : RESULT[r?.status || 'none']),
    el('span', { className: 'grow' }, c.title,
      el('small', {}, detailsOf(c)), r ? el('small', { className: 'found' }, r.detail) : null, r?.next ? el('small', { className: 'next' }, r.next) : null),
    el('span', { className: 'runs' }, t.explained[c.id] ? details(c, t.explained[c.id]) : null, c.timed ? [run('Quick', 'quick'), run('Full', 'full')] : run('Test', 'full')));
}

// Everything about one fault.
function explanation(x) {
  const part = (name, tag, items) => (items.length ? [el('h3', {}, name), el(tag, {}, items.map((i) => el('li', {}, i)))] : []);
  return el('div', { className: 'why' }, el('p', {}, x.what), part('Found', 'ul', x.found), part('Possible causes', 'ul', x.causes), part('What to do', 'ol', x.steps));
}
function showWhy(x) {
  const close = () => { $('#modal').hidden = true; };
  $('#modal').replaceChildren(el('div', { className: 'box wide' }, el('h2', {}, x.title), explanation(x), el('div', { className: 'row' }, button('Close', close, 'primary'))));
  $('#modal').hidden = false;
}

function verdictCard(v) {
  if (!v) return null;
  const tally = [v.fail ? `${v.fail} failed` : null, `${v.pass} passed`, `${v.none} not tested`].filter(Boolean).join(' \u00b7 ');
  return el('div', { className: `card verdicts${v.part ? ' fail' : ''}` },
    el('h2', {}, v.part ? (v.suspected ? 'Suspected fault' : 'Likely fault') : 'No fault found'),
    v.part ? el('strong', {}, v.part) : null,
    v.next ? el('b', { className: 'next' }, v.next) : null,
    v.id && state.test.explained[v.id] ? explanation(state.test.explained[v.id]) : null,
    v.also?.length ? el('span', { className: 'detail' }, `Also failed: ${v.also.join(', ')}`) : null,
    el('span', { className: 'detail' }, tally));
}

// The sticks, each to be tried by itself.
function guideCard(g, busy) {
  if (!g) return null;
  const word = (a) => (!a ? 'Not tested' : a.status === 'fail' ? 'Fail' : a.mode === 'full' ? 'No errors' : 'Short run');
  const rows = g.sticks.map((s) => el('div', { className: `item test ${s.alone?.status === 'fail' ? 'fail' : 'none'}` },
    el('b', { className: 'verdict' }, word(s.alone)),
    el('span', { className: 'grow' }, `${s.part} ${s.serial}`, el('small', {}, [s.slot, s.size ? bytes(s.size) : null, s.fitted ? 'Fitted' : 'Not fitted'].filter(Boolean).join(' \u00b7 ')))));
  let step = null;
  if (g.step?.test) {
    const b = button('Test this stick', () => begin(['ram'], 'full'), 'primary');
    b.disabled = busy;
    step = el('div', { className: 'row step' }, b);
  } else if (g.step) step = el('div', { className: 'row step' }, el('b', {}, `Shut down, fit only ${g.step.serial}`));
  return el('div', { className: 'card' }, el('h2', {}, 'RAM sticks, one at a time'),
    g.faulty.length ? el('b', { className: 'next bad' }, `Replace ${g.faulty.join(', ')}`) : null, el('div', {}, rows), step);
}

function runningCard(running) {
  const fill = el('i', {});
  fill.style.width = `${running.steps ? (100 * (running.step - 1 + (running.share || 0) / 100)) / running.steps : 0}%`;
  const temps = running.temps.map((x) => el('span', { className: x.now !== null && x.now >= x.max - 5 ? 'hot' : '' }, `${x.chip.toUpperCase()} ${x.now === null ? '\u2014' : temp(x.now)} / ${temp(x.max)}`));
  return el('div', { className: 'card running' },
    el('div', { className: 'row' }, el('span', { className: 'grow' }, `${running.title}${running.steps ? ` \u00b7 ${running.step} of ${running.steps}` : ''}`), el('b', {}, running.left === null ? '' : `${span(running.left)} left`)),
    el('div', { className: 'bar' }, fill), temps.length ? el('div', { className: 'row temps' }, temps) : null);
}

function testPage() {
  const t = state.test;
  drawn = t.rev;
  const running = t.running;
  const start = (label, mode, className) => {
    const b = button(label, () => begin(null, mode), className);
    b.disabled = !!running;
    b.append(el('small', {}, span(t.totals[mode])));
    return b;
  };
  const clear = button('Clear', () => ask('Clear all results?', '', 'Clear', () => act('testClear')));
  clear.disabled = !!running;
  const tools = el('div', { className: 'tools' }, start('Quick check', 'quick', 'primary'), start('Full check', 'full'),
    running ? button('Stop', () => act('testStop'), 'danger') : null, el('span', { className: 'grow' }),
    el('label', { className: 'hide' }, 'Hide serials', toggle(hideSerials, (v) => { hideSerials = v; }, 'Hide serials')),
    clear, button('Save report', () => act('testReport', hideSerials)));
  const atRisk = t.components.some((c) => (c.id.startsWith('drive:') || c.id === 'ram') && t.results[c.id]?.status === 'fail');
  const groups = ['History', 'Hardware', 'Hands-on'].map((g) => [el('h2', { className: 'group' }, g), el('div', { className: 'rows' }, t.components.filter((c) => c.group === g).map(testRow))]);
  return [tools, running ? runningCard(running) : null, atRisk ? el('div', { className: 'banner' }, 'Back up your files now') : null,
    verdictCard(t.verdict), guideCard(t.guide, !!running), ...groups.flat()];
}

// ---------- hands-on tests ----------
const closeModal = () => { $('#modal').hidden = true; $('#modal').replaceChildren(); };
// A box with Pass and Fail; stop() tidies whatever the test started.
function judge(id, title, body, detail, stop = () => {}) {
  const done = async (status) => { const text = detail(status); stop(); closeModal(); if (status) await act('testRecord', id, status, text); };
  $('#modal').replaceChildren(el('div', { className: 'box wide' }, el('h2', {}, title), body,
    el('div', { className: 'row' }, button('Cancel', () => done(null)), button('Fail', () => done('fail'), 'danger'), button('Pass', () => done('pass'), 'primary'))));
  $('#modal').hidden = false;
}

const HANDS_ON = {
  speakers() {
    const audio = new AudioContext();
    const play = (pan) => {
      const tone = audio.createOscillator(), level = audio.createGain(), side = audio.createStereoPanner();
      tone.frequency.value = 440;
      level.gain.value = 0.15;
      side.pan.value = pan;
      tone.connect(level).connect(side).connect(audio.destination);
      tone.start();
      tone.stop(audio.currentTime + 1);
    };
    judge('speakers', 'Speakers', el('div', { className: 'row' }, button('Left', () => play(-1)), button('Both', () => play(0)), button('Right', () => play(1))),
      (s) => (s === 'pass' ? 'Heard on both sides' : 'Not heard properly'), () => audio.close());
  },
  async microphone() {
    let stream = null, audio = null, timer = null, loudest = 0;
    const fill = el('i', {});
    judge('microphone', 'Microphone', el('div', { className: 'bar' }, fill), (s) => `${s === 'pass' ? 'Picked up sound' : 'No usable sound'}, peak ${Math.round(loudest * 100)}%`,
      () => { clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); audio?.close(); });
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audio = new AudioContext();
      const meter = audio.createAnalyser(), samples = new Uint8Array(512);
      audio.createMediaStreamSource(stream).connect(meter);
      timer = setInterval(() => {
        meter.getByteTimeDomainData(samples);
        const level = Math.max(...samples.map((v) => Math.abs(v - 128))) / 128;
        loudest = Math.max(loudest, level);
        fill.style.width = `${Math.min(100, level * 140)}%`;
      }, 80);
    } catch { toast('No microphone'); }
  },
  display() {
    const colours = ['#ff0000', '#00ff00', '#0000ff', '#ffffff', '#000000', '#808080'];
    let at = 0;
    const screen = el('div', { className: 'screen', tabIndex: 0 });
    const verdict = () => { screen.remove(); if (document.fullscreenElement) document.exitFullscreen(); judge('display', 'Display', el('p', { className: 'detail' }, 'Dead pixels, lines, patches?'), (s) => (s === 'pass' ? 'No faults seen' : 'Faults seen')); };
    const next = () => { if (at >= colours.length) return verdict(); screen.style.background = colours[at++]; };
    screen.onclick = next;
    screen.onkeydown = (e) => { e.preventDefault(); if (e.key === 'Escape') verdict(); else next(); };
    document.body.append(screen);
    screen.requestFullscreen().catch(() => {});
    screen.focus();
    next();
  },
  keyboard() {
    const rows = [['Escape', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
      ['Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal', 'Backspace'],
      ['Tab', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight', 'Backslash'],
      ['CapsLock', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote', 'Enter'],
      ['ShiftLeft', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash', 'ShiftRight'],
      ['ControlLeft', 'MetaLeft', 'AltLeft', 'Space', 'AltRight', 'ControlRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight'],
      ['Insert', 'Home', 'PageUp', 'Delete', 'End', 'PageDown', 'PrintScreen', 'ScrollLock', 'Pause'],
      ['NumLock', 'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract', 'Numpad7', 'Numpad8', 'Numpad9', 'NumpadAdd', 'Numpad4', 'Numpad5', 'Numpad6'],
      ['Numpad1', 'Numpad2', 'Numpad3', 'Numpad0', 'NumpadDecimal', 'NumpadEnter']];
    const short = (c) => ({ Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
      ArrowLeft: 'Left', ArrowUp: 'Up', ArrowDown: 'Down', ArrowRight: 'Right', Backspace: 'Bksp', CapsLock: 'Caps', MetaLeft: 'Win', PageUp: 'PgUp', PageDown: 'PgDn', PrintScreen: 'PrtSc', ScrollLock: 'ScrLk', NumLock: 'NumLk', Escape: 'Esc',
      NumpadDivide: 'Num /', NumpadMultiply: 'Num *', NumpadSubtract: 'Num -', NumpadAdd: 'Num +', NumpadDecimal: 'Num .', NumpadEnter: 'Num Ent' }[c] || c.replace(/^(Key|Digit)/, '').replace(/(Left|Right)$/, '').replace('Control', 'Ctrl').replace('Numpad', 'Num '));
    const keys = new Map(), hit = new Set();
    const board = el('div', { className: 'keys' }, rows.map((r) => el('div', {}, r.map((code) => { const k = el('span', {}, short(code)); keys.set(code, k); return k; }))));
    const press = (e) => { e.preventDefault(); hit.add(e.code); keys.get(e.code)?.classList.add('on'); };
    document.addEventListener('keydown', press, true);
    document.addEventListener('keyup', press, true);
    judge('keyboard', 'Keyboard', board, () => `${[...keys.keys()].filter((k) => hit.has(k)).length} of ${keys.size} keys pressed`,
      () => { document.removeEventListener('keydown', press, true); document.removeEventListener('keyup', press, true); });
  },
  mouse() {
    const hit = new Set();
    const marks = Object.fromEntries(['Left', 'Middle', 'Right', 'Back', 'Forward', 'Wheel up', 'Wheel down'].map((n) => [n, el('span', {}, n)]));
    const mark = (name) => { hit.add(name); marks[name].classList.add('on'); };
    const pad = el('div', { className: 'pad' }, Object.values(marks));
    pad.onmousedown = (e) => { e.preventDefault(); const n = ['Left', 'Middle', 'Right', 'Back', 'Forward'][e.button]; if (n) mark(n); };
    pad.onmouseup = (e) => e.preventDefault();
    pad.oncontextmenu = (e) => e.preventDefault();
    pad.onwheel = (e) => { e.preventDefault(); mark(e.deltaY < 0 ? 'Wheel up' : 'Wheel down'); };
    judge('mouse', 'Mouse', pad, () => `Worked: ${[...hit].join(', ') || 'nothing'}`);
  },
  async usb() {
    const before = new Set((await act('testUsb') || []).map((x) => x.id));
    const found = new Map();
    const lines = el('div', { className: 'plugged' });
    let open = true;
    judge('usb', 'USB ports: plug one device into each', lines, (s) => `${found.size} devices detected while plugging${s === 'fail' ? ', a port did not work' : ''}`, () => { open = false; });
    while (open) {
      for (const x of await act('testUsb') || []) if (!before.has(x.id)) found.set(x.id, x.name);
      lines.replaceChildren(...[...found.values()].map((n) => el('div', { className: 'item' }, n)));
      await new Promise((r) => setTimeout(r, 1500));
    }
  },
};
