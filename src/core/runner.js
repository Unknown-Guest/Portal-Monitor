// Starts the second copy of the helper that runs the tests, and talks to it over a private pipe.
// Closing the pipe ends it, so nothing carries on if the app stops.
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const ps = require('./powershell');

function open({ helper, admin }) {
  const name = `PortalMonitorTest-${crypto.randomBytes(16).toString('hex')}`;
  return new Promise((resolve, reject) => {
    let socket = null, waiting = null, text = '', timer = null;
    const server = net.createServer((s) => {
      if (socket) return s.destroy();
      socket = s;
      clearTimeout(timer);
      server.close();
      s.setEncoding('utf8');
      s.on('error', () => {});
      s.on('data', (chunk) => {
        const lines = (text + chunk).split('\n');
        text = lines.pop();
        for (const line of lines) {
          let m;
          try { m = JSON.parse(line); } catch { continue; }
          if (!waiting) continue;
          const w = waiting;
          if (m.done || m.error) { waiting = null; if (m.error) w.reject(new Error(m.error)); else w.resolve(m); } else w.progress(m);
        }
      });
      s.on('close', () => { const w = waiting; waiting = null; w?.reject(new Error('The test stopped')); });
      resolve({
        send: (command, progress = () => {}) => new Promise((ok, fail) => {
          if (s.destroyed) return fail(new Error('The test stopped'));
          waiting = { resolve: ok, reject: fail, progress };
          s.write(`${command}\n`);
        }),
        close: () => s.destroy(),
      });
    });
    const fail = (e) => { clearTimeout(timer); server.close(); reject(e); };
    server.on('error', fail);
    server.listen(`\\\\.\\pipe\\${name}`, () => {
      timer = setTimeout(() => fail(new Error('The test did not start')), admin ? 130000 : 30000);
      if (admin) ps.run(`$ErrorActionPreference='Stop'\nStart-Process -FilePath ${ps.quote(helper)} -ArgumentList '--test','${name}' -Verb RunAs -WindowStyle Hidden`).catch(() => fail(new Error('Admin was refused')));
      else spawn(helper, ['--test', name], { windowsHide: true, stdio: 'ignore' }).on('error', fail);
    });
  });
}
module.exports = { open };
