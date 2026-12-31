// Reads the reports the overnight memory test (built on Memtest86+) saves to the stick (PMMEM_NN.TXT)
// and finds this PC's latest one.
const fs = require('fs');
const path = require('path');

function parse(text) {
  if (!/^Portal Memory Test \S+ Report/.test(text)) return null;
  const field = (name) => text.match(new RegExp(`^${name}: (.*?)\\r?$`, 'm'))?.[1].trim() || '';
  const errors = Number(field('Errors')), passes = Number(field('Passes completed'));
  if (field('Errors') === '' || !Number.isFinite(errors) || !Number.isFinite(passes)) return null;
  const failing = [...text.matchAll(/^\s+Test \d+: \[(.*?)\]\s+Errors: (\d+)/gm)].filter((m) => Number(m[2]) > 0).map((m) => m[1].trim());
  return { date: field('Date'), cpu: field('CPU'), board: field('Motherboard'), serial: field('Baseboard Serial'), errors, passes, failing };
}

const same = (a, b) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

// The stick goes from PC to PC, so only a report naming this board (and its serial, if it has one) counts.
function reports(folder, pc) {
  let names = [];
  try { names = fs.readdirSync(folder).filter((n) => /^pmmem_\d\d\.txt$/i.test(n)); } catch { return []; }
  return names.map((file) => {
    try { const r = parse(fs.readFileSync(path.join(folder, file), 'latin1')); return r && { ...r, file }; } catch { return null; }
  }).filter((r) => r && same(r.board, pc.board || '') && same(r.serial, pc.serial || ''))
    .sort((a, b) => a.date.localeCompare(b.date) || a.file.localeCompare(b.file));
}

function judge(r) {
  const passes = `${r.passes} ${r.passes === 1 ? 'pass' : 'passes'}`;
  if (r.errors) {
    return { status: 'fail', detail: `${r.errors} ${r.errors === 1 ? 'error' : 'errors'} in the overnight memory test`, next: 'Back up. Test the RAM, one stick at a time',
      facts: r.failing.map((name) => `Failed: ${name}`) };
  }
  if (!r.passes) return { status: 'none', detail: 'The overnight memory test did not finish a pass', next: '' };
  return { status: 'pass', detail: `Overnight memory test: ${passes}, no errors`, next: '' };
}
module.exports = { parse, reports, judge };
