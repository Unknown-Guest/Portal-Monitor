// The PC health page. The hands-on tests run here; everything else is run by the app and shown here.
const RESULT = { pass: 'Pass', fail: 'Fail', suspect: 'Suspected', none: 'Not tested' };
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

// The highest temperatures and fan speeds seen while a test ran.
function highest(p) {
  const all = [...Object.entries(p?.temps || {}).map(([k, v]) => `${k.toUpperCase()} ${temp(v)}`), ...Object.entries(p?.fans || {}).map(([k, v]) => `${k} ${v} RPM`)];
  return all.length ? `Highest: ${all.join(' \u00b7 ')}` : '';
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
      el('small', {}, detailsOf(c)), r ? el('small', { className: 'found' }, r.detail) : null, highest(r?.peaks) ? el('small', {}, highest(r.peaks)) : null,
      r?.was ? el('small', {}, `Was: ${RESULT[r.was]}`) : null, r?.next ? el('small', { className: 'next' }, r.next) : null),
    el('span', { className: 'runs' }, t.explained[c.id] ? details(c, t.explained[c.id]) : null,
      c.outside ? null : c.timed ? [run('Quick', 'quick'), run('Full', 'full')] : run('Test', 'full')));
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
  const tally = [v.fail ? `${v.fail} failed` : null, v.suspect ? `${v.suspect} suspected` : null, `${v.pass} passed`, `${v.none} not tested`].filter(Boolean).join(' \u00b7 ');
  return el('div', { className: `card verdicts${v.part ? ' fail' : ''}` },
    el('h2', {}, v.part ? (v.suspected ? 'Suspected fault' : 'Likely fault') : 'No fault found'),
    v.part ? el('strong', {}, v.part) : null,
    v.next ? el('b', { className: 'next' }, v.next) : null,
    v.id && state.test.explained[v.id] ? explanation(state.test.explained[v.id]) : null,
    v.also?.length ? el('span', { className: 'detail' }, `Also: ${v.also.join(', ')}`) : null,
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
  // On the stick, one press runs everything and then the overnight memory test.
  const night = state.usb ? button('Overnight check', () => ask('Run the overnight check?', '', 'Start', () => act('overnight')), 'primary') : null;
  if (night) night.disabled = !!running;
  const picker = t.problems ? el('div', { className: 'tools' }, el("span", { className: "detail" }, "Problem"), Object.entries(t.problems).map(([name, ids]) => {
    const b = button(name, () => begin(ids, 'full'));
    b.disabled = !!running || !ids.length;
    return b;
  })) : null;
  const tools = el('div', { className: 'tools' }, night, start('Quick check', 'quick', night ? '' : 'primary'), start('Full check', 'full'),
    running ? button('Stop', () => act('testStop'), 'danger') : null, el('span', { className: 'grow' }),
    ...(state.usb ? [] : [button('USB stick', () => usbStick()), button('USB reports', () => usbReports())]),
    el('label', { className: 'hide' }, 'Hide serials', toggle(hideSerials, (v) => { hideSerials = v; }, 'Hide serials')),
    clear, button('Save report', async () => { const where = await act('testReport', hideSerials); if (state.usb && where) toast(`Saved to the stick: ${where}`); }));
  const atRisk = t.components.some((c) => (c.id.startsWith('drive:') || c.id === 'ram') && t.results[c.id]?.status === 'fail');
  const groups = ['History', 'Hardware', 'Hands-on'].map((g) => [el('h2', { className: 'group' }, g), el('div', { className: 'rows' }, t.components.filter((c) => c.group === g).map(testRow))]);
  return [tools, picker, running ? runningCard(running) : null, atRisk ? el('div', { className: 'banner' }, 'Back up your files now') : null,
    verdictCard(t.verdict), guideCard(t.guide, !!running), ...groups.flat()];
}

// ---------- the test USB stick ----------
const BOOT_KEYS = [['ASRock', 'F11'], ['ASUS', 'F8'], ['Acer', 'F12'], ['Dell', 'F12'], ['Gigabyte', 'F12'], ['HP', 'F9'], ['Lenovo', 'F12'], ['MSI', 'F11']];
const box = (...kids) => { $('#modal').replaceChildren(el('div', { className: 'box wide' }, ...kids)); $('#modal').hidden = false; };
const size = (n) => `${(n / 1e9).toFixed(1)} GB`;
let watching = false;

