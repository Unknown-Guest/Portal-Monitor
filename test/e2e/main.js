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
  const press = (text) => run(`[...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(text)}).click()`);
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
    await press('Settings');
    await until('settings', () => run('document.querySelectorAll(".columns .card").length === 5'));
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
