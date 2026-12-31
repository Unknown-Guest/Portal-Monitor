// The overnight check: every test here, then a restart into the memory test, which saves to the stick.
const fs = require('fs');
const path = require('path');

// GRUB reads this once to choose what to start, then empties it. It must be exactly 1024 bytes.
const grubenv = (entry) => {
  const text = `# GRUB Environment Block\nnext_entry=${entry}\n`;
  return text + '#'.repeat(1024 - text.length);
};

function overnight({ engine, stick, run, saved, files = fs }) {
  let cancelled = false;
  const note = (why) => { engine.note('memtest', 'none', why); saved(); };
  return {
    cancel: () => { cancelled = true; },
    start: async () => {
      cancelled = false;
      await engine.start(null, 'full', false);
      saved();
      if (cancelled) return 'stopped';
      // The memory test is not signed for Secure Boot, and Secure Boot is left as it is.
      if (engine.data().parts?.bios?.secureBoot !== false) { note('Overnight memory test not run: Secure Boot is on'); return 'secure'; }
      // Start from this stick once more, this time only. No boot order or BIOS setting is changed.
      const boot = (await run('efibootmgr', [])).out.match(/^BootCurrent:\s*([0-9A-Fa-f]{4})/m)?.[1];
      if (!boot || !(await run('efibootmgr', ['-n', boot])).ok) { note('Could not restart into the memory test: choose it in the stick\u2019s start menu'); return 'manual'; }
      files.writeFileSync(path.join(stick, 'boot', 'grub', 'grubenv'), grubenv('memtest-night'));
      await run('sync', []);
      await run('systemctl', ['reboot']);
      return 'restarting';
    },
  };
}
module.exports = overnight;
module.exports.grubenv = grubenv;
