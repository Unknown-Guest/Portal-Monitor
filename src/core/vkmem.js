// The video memory test on the USB system: memtest_vulkan, run for a set time. It prints a line
// when it finds an error and says how much it has checked as it goes.
const { spawn } = require('child_process');

function judge(out) {
  if (/llvmpipe|SwiftShader/i.test(out)) return { none: 'No graphics card could be tested' };
  const errors = [...out.matchAll(/total errors 0x([0-9A-F]+)/g)].reduce((n, m) => n + parseInt(m[1], 16), 0);
  if (errors) return { errors, bytes: 0 };
  if (/Runtime error/.test(out)) return { lost: true };
  const checked = [...out.matchAll(/checked:\s*([\d.]+)GB/g)].reduce((n, m) => n + Number(m[1]), 0);
  return checked ? { errors: 0, bytes: checked * 1e9 } : null;
}

function vkMemory({ program, cwd, fallback, launch = spawn }) {
  let child = null, halt = null;
  return {
    run: (job, progress) => {
      if (job.kind !== 'memory') return fallback.run(job, progress);
      return new Promise((resolve) => {
        let out = '', over = false, timer = null, limit = null;
        const done = (answer) => {
          if (over) return;
          over = true;
          clearInterval(timer);
          clearTimeout(limit);
          halt = null;
          child?.kill('SIGKILL');
          child = null;
          if (answer) resolve(answer); else fallback.run(job, progress).then(resolve);
        };
        halt = () => done({ none: 'Stopped' });
        const started = Date.now();
        // A card number on the command line keeps it from waiting for someone to answer.
        child = launch(program, ['1'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        const keep = (c) => { out = (out + c).slice(-200000); };
        child.stdout.on('data', keep);
        child.stderr.on('data', keep);
        child.on('error', () => done(null));
        child.on('close', () => done(judge(out)));
        timer = setInterval(() => { const gone = (Date.now() - started) / 1000; progress({ progress: Math.min(100, (gone / job.seconds) * 100), left: Math.max(0, job.seconds - gone) }); }, 1000);
        limit = setTimeout(() => done(judge(out)), job.seconds * 1000);
      });
    },
    stop: () => { halt?.(); fallback.stop(); },
  };
}
module.exports = { vkMemory, judge };
