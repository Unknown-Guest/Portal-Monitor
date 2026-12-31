const path = require('path');
const { execFile } = require('child_process');

const exe = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const encode = (script) => Buffer.from(script, 'utf16le').toString('base64');
// Text going into a script is always a single-quoted string, where only the quote needs doubling.
const quote = (s) => `'${String(s).replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;

const run = (script, timeout = 120000) => new Promise((resolve, reject) => {
  execFile(exe(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(script)], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout },
    (err, out, errors) => (err ? reject(new Error('Windows did not allow it', { cause: `exit ${err.code}: ${String(errors).slice(-1500)}` })) : resolve(out)));
});

// Asks Windows for an admin prompt, then runs the script. Saying no is an error like any other.
const elevated = (script, timeout) => run(`
$ErrorActionPreference='Stop'
$p = Start-Process -FilePath ${quote(exe())} -ArgumentList '-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand','${encode(`$ErrorActionPreference='Stop'\ntry {\n${script}\n} catch { exit 1 }`)}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru
exit $p.ExitCode`, timeout);
module.exports = { run, elevated, quote };