async function usbStick() {
  const job = await act('usbJob');
  if (job && !job.done) return usbProgress();
  box(el('h2', {}, 'USB stick'), el('p', { className: 'detail' }, 'Looking'));
  const found = await act('usbDrives');
  if (!found) return closeModal();
  const rows = found.drives.map((d) => {
    const pick = button('Use', () => usbConfirm(d), 'small');
    pick.disabled = d.small || !!found.problem;
    pick.setAttribute('aria-label', `Use ${d.name}`);
    return el('div', { className: 'item' }, el('span', { className: 'grow' }, d.name, el('small', {}, [size(d.size), d.letters.map((l) => `${l}:`).join(' '), d.small ? 'Too small' : ''].filter(Boolean).join(' \u00b7 '))), pick);
  });
  box(el('h2', {}, 'USB stick'), found.problem ? el('b', { className: 'next bad' }, found.problem) : el('p', { className: 'detail' }, `Version ${found.version} \u00b7 ${size(found.size)} download`),
    el('div', { className: 'rows' }, rows.length ? rows : el('div', { className: 'item' }, 'No USB drive found')),
    el('div', { className: 'row' }, button('Close', closeModal), button('Refresh', usbStick, 'primary')));
}

function usbConfirm(d) {
  const typed = el('input', { type: 'text', autocomplete: 'off', spellcheck: false });
  typed.setAttribute('aria-label', 'Drive name');
  const erase = button('Erase', async () => { erase.disabled = true; await act('usbMake', d.number, d.id, typed.value); if (await act('usbJob')) usbProgress(); else erase.disabled = false; }, 'danger');
  erase.disabled = true;
  typed.oninput = () => { erase.disabled = typed.value.trim().toLowerCase() !== d.name.toLowerCase(); };
  box(el('h2', {}, `Erase ${d.name}?`), el('b', { className: 'next bad' }, `Everything on this ${size(d.size)} drive is deleted`),
    el('label', { className: 'pick' }, `Type ${d.name}`, typed), el('div', { className: 'row' }, button('Cancel', usbStick), erase));
  typed.focus();
}

