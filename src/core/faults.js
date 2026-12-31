// Hardware errors the Linux kernel logged while a test ran. Each names the part that reported it.
const KINDS = [
  [/mce: .*hardware error|machine check events logged|\[Hardware Error\]/i, 'Processor or memory error', 'cpu'],
  [/EDAC .*\b(CE|UE)\b/, 'Memory controller error', 'ram'],
  [/AER: .*(error|Uncorrected)|PCIe Bus Error/i, 'PCIe error', 'board'],
  [/(I\/O error|Medium Error|critical medium error).*(dev|sector)|nvme\S*: .*(timeout|reset|abort)/i, 'Drive error', 'drive'],
  [/NVRM: Xid|amdgpu.*(ring \S+ timeout|GPU reset)|i915.*GPU HANG|nouveau.*(fifo|gr): .*(error|fault)|xe .*GT\d: .*reset/i, 'Graphics error', 'gpu'],
  [/(temperature above threshold|clock throttled)/i, 'Processor slowed by heat', 'cooling'],
];

// lines from dmesg ("[  12.345678] text"), keeping those at or after `since` seconds of uptime.
function faults(text, since = 0) {
  const found = new Map();
  for (const line of String(text).split('\n')) {
    const m = line.match(/^\[\s*(\d+\.\d+)\]\s*(.*)$/);
    if (!m || Number(m[1]) < since) continue;
    const kind = KINDS.find(([pattern]) => pattern.test(m[2]));
    if (!kind) continue;
    const seen = found.get(kind[1]) || { what: kind[1], part: kind[2], count: 0, line: m[2].slice(0, 160) };
    seen.count++;
    found.set(kind[1], seen);
  }
  return [...found.values()];
}
module.exports = { faults };
