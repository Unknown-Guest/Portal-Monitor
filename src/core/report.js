// One page to hand to a repair shop or a warranty team. No PC name or user name goes in it.
const d = require('./diagnose');
const { explain } = require('./explain');

const escape = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const WORD = { pass: 'PASS', fail: 'FAIL', suspect: 'SUSPECTED', none: 'NOT TESTED' };
// "Highest: CPU 78°C · CPU Fan 1400 RPM"
const highest = (p) => [...Object.entries(p?.temps || {}).map(([k, v]) => `${k.toUpperCase()} ${v}\u00b0C`), ...Object.entries(p?.fans || {}).map(([k, v]) => `${k} ${v} RPM`)].join(' \u00b7 ');
const when = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

function report(data, components, { hideSerials, now = Date.now() } = {}) {
  const parts = data.parts || {};
  const serial = (s) => (hideSerials ? (s ? 'hidden' : '') : s);
  const table = (head, rows) => (rows.length ? `<table><tr>${head.map((h) => `<th>${escape(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${escape(c)}</td>`).join('')}</tr>`).join('')}</table>` : '<p>None</p>');
  const results = components.map((c) => {
    const r = data.results[c.id];
    const found = [r?.detail, highest(r?.peaks) && `Highest: ${highest(r.peaks)}`, r?.was && `Was: ${WORD[r.was]}`].filter(Boolean).join(' \u00b7 ');
    return [c.title, WORD[r?.status || 'none'], found, r?.next || '', r ? when(r.at) : ''];
  });
  const crashes = d.crashList(data.history, data.dumps).map((c) => [when(c.time), c.code, c.name, c.part]);
  const points = (tag, list) => `<${tag}>${list.map((x) => `<li>${escape(x)}</li>`).join('')}</${tag}>`;
  const wrong = components.map((c) => explain(c.id, data, c.title)).filter(Boolean).map((x) => `<h3>${escape(x.title)}</h3><p>${escape(x.what)}</p><b>Found</b>${points('ul', x.found)}<b>Possible causes</b>${points('ul', x.causes)}<b>What to do</b>${points('ol', x.steps)}`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Portal Monitor report</title>
<style>body{font:13px/1.5 Arial,sans-serif;color:#000;background:#fff;max-width:900px;margin:24px auto;padding:0 16px}h1,h2{text-transform:uppercase;letter-spacing:3px}h3{margin:18px 0 4px}h2{font-size:13px;margin-top:28px;border-bottom:2px solid #000}table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:5px 8px;text-align:left;vertical-align:top}</style></head><body>
<h1>Portal Monitor report</h1><p>${when(now)} UTC</p>
<h2>Parts</h2>${table(['Part', 'Model', 'Serial', 'Details'], [
    ['CPU', parts.cpu, '', ''], ['Motherboard', parts.board, '', `BIOS ${parts.bios?.version || ''} ${parts.bios?.date || ''}`],
    ...d.list(parts.sticks).map((s) => [`RAM ${s.slot}`, `${s.maker} ${s.part}`, serial(s.serial), `${d.gb(s.size)} at ${s.speed} MT/s`]),
    ...d.list(parts.gpus).map((g) => ['GPU', g.name, '', `${g.memory ? d.gb(g.memory) : ''} driver ${g.driver || ''}`]),
    ...d.list(parts.drives).map((x) => [`Drive ${x.id}`, x.model, serial(x.serial), `${d.gb(x.size)} ${x.type} ${x.bus} ${x.health}`]),
  ])}
${wrong ? `<h2>What is wrong</h2>${wrong}` : ''}
<h2>Results</h2>${table(['Test', 'Result', 'Found', 'Next step', 'When (UTC)'], results)}
<h2>RAM sticks tested alone</h2>${table(['Serial', 'Slot', 'Result', 'Found', 'When (UTC)'], Object.entries(data.sticks).map(([s, x]) => [serial(s), x.slot, WORD[x.status], x.detail, when(x.at)]))}
<h2>Blue screens, 30 days</h2>${table(['When (UTC)', 'Code', 'Name', 'Usual cause'], crashes)}
</body></html>`;
}
module.exports = { report };
