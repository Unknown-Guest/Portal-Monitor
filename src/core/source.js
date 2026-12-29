// Where readings come from: the installed service, or failing that a copy of the helper run by the app
// itself, which works without admin and so cannot see temperatures, per-app disk and network, or frames.
const net = require('net');
const fs = require('fs');
const { spawn } = require('child_process');

const PIPE = '\\\\.\\pipe\\PortalMonitorSensors';

function lines(stream, onFrame) {
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    const parts = (rest + chunk).split('\n');
    rest = parts.pop();
    if (rest.length > 8e6) rest = '';
    for (const line of parts) {
      let frame;
      try { frame = JSON.parse(line); } catch { continue; }
      if (frame?.sys && Array.isArray(frame.procs)) onFrame(frame);
    }
  });
}

function source({ helper, onFrame, pipe = PIPE, wait = 3000 }) {
  let socket, child, timer, stopped = false, heard = 0;
  const receive = (frame) => { heard = Date.now(); onFrame(frame); };
  const later = () => { if (!stopped && !timer) timer = setTimeout(() => { timer = null; connect(); }, wait); };
  function own() {
    if (stopped || child || !fs.existsSync(helper)) return later();
    child = spawn(helper, ['--stdio'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    lines(child.stdout, receive);
    const gone = () => { child = null; later(); };
    child.once('error', gone);
    child.once('exit', gone);
  }
  function connect() {
    if (stopped || child) return;
    socket = net.connect(pipe);
    let connected = false;
    socket.once('connect', () => { connected = true; });
    socket.on('error', () => {});
    socket.once('close', () => { socket = null; if (connected) later(); else own(); });
    lines(socket, receive);
  }
  connect();
  return {
    stale: () => Date.now() - heard > 10000,
    stop() { stopped = true; clearTimeout(timer); socket?.destroy(); child?.stdin.end(); child?.kill(); },
  };
}
module.exports = { source };