async function usbProgress() {
  if (watching) return;
  watching = true;
  let hidden = false;
  for (;;) {
    const job = await act('usbJob');
    if (!job) break;
    if (job.error) { box(el('h2', {}, 'USB stick'), el('b', { className: 'next bad' }, job.error), el('div', { className: 'row' }, button('Close', closeModal), button('Try again', usbStick, 'primary'))); break; }
    if (job.done) {
      box(el('h2', {}, 'USB stick ready'), el('h3', {}, 'Boot menu key'),
        el('div', { className: 'bootkeys' }, BOOT_KEYS.map(([maker, key]) => el('div', {}, el('span', {}, maker), el('b', {}, key)))),
        el('div', { className: 'row' }, button('Close', closeModal, 'primary')));
      break;
    }
    if (!hidden) {
      const fill = el('i', {});
      fill.style.width = `${job.percent}%`;
      box(el('h2', {}, job.name || 'USB stick'), el('p', { className: 'detail' }, `${job.stage}${job.percent ? ` ${job.percent}%` : ''}`), el('div', { className: 'bar' }, fill),
        el('div', { className: 'row' }, button('Hide', () => { hidden = true; closeModal(); })));
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  watching = false;
}

async function usbReports() {
  const list = await act('usbReports');
  if (!list) return;
  const rows = list.map((r) => {
    const open = button('Open', () => act('usbOpenReport', r.id), 'small');
    return el('div', { className: 'item' }, el('span', { className: 'grow' }, new Date(r.when).toLocaleString(), el('small', {}, r.pc)), open);
  });
  box(el('h2', {}, 'USB reports'), el('div', { className: 'rows' }, rows.length ? rows : el('div', { className: 'item' }, 'No stick with reports found')),
    el('div', { className: 'row' }, button('Close', closeModal), button('Choose file', () => act('usbOpenReport', null)), button('Refresh', usbReports, 'primary')));
}

// ---------- hands-on tests ----------
// Pass only unlocks once the test has actually seen the thing work.
const closeModal = () => { $('#modal').hidden = true; $('#modal').replaceChildren(); };
const kept = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const keep = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };

// A box with Pass and Fail; stop() tidies whatever the test started. Returns how to unlock Pass.
function judge(id, title, body, detail, stop = () => {}) {
  const done = async (status) => { const text = detail(status); stop(); closeModal(); if (status) await act('testRecord', id, status, text); };
  const pass = button('Pass', () => done('pass'), 'primary');
  pass.disabled = true;
  const note = el('b', { className: 'count' }, '');
  $('#modal').replaceChildren(el('div', { className: 'box wide' }, el('h2', {}, title), body, note,
    el('div', { className: 'row' }, button('Cancel', () => done(null)), button('Fail', () => done('fail'), 'danger'), pass)));
  $('#modal').hidden = false;
  return (ready, text = '') => { pass.disabled = !ready; note.textContent = text; };
}

// Which sound devices there are, so tests are only offered for things the PC has.
async function devices() {
  try { return await navigator.mediaDevices.enumerateDevices(); } catch { return []; }
}
async function tellDevices() {
  const found = await devices();
  await act('testDevices', { speakers: found.some((x) => x.kind === 'audiooutput'), microphone: found.some((x) => x.kind === 'audioinput'),
    webcam: found.some((x) => x.kind === 'videoinput'), touch: navigator.maxTouchPoints > 0 });
}
navigator.mediaDevices?.addEventListener('devicechange', tellDevices);
tellDevices();

function chooser(label, list, onchange) {
  const s = el('select', { onchange: () => onchange(s.value) }, list.map(([v, text]) => el('option', { value: v }, text)));
  s.setAttribute('aria-label', label);
  return el('label', { className: 'pick' }, label, s);
}
const soundChoice = (label, list, onchange) => chooser(label, list.map((x, i) => [x.deviceId, x.label || `${label} ${i + 1}`]), onchange);

const KEY_ROWS = {
  main: [['Escape', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
    ['Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal', 'Backspace'],
    ['Tab', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight', 'Backslash'],
    ['CapsLock', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote', 'Enter'],
    ['ShiftLeft', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash', 'ShiftRight'],
    ['ControlLeft', 'MetaLeft', 'AltLeft', 'Space', 'AltRight', 'ControlRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight']],
  nav: [['Insert', 'Home', 'PageUp', 'Delete', 'End', 'PageDown', 'PrintScreen', 'ScrollLock', 'Pause']],
  pad: [['NumLock', 'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract', 'Numpad7', 'Numpad8', 'Numpad9', 'NumpadAdd', 'Numpad4', 'Numpad5', 'Numpad6'],
    ['Numpad1', 'Numpad2', 'Numpad3', 'Numpad0', 'NumpadDecimal', 'NumpadEnter']],
};
const LAYOUTS = [['full', 'Full size', ['main', 'nav', 'pad']], ['tkl', 'No number pad', ['main', 'nav']], ['compact', 'Laptop or compact', ['main']]];
const SHORT = { Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  ArrowLeft: 'Left', ArrowUp: 'Up', ArrowDown: 'Down', ArrowRight: 'Right', Backspace: 'Bksp', CapsLock: 'Caps', MetaLeft: 'Win', PageUp: 'PgUp', PageDown: 'PgDn',
  PrintScreen: 'PrtSc', ScrollLock: 'ScrLk', NumLock: 'NumLk', Escape: 'Esc', NumpadDivide: 'Num /', NumpadMultiply: 'Num *', NumpadSubtract: 'Num -', NumpadAdd: 'Num +', NumpadDecimal: 'Num .', NumpadEnter: 'Num Ent' };
const keyName = (c) => SHORT[c] || c.replace(/^(Key|Digit)/, '').replace(/(Left|Right)$/, '').replace('Control', 'Ctrl').replace('Numpad', 'Num ');

const HANDS_ON = {
  async webcam() {
    const cameras = (await devices()).filter((x) => x.kind === 'videoinput');
    if (!cameras.length) return toast('No camera found');
    let stream = null, open = true;
    const video = el('video', { autoplay: true, muted: true, playsInline: true });
    const release = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; };
    let update = () => {};
    const show = async (deviceId) => {
      release();
      update(false, 'Waiting for a picture');
      try {
        const got = await navigator.mediaDevices.getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId } } : true });
        if (!open) return got.getTracks().forEach((t) => t.stop());
        stream = got;
        video.onplaying = () => update(true, 'Picture received');
        video.srcObject = got;
      } catch { update(false, 'This camera could not be opened'); }
    };
    update = judge('webcam', 'Webcam', el('div', {}, soundChoice('Camera', cameras, show), video),
      (s) => (s === 'pass' ? 'Picture seen' : 'No good picture'), () => { open = false; release(); });
    show();
  },
  touch() {
    // The whole screen in squares, each turning white as a finger reaches it.
    const across = 12, down = 8, hit = new Set();
    const cells = Array.from({ length: across * down }, () => el('i', {}));
    const grid = el('div', { className: 'screen touch', tabIndex: 0 }, cells);
    const done = () => {
      grid.remove();
      const update = judge('touch', 'Touchscreen', el('p', { className: 'detail' }, `${hit.size} of ${cells.length} squares`),
        () => `${hit.size} of ${cells.length} squares responded`);
      update(hit.size === cells.length);
    };
    const mark = (e) => {
      if (e.pointerType !== 'touch') return;
      const at = cells.indexOf(document.elementFromPoint(e.clientX, e.clientY));
      if (at < 0) return;
      hit.add(at);
      cells[at].classList.add('on');
      if (hit.size === cells.length) done();
    };
    grid.addEventListener('pointerdown', (e) => { grid.releasePointerCapture?.(e.pointerId); mark(e); });
    grid.addEventListener('pointermove', mark);
    // A mouse click or a key ends it, for a screen that will not respond in places.
    grid.addEventListener('click', (e) => { if (e.pointerType === 'mouse') done(); });
    grid.onkeydown = (e) => { e.preventDefault(); done(); };
    document.body.append(grid);
    grid.focus();
  },
  async speakers() {
    const outputs = (await devices()).filter((x) => x.kind === 'audiooutput');
    if (!outputs.length) return toast('No speakers found');
    const audio = new AudioContext();
    const heard = new Set();
    let update = () => {};
    const play = async (pan, name) => {
      await audio.resume();
      const tone = audio.createOscillator(), level = audio.createGain(), side = audio.createStereoPanner();
      tone.frequency.value = 440;
      level.gain.value = 0.2;
      side.pan.value = pan;
      tone.connect(level).connect(side).connect(audio.destination);
      tone.start();
      tone.stop(audio.currentTime + 1);
      heard.add(name);
      update(heard.has('Left') && heard.has('Right'), heard.has('Left') && heard.has('Right') ? '' : 'Play Left and Right');
    };
    const pick = soundChoice('Output', outputs, (id) => audio.setSinkId?.(id === 'default' ? '' : id).catch(() => toast('That output could not be used')));
    update = judge('speakers', 'Speakers', el('div', {}, pick, el('div', { className: 'row' }, button('Left', () => play(-1, 'Left')), button('Both', () => play(0, 'Both')), button('Right', () => play(1, 'Right')))),
      (s) => (s === 'pass' ? 'Heard on both sides' : 'Not heard properly'), () => audio.close());
    update(false, 'Play Left and Right');
  },
  async microphone() {
    const inputs = (await devices()).filter((x) => x.kind === 'audioinput');
    if (!inputs.length) return toast('No microphone found');
    let stream = null, audio = null, timer = null, loudest = 0, open = true;
    const fill = el('i', {});
    const release = () => { clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); audio?.close(); stream = audio = null; };
    let update = () => {};
    const listen = async (deviceId) => {
      release();
      loudest = 0;
      update(false, 'Speak');
      try {
        // Without these, Windows' own clean-up can hide a working microphone.
        const got = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, noiseSuppression: false } });
        if (!open) return got.getTracks().forEach((t) => t.stop());
        stream = got;
        audio = new AudioContext();
        await audio.resume();
        const meter = audio.createAnalyser(), samples = new Uint8Array(2048);
        meter.fftSize = 2048;
        audio.createMediaStreamSource(stream).connect(meter);
        timer = setInterval(() => {
          meter.getByteTimeDomainData(samples);
          const level = samples.reduce((n, v) => Math.max(n, Math.abs(v - 128)), 0) / 128;
          loudest = Math.max(loudest, level);
          fill.style.width = `${Math.min(100, level * 200)}%`;
          if (loudest > 0.08) update(true, 'Sound picked up');
        }, 60);
      } catch (e) {
        update(false, e.name === 'NotAllowedError' ? 'Microphone access is off in Windows privacy settings' : 'This microphone could not be opened');
      }
    };
    update = judge('microphone', 'Microphone', el('div', {}, soundChoice('Input', inputs, listen), el('div', { className: 'bar' }, fill)),
      (s) => `${s === 'pass' ? 'Picked up sound' : 'No usable sound'}, peak ${Math.round(loudest * 100)}%`, () => { open = false; release(); });
    listen();
  },
  display() {
    const colours = ['#ff0000', '#00ff00', '#0000ff', '#ffffff', '#000000', '#808080'];
    let at = 0;
    const screen = el('div', { className: 'screen', tabIndex: 0 });
    const verdict = () => {
      screen.remove();
      if (document.fullscreenElement) document.exitFullscreen();
      const all = at >= colours.length;
      const update = judge('display', 'Display', el('p', { className: 'detail' }, 'Dead pixels, lines, patches?'), (s) => (s === 'pass' ? 'No faults seen' : 'Faults seen'));
      update(all, all ? '' : `${at} of ${colours.length} colours shown`);
    };
    const next = () => {
      if (at >= colours.length) return verdict();
      screen.style.background = colours[at++];
    };
    screen.onclick = next;
    screen.onkeydown = (e) => { e.preventDefault(); if (e.key === 'Escape') verdict(); else next(); };
    document.body.append(screen);
    screen.requestFullscreen().catch(() => {});
    screen.focus();
    next();
  },
  keyboard() {
    let layout = kept('keyboardLayout', 'full');
    const absent = new Set(kept('keysAbsent', [])), hit = new Set(), keys = new Map();
    const board = el('div', { className: 'keys' });
    let update = () => {};
    const wanted = () => [...keys.keys()].filter((k) => !absent.has(k));
    const show = () => {
      for (const [code, k] of keys) k.className = hit.has(code) ? 'on' : absent.has(code) ? 'gone' : '';
      const want = wanted(), got = want.filter((k) => hit.has(k)).length;
      update(want.length > 0 && got === want.length, `${got} of ${want.length} keys`);
    };
    const build = () => {
      keys.clear();
      const rows = LAYOUTS.find(([id]) => id === layout)[2].flatMap((part) => KEY_ROWS[part]);
      board.replaceChildren(...rows.map((r) => el('div', {}, r.map((code) => {
        const k = el('span', { title: 'Not on this keyboard' }, keyName(code));
        k.onclick = () => { if (!absent.delete(code)) absent.add(code); keep('keysAbsent', [...absent]); show(); };
        keys.set(code, k);
        return k;
      }))));
    };
    const press = (e) => { e.preventDefault(); e.stopPropagation(); hit.add(e.code); absent.delete(e.code); show(); };
    const release = () => { document.removeEventListener('keydown', press, true); document.removeEventListener('keyup', press, true); };
    document.addEventListener('keydown', press, true);
    document.addEventListener('keyup', press, true);
    build();
    const pick = chooser('Keyboard', LAYOUTS.map(([id, name]) => [id, name]), (v) => { layout = v; keep('keyboardLayout', v); build(); show(); document.activeElement?.blur(); });
    pick.querySelector('select').value = layout;
    update = judge('keyboard', 'Keyboard', el('div', {}, pick, el('p', { className: 'detail' }, 'Click any key you do not have'), board),
      () => { const want = wanted(), missed = want.filter((k) => !hit.has(k)); return missed.length ? `${want.length - missed.length} of ${want.length} keys. Not registered: ${missed.slice(0, 8).map(keyName).join(', ')}` : `All ${want.length} keys registered`; },
      release);
    show();
  },
  mouse() {
    // Buttons beyond left and right are not on every mouse, so they are not required.
    const need = ['Left click', 'Right click', 'Move up', 'Move down', 'Move left', 'Move right', 'Scroll up', 'Scroll down'];
    const extra = ['Middle click', 'Back button', 'Forward button'];
    const hit = new Set();
    const marks = Object.fromEntries([...need, ...extra].map((n) => [n, el('span', { className: extra.includes(n) ? 'extra' : '' }, n)]));
    const trail = el('canvas', { width: 640, height: 220 });
    const paintOn = trail.getContext('2d');
    let update = () => {}, last = null;
    const travel = { 'Move up': 0, 'Move down': 0, 'Move left': 0, 'Move right': 0 };
    const mark = (name) => {
      hit.add(name);
      marks[name].classList.add('on');
      const got = need.filter((n) => hit.has(n)).length;
      update(got === need.length, `${got} of ${need.length}`);
    };
    const moved = (name, far) => { travel[name] += far; if (travel[name] > 40 && !hit.has(name)) mark(name); };
    const at = (e) => { const r = trail.getBoundingClientRect(); return { x: ((e.clientX - r.left) * trail.width) / r.width, y: ((e.clientY - r.top) * trail.height) / r.height }; };
    trail.onmousemove = (e) => {
      const here = at(e);
      if (last) {
        const x = here.x - last.x, y = here.y - last.y;
        if (y < 0) moved('Move up', -y); else moved('Move down', y);
        if (x < 0) moved('Move left', -x); else moved('Move right', x);
        paintOn.strokeStyle = '#fff';
        paintOn.lineWidth = 2;
        paintOn.beginPath(); paintOn.moveTo(last.x, last.y); paintOn.lineTo(here.x, here.y); paintOn.stroke();
      }
      last = here;
    };
    trail.onmouseleave = () => { last = null; };
    const pad = el('div', { className: 'pad' }, trail, el('div', {}, Object.values(marks)));
    pad.onmousedown = (e) => { e.preventDefault(); const n = ['Left click', 'Middle click', 'Right click', 'Back button', 'Forward button'][e.button]; if (n) mark(n); };
    pad.onmouseup = (e) => e.preventDefault();
    pad.oncontextmenu = (e) => e.preventDefault();
    pad.onwheel = (e) => { e.preventDefault(); if (e.deltaY) mark(e.deltaY < 0 ? 'Scroll up' : 'Scroll down'); };
    update = judge('mouse', 'Mouse', pad, () => { const missed = need.filter((n) => !hit.has(n)); return missed.length ? `Not registered: ${missed.join(', ')}` : 'Movement, clicks and scrolling registered'; });
    update(false, `0 of ${need.length}`);
  },
  async usb() {
    let open = true, before = null;
    const plugged = new Map();   // port -> device name
    const lines = el('div', { className: 'plugged' }, el('div', { className: 'item' }, 'Reading'));
    const update = judge('usb', 'USB ports: plug a device into each, one at a time', lines,
      (s) => `${plugged.size} ${plugged.size === 1 ? 'port' : 'ports'} detected a device being plugged in${s === 'fail' ? ', another did not' : ''}`, () => { open = false; });
    update(false, 'Plug something in');
    while (open) {
      const list = await act('testUsb');
      if (!open) break;
      if (list) {
        // New since the last look, including the same thing moved or plugged back.
        const now = new Set(list.map((x) => `${x.id}|${x.port}`));
        if (before) for (const x of list) if (!before.has(`${x.id}|${x.port}`)) plugged.set(x.port || x.id, x.name);
        before = now;
        lines.replaceChildren(...list.map((x) => {
          const fresh = plugged.has(x.port || x.id);
          return el('div', { className: `item${fresh ? ' fresh' : ''}` }, el('span', { className: 'grow' }, x.name, el('small', {}, x.port || '')), el('b', {}, fresh ? 'Plugged in' : 'Already connected'));
        }));
        if (plugged.size) update(true, `${plugged.size} ${plugged.size === 1 ? 'port' : 'ports'} checked`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  },
};
