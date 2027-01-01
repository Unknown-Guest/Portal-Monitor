// Run by the build in a virtual machine, when the stick carries a file named pm-selftest: short tests
// of everything the machine has, told over the serial port, with a picture of the screen.
const fs = require('fs');
const path = require('path');

module.exports = async ({ app, win, engine, linux, dir, saveReport, sh }) => {
  const say = (line) => { try { fs.appendFileSync('/dev/ttyS0', `PMTEST ${line}\n`); } catch { console.log(line); } };
  try {
    say('started');
    // What a failed check most often turns out to hinge on.
    say(`kernel ${require('os').release()}`);
    say(`volumes ${require('child_process').execFileSync('lsblk', ['-n', '-o', 'NAME,TYPE,FSTYPE,TRAN']).toString().replace(/\s*\n\s*/g, ' | ')}`);
    await engine.loadParts();
    say(`parts ${JSON.stringify(engine.data().parts)}`);
    const drive = engine.view().components.find((c) => c.id.startsWith('drive:'));
    await engine.start(['crashes', 'bios', 'network', 'cpu', 'ram', ...(drive ? [drive.id] : [])], 'quick', true);
    say(`results ${JSON.stringify(engine.data().results)}`);
    say(`dumps ${JSON.stringify(engine.data().dumps)}`);
    if (drive) {
      // The full drive test reads every block.
      await engine.start([drive.id], 'full', true);
      say(`full ${JSON.stringify(engine.data().results[drive.id])}`);
    }
    win.webContents.send('frame', { usb: true, apps: [], warnings: [], settings: { fahrenheit: false }, driver: true, admin: true, sensors: [], values: null, test: engine.view() });
    await new Promise((r) => setTimeout(r, 3000));
    fs.writeFileSync(path.join(dir, 'screen.png'), (await win.webContents.capturePage()).toPNG());
    saveReport(false);
    say('finished');
  } catch (e) { say(`failed ${e.stack}`); }
  await sh('sync', []);
  await sh('systemctl', ['poweroff']);
};
