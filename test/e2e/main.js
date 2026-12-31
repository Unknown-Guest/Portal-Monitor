// Drives the real app over a made-up PC and saves a picture of each screen.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');

// Presses Ctrl+Shift+O as a keyboard would. Held, it repeats the way Windows does.
function keys(held) {
  if (process.platform !== 'win32') return execFileSync('xdotool', ['key', 'ctrl+shift+o']);
  const script = `Add-Type -Name K -Namespace T -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);'
foreach ($k in 0x11,0x10,0x4F) { [T.K]::keybd_event($k, 0, 0, [UIntPtr]::Zero) }
${held ? 'Start-Sleep -Milliseconds 500\nforeach ($i in 1..9) { [T.K]::keybd_event(0x4F, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40 }' : ''}
foreach ($k in 0x4F,0x10,0x11) { [T.K]::keybd_event($k, 0, 2, [UIntPtr]::Zero) }`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], { input: script.replace(/\n/g, '\r\n') + '\r\n' });
}

const out = path.resolve(process.env.SHOTS || 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await fn()) return;
  throw new Error(`Timed out waiting for ${what}`);
};

module.exports = async ({ app, win, api, history, test, overlay, alert }) => {
  const run = (js) => win.webContents.executeJavaScript(js);
  win.webContents.backgroundThrottling = false;
  const shot = async (name, w = win) => { await sleep(900); fs.writeFileSync(path.join(out, `${name}.png`), (await w.webContents.capturePage()).toPNG()); };
  const press = (text) => run(`[...document.querySelectorAll('button')].find((b) => (b.querySelector('small') ? b.firstChild.textContent : b.textContent) === ${JSON.stringify(text)}).click()`);
  const rowButton = (name) => `[...document.querySelectorAll('#live .proc')].find((r) => r.querySelector('.name').textContent === ${JSON.stringify(name)}).querySelector('button.danger')`;
  const errors = [];
  win.webContents.on('console-message', (e) => { if (e.level === 'error' && !/Failed to load resource/.test(e.message)) errors.push(e.message); });
  try {
    fs.mkdirSync(out, { recursive: true });
    win.show();
    await until('processes', () => run('document.querySelectorAll("#live .proc").length > 5'));
    assert.ok(await run(`${rowButton('csrss.exe')}.disabled`), 'a critical process can be ended');
    await run(`${rowButton('chrome.exe')}.parentElement.parentElement.querySelector("button.bare").click()`);
    await shot('01-processes');
    await run(`${rowButton('chrome.exe')}.click()`);
    assert.ok(await run('!document.querySelector("#modal").hidden'), 'several processes end without asking');
    await shot('02-ask');
    await press('Cancel');
    await run(`${rowButton('Stuck App.exe')}.click()`);
    await until('ended', () => run(`![...document.querySelectorAll('#live .name')].some((n) => n.textContent === 'Stuck App.exe')`));
    await press('Startup');
    await until('startup', () => run('document.querySelectorAll(".item").length === 4'));
    await run('document.querySelector(".item input").click()');
    await until('switched', () => test.startup.some((s) => !s.on && s.name === 'Audio Service'));
    await shot('03-startup');
    await press('Monitor');
    await sleep(15000);
    await shot('04-monitor');
    await press('History');
    await press('5 min');
    await until('graphs', () => run('document.querySelectorAll(".track polyline").length > 5'));
    await press('That lagged');
    await until('mark', () => run('!!document.querySelector(".plot i.mark")'));
    await run('(() => { const p = document.querySelector(".plot"); const r = p.getBoundingClientRect(); p.dispatchEvent(new MouseEvent("click", { clientX: r.right - 8, clientY: r.top + 4 })); })()');
    await until('apps then', () => run('document.querySelectorAll(".proc.then").length > 3'));
    await press('Pause');
    await until('paused', () => history.paused);
    const size = history.size();
    await sleep(2500);
    assert.equal(history.size(), size, 'recording carried on while paused');
    await shot('05-history');
    await run('document.querySelector("#main").scrollTop = 99999');
    await shot('06-history-apps');
    await press('Carry on');
    await until('carried on', () => !history.paused);

    // The tests, over the same made-up PC.
    const row = (name) => `[...document.querySelectorAll('.test')].find((r) => r.querySelector('.grow').firstChild.textContent === ${JSON.stringify(name)})`;
    const verdict = (name) => run(`${row(name)}.querySelector('.verdict').textContent`);
    const idle = () => run('!document.querySelector(".card.running") && ![...document.querySelectorAll(".test button")].some((b) => b.disabled)');
    const only = (kind, name) => run(`document.querySelector('[aria-label="${kind} ${name}"]').click()`);
    await press('PC health');
    await until('the parts', () => run(`!!${row('Drive 0')}`));
    await shot('12-test');
    test.slow = 'ram';
    await press('Quick check');
    await until('the RAM test', () => run('document.querySelector(".card.running")?.textContent.startsWith("RAM")'), 40000);
    await shot('13-testing');
    test.slow = null;
    await until('the quick check to end', idle, 40000);
    assert.equal(await verdict('RAM'), 'Fail');
    assert.equal(await verdict('CPU'), 'Not tested', 'a short run passed the processor');
    assert.equal(await verdict('Crash history'), 'Fail');
    await shot('14-results');
    assert.ok(await run('document.querySelector(".verdicts strong").textContent === "RAM"'), 'the verdict does not name the RAM');
    assert.ok(await run('document.body.textContent.includes("Shut down, fit only AB12CD34")'), 'no stick guide');
    await only('Details', 'RAM');
    assert.ok(await run('document.querySelector("#modal .why").textContent.includes("bit position")'), 'the fault is not explained');
    await shot('16-details');
    await press('Close');
    await only('Full', 'CPU');
    await until('the processor test to pass', async () => (await idle()) && (await verdict('CPU')) === 'Pass');
    await only('Full', 'Drive 0');
    await until('the drive to pass', async () => (await idle()) && (await verdict('Drive 0')) === 'Pass');
    test.slow = 'cpu';
    await only('Full', 'CPU');
    await until('running', () => run('!!document.querySelector(".card.running")'));
    await press('Stop');
    await until('stopped', idle);
    test.slow = null;
    assert.equal(await verdict('CPU'), 'Not tested');
    const locked = () => run('[...document.querySelectorAll("#modal button")].find((b) => b.textContent === "Pass").disabled');
    const centre = (selector) => run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);

    // Mouse: movement each way, both clicks and both ways of scrolling unlock Pass.
    await only('Test', 'Mouse');
    assert.ok(await locked(), 'a mouse that has not been used can be passed');
    const c = await centre('.pad canvas');
    const input = (e) => win.webContents.sendInputEvent(e);
    for (const [dx, dy] of [[0, 0], [60, 0], [-60, 0], [0, 60], [0, -60]]) { input({ type: 'mouseMove', x: c.x + dx, y: c.y + dy }); await sleep(80); }
    for (const b of ['left', 'right']) for (const type of ['mouseDown', 'mouseUp']) input({ type, x: c.x, y: c.y, button: b, clickCount: 1 });
    for (const deltaY of [120, -120]) { input({ type: 'mouseWheel', x: c.x, y: c.y, deltaX: 0, deltaY }); await sleep(120); }
    await until('the mouse test to be complete', async () => !(await locked()));
    await shot('15-mouse');
    await press('Pass');
    await until('mouse to be recorded', async () => (await verdict('Mouse')) === 'Pass');

    // Keyboard: keys light up, keys that are not there can be left out, and only then can it pass.
    // Keys marked as missing are remembered, so start this from nothing.
    await run('localStorage.clear()');
    await only('Test', 'Keyboard');
    for (const keyCode of ['A', 'S', 'D']) for (const type of ['keyDown', 'keyUp']) input({ type, keyCode });
    await until('keys to light', () => run('document.querySelectorAll(".keys span.on").length === 3'));
    assert.ok(await locked(), 'three keys passed a keyboard');
    await shot('17-keyboard');
    await run('[...document.querySelectorAll(".keys span:not(.on)")].forEach((k) => k.click())');
    await until('pass to unlock', async () => !(await locked()));
    await press('Pass');
    await until('keyboard to be recorded', async () => (await verdict('Keyboard')) === 'Pass');

    // USB: something newly plugged in is seen.
    await only('Test', 'USB ports');
    await until('a port', async () => !(await locked()), 30000);
    await shot('18-usb');
    await press('Pass');
    await until('usb to be recorded', async () => (await verdict('USB ports')) === 'Pass');
    // Screen colours: every one has to be shown before it can pass.
    await only('Test', 'Display');
    for (let i = 0; i < 6; i++) await run('document.querySelector(".screen").click()');
    await until('the display question', async () => !(await locked()));
    await press('Cancel');
    // Sound, where the machine running this has any.
    for (const name of ['Speakers', 'Microphone']) {
      if (!await run(`!!${row(name)}`)) { console.log(`no ${name.toLowerCase()} on this machine`); continue; }
      await only('Test', name);
      await sleep(800);
      if (await run('!document.querySelector("#modal").hidden')) {
        // A microphone can unlock at once if it is already hearing something.
        if (name === 'Speakers') assert.ok(await locked(), 'speakers can be passed untried');
        if (name === 'Speakers') { await press('Left'); await press('Right'); await until('pass to unlock', async () => !(await locked())); }
        console.log(`${name}: ${await run('document.querySelector("#modal .count").textContent || "ready"')}`);
        await shot(`19-${name.toLowerCase()}`);
        await press('Cancel');
      }
    }
    await run(`document.querySelector('[aria-label="Hide serials"]').click()`);
    await press('Save report');
    const saved = path.join(process.env.PORTAL_MONITOR_DATA, 'report.html');
    await until('the report', () => fs.existsSync(saved));
    const html = fs.readFileSync(saved, 'utf8');
    assert.ok(html.includes('MEMORY_MANAGEMENT') && !html.includes('AB12CD34') && !html.includes('E1000123'), 'the report is wrong');
    // Making a USB stick, against a made-up drive, then opening a report a stick saved.
    fs.mkdirSync(path.join(test.stick, 'reports', 'pc-1a2b3c4d'), { recursive: true });
    fs.copyFileSync(saved, path.join(test.stick, 'reports', 'pc-1a2b3c4d', 'report.html'));
    await press('USB stick');
    await until('the drives', () => run(`!!document.querySelector('[aria-label="Use Example Stick 16GB"]')`));
    assert.ok(await run(`document.querySelector('[aria-label="Use Old Stick"]').disabled`), 'a drive that is too small can be used');
    await shot('20-usb-drives');
    await only('Use', 'Example Stick 16GB');
    const erase = () => run(`[...document.querySelectorAll('#modal button')].find((b) => b.textContent === 'Erase').disabled`);
    const type = (text) => run(`(() => { const i = document.querySelector('#modal input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); })()`);
    await type('Example');
    assert.ok(await erase(), 'erase unlocks without the drive name');
    assert.equal(test.erased, null);
    await type('example stick 16gb');
    assert.ok(!await erase());
    await shot('21-usb-erase');
    await press('Erase');
    await until('the stick to be written', () => run(`document.querySelector('#modal h2').textContent === 'USB stick ready'`));
    assert.ok(test.erased.includes("'USBSTOR-1'") && test.erased.includes('-Number 2'), 'the wrong drive was written');
    await shot('22-usb-ready');
    await press('Close');
    await press('USB reports');
    await until('the saved report', () => run(`document.querySelector('#modal').textContent.includes('pc-1a2b3c4d')`));
    await shot('23-usb-reports');
    await press('Close');
    fs.rmSync(test.stick, { recursive: true, force: true });

    await press('Settings');
    await until('settings', () => run('document.querySelectorAll(".columns .card").length === 6'));
    await shot('07-settings');
    await press('Install');
    await until('driver', () => run(`document.querySelector('#main').textContent.includes('Installed')`));
    await api.settings({ overlay: { on: true, low: true, clocks: true, power: true, vram: true }, warnUsage: 50, warnSeconds: 5, warnCpuTemp: 60 });
    await until('overlay', () => overlay()?.isVisible());
    await shot('08-overlay', overlay());
    await press('Settings');
    const gone = () => !overlay() || overlay().isDestroyed();
    const switched = (on) => run(`document.querySelector('[aria-label="Overlay"]').checked === ${on}`);
    for (const held of [false, true]) {
      await sleep(1000);
      keys(held);
      await until('the shortcut to hide the overlay', gone);
      await until('the switch to follow', () => switched(false));
      await sleep(1000);
      assert.ok(gone(), 'the overlay came straight back');
      keys(false);
      await until('the shortcut to show the overlay', () => !gone() && overlay().isVisible());
      await until('the switch to follow back', () => switched(true));
    }
    console.log('shortcut hid and showed the overlay');
    await until('warning', () => alert()?.isVisible(), 40000);
    await shot('09-warning', alert());
    await press('Processes');
    await shot('10-warnings-in-app');
    win.setSize(720, 560);
    await shot('11-small');
    assert.deepEqual(errors, []);
    console.log('e2e passed');
    app.exit(0);
  } catch (e) {
    console.error(e, errors);
    try { await shot('failed'); } catch {}
    app.exit(1);
  }
};
