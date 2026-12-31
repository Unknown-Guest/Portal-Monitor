// Says in full what is wrong for anything that failed: what it means, what was found, what usually
// causes it and what to do, in order. Only claims what the tests and the Windows log actually showed.
const d = require('./diagnose');

const MEANING = {
  0x0a: 'Something touched memory it was not allowed to at a moment Windows could not recover from.',
  0x19: 'Windows found its own working memory damaged.',
  0x1a: 'Windows found its records of what is in memory to be wrong.',
  0x1e: 'Windows or a driver hit an error that nothing handled.',
  0x24: 'The part of Windows that reads and writes files hit an error.',
  0x3b: 'An error happened while Windows was doing work for a program.',
  0x4e: 'The list Windows keeps of memory pages was damaged.',
  0x50: 'Windows asked for data in memory that was not there.',
  0x77: 'Windows could not read part of its own memory back from the drive.',
  0x7a: 'Windows could not read part of its own memory back from the drive.',
  0x7b: 'Windows could not reach the drive it starts from.',
  0x7e: 'A background part of Windows hit an error that nothing handled.',
  0x9f: 'A driver did not cope with the PC sleeping, waking or changing power.',
  0xbe: 'A driver tried to change memory that must not change.',
  0xc2: 'A driver made a memory request that was not allowed.',
  0xc5: 'A driver damaged Windows\u2019 working memory.',
  0xd1: 'A driver touched memory it was not allowed to.',
  0xef: 'A program Windows cannot run without stopped.',
  0xf4: 'A part of Windows that must keep running ended.',
  0x101: 'One processor core stopped answering the others.',
  0x109: 'Windows found its own code or data had been changed.',
  0x116: 'The graphics card stopped answering and could not be restarted.',
  0x117: 'The graphics card took too long to answer.',
  0x124: 'The hardware itself reported an error it could not correct.',
  0x12b: 'A page of memory was found damaged, the kind of damage faulty hardware causes.',
  0x133: 'A driver kept the processor busy far too long.',
  0x139: 'Windows found an important piece of its data damaged.',
  0x13a: 'Windows found its working memory damaged.',
  0x154: 'Windows hit an error reading data it had compressed in memory or saved to the drive.',
};

const day = (t) => new Date(t).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const sticks = (data) => d.list(data.parts?.sticks);
// Faster than the speeds memory uses without an overclock profile.
const overclocked = (data) => sticks(data).find((s) => s.speed > (s.speed >= 4000 ? 5600 : 3200));
const oldBios = (data, now) => { const t = Date.parse(data.parts?.bios?.date); return t && now - t > 365 * 86400000 ? data.parts.bios.date : null; };
const BACKUP = 'Copy the files you care about to another drive or online before anything else.';

const PARTS = {
  ram(data) {
    const fast = overclocked(data);
    return {
      what: 'Memory gave back something different from what was written to it. Healthy memory never does this. It causes blue screens, crashes and damaged files.',
      causes: [sticks(data).length > 1 ? 'One faulty stick' : 'A faulty stick', fast ? `The RAM overclock profile (XMP or EXPO): it is running at ${fast.speed} MT/s` : null, 'A stick not pushed fully into its slot', 'A faulty slot on the motherboard, or the processor\u2019s memory controller'],
      steps: [BACKUP, fast ? 'Turn XMP or EXPO off in the BIOS, then run the full RAM test again.' : null,
        sticks(data).length > 1 ? 'Shut down, unplug, and fit one stick at a time. Run the full RAM test on each.' : 'Shut down, unplug, refit the stick firmly and run the full RAM test again.',
        'If one stick fails wherever it is fitted, replace it or claim its warranty. If every stick fails in one slot, the motherboard is at fault.'],
    };
  },
  cpu: (data) => ({
    what: 'The processor gave wrong answers to sums with one right answer. Crashes and damaged files follow from this.',
    causes: ['An overclock or undervolt', 'Overheating', 'Unstable memory feeding it wrong data', 'A faulty processor'],
    steps: [BACKUP, 'Load the BIOS defaults.', oldBios(data, Date.now()) ? `Update the BIOS: yours is dated ${data.parts.bios.date}.` : null, 'Run the full RAM test to rule out memory.', 'Run the full CPU test again. If it still fails, claim the processor\u2019s warranty.'],
  }),
  gpu: () => ({
    what: 'The graphics card returned wrong values or stopped answering under load. This shows up as crashes in games, black screens or coloured blocks.',
    causes: ['A graphics overclock', 'A damaged or out of date graphics driver', 'Overheating', 'Not enough power: a loose cable or weak power supply', 'A faulty card'],
    steps: ['Remove any overclock.', 'Reinstall the graphics driver from the maker\u2019s site.', 'Check the card is seated and its power cables are pushed right in.', 'Run the test again. If it still fails, claim the card\u2019s warranty.'],
  }),
  drive: () => ({
    what: 'The drive reports damage, or part of it could not be read. A drive in this state can stop working without further warning.',
    causes: ['A worn out or faulty drive', 'For a drive with cables, a bad or loose cable'],
    steps: [BACKUP, 'For a drive with cables, try another cable and port, then run the test again.', 'Replace the drive or claim its warranty. Do not rely on repairing it.'],
  }),
  files: () => ({
    what: 'Windows found damage in the records that say where your files are on the system drive.',
    causes: ['The PC losing power or crashing while writing', 'Unstable memory', 'A failing drive'],
    steps: [BACKUP, 'Test the drive and the RAM first.', 'Then open the drive\u2019s Properties, Tools, Check, and let Windows repair it.'],
  }),
  cooling: () => ({
    what: 'A temperature reached its limit under load, so the test stopped. A PC this hot slows itself down or switches off.',
    causes: ['Dust in the heatsinks or filters', 'A fan not spinning', 'A cooler not sitting flat, or old thermal paste', 'Poor airflow around the case'],
    steps: ['Watch that every fan spins under load.', 'Clear dust from vents, filters and heatsinks with the PC off and unplugged.', 'Give the case open space.', 'If it is still too hot, have the cooler refitted or claim the warranty.'],
  }),
  fan: () => ({
    what: 'A fan that has turned before stayed still while the PC was working hard. Without it, parts run hot, slow down and wear out sooner.',
    causes: ['A failed fan', 'A loose or unplugged fan cable', 'Something blocking the blades', 'A fan you have removed since it was last seen (press Clear and test again)'],
    steps: ['Watch the fan while the test runs.', 'With the PC off and unplugged, check its cable and that nothing touches the blades.', 'Replace the fan, or claim the warranty of the part it cools.'],
  }),
  board: () => ({
    what: 'Windows reports a device that is not working, or the hardware logged errors.',
    causes: ['A missing or broken driver', 'A device not seated or plugged in properly', 'A fault on the motherboard'],
    steps: ['Install the motherboard maker\u2019s latest drivers.', 'Reseat the device named below if it is a card or cable.', 'If the same device still fails, claim the warranty.'],
  }),
  power: () => ({
    what: 'The PC restarted or lost power during a load test. Software cannot tell a weak power supply from overheating or a motherboard fault.',
    causes: ['A failing or too small power supply', 'A loose power cable', 'Overheating'],
    steps: ['Check every power cable at both ends.', 'Check temperatures under load.', 'Try a known good power supply, or have a shop test this one.'],
  }),
  battery: () => ({
    what: 'The battery now holds much less than it did when new.',
    causes: ['Normal wear from age and charging'],
    steps: ['Replace the battery, or claim the warranty if the laptop is still covered.'],
  }),
  network: () => ({
    what: 'Windows found no working network adapter.',
    causes: ['A missing or broken driver', 'The adapter turned off in the BIOS or Windows', 'A faulty adapter'],
    steps: ['Install the latest network driver from the PC or motherboard maker.', 'Check it is enabled in Windows and the BIOS.'],
  }),
  boot: () => ({
    what: 'Something Windows needs in order to start is missing, or its drive is nearly full or unreadable.',
    causes: ['A damaged Windows installation', 'A failing drive', 'A full drive'],
    steps: ['Back up your files first.', 'Start from a Windows USB and choose Repair your computer, then Startup Repair.', 'If the drive test also fails, replace the drive.'],
  }),
  bios: () => ({
    what: 'The PC\u2019s clock is wrong.',
    causes: ['A flat motherboard battery', 'The clock was set wrongly'],
    steps: ['Set the date and time in the BIOS.', 'If it is wrong again after being unplugged, replace the motherboard battery.'],
  }),
  hands: () => ({
    what: 'You marked this as not working.',
    causes: ['A cable or port', 'A driver or setting', 'The device itself'],
    steps: ['Try another cable or port.', 'Try the device on another PC.', 'If it fails there too, replace it or claim its warranty.'],
  }),
};

// The crash log: what each blue screen was, what the pattern says and what changed just before.
function crashes(data) {
  const history = data.history || {};
  const all = d.crashList(history, data.dumps);
  const kinds = [...new Set(all.map((c) => c.name))];
  const found = all.slice(0, 8).map((c) => `${day(c.time)}: ${c.name} (${c.code}). ${MEANING[parseInt(c.code, 16)] || ''}`.trim());
  if (all.length > 8) found.push(`${all.length - 8} more blue screens`);
  const hardware = d.list(history.whea).filter((w) => w.level <= 2);
  for (const w of hardware.slice(0, 4)) found.push(`${day(w.time)}: hardware error${w.component ? ` in ${w.component}` : ''}`);
  const corrected = d.list(history.whea).filter((w) => w.level > 2);
  if (corrected.length) found.push(`${d.count(corrected.length, 'corrected hardware error')}${corrected[0].component ? `, latest in ${corrected[0].component}` : ''}`);
  const off = d.powerOffs(history);
  if (off) found.push(`${d.count(off, 'time')} the PC lost power or was reset without shutting down`);
  if (history.disk) found.push(`${d.count(history.disk, 'drive error')} in the Windows log`);
  const first = all.length ? Math.min(...all.map((c) => c.time)) : null;
  const before = first ? d.list(history.updates).filter((u) => u.time <= first && first - u.time < 3 * 86400000) : [];
  for (const u of before.slice(0, 3)) found.push(`Installed shortly before the first blue screen: ${u.name} (${day(u.time)})`);
  const mixed = kinds.length >= 3;
  const what = mixed ? `${all.length} blue screens with ${kinds.length} different stop codes. One bad driver usually repeats the same code. Different codes usually mean the hardware is unreliable, most often memory.`
    : all.length ? `${d.count(all.length, 'blue screen')}${kinds.length === 1 && all.length > 1 ? ', all the same' : ''}. ${MEANING[parseInt(all[0].code, 16)] || ''}`.trim()
      : hardware.length ? 'The hardware logged errors it could not correct.' : off ? 'The PC has been switching off or resetting without shutting down.' : 'The drive has logged errors.';
  const part = data.results.crashes?.part || '';
  const causes = mixed ? ['Faulty or overclocked RAM', 'The processor or motherboard', 'A failing drive', 'A driver that damages memory']
    : /RAM/.test(part) ? ['Faulty or overclocked RAM', 'A faulty driver'] : /Drive/.test(part) || history.disk ? ['A failing drive or its cable', 'Damaged Windows files']
      : /Graphics/.test(part) ? ['The graphics driver', 'The graphics card or its power'] : /CPU/.test(part) || hardware.length ? ['An overclock or undervolt', 'Overheating', 'The processor, motherboard or power supply']
        : part === 'Power' ? ['The power supply or a loose cable', 'Overheating', 'The power or reset button'] : ['A faulty or out of date driver', 'Damaged Windows files'];
  const steps = [BACKUP, 'Load the BIOS defaults and turn off XMP or EXPO.', mixed || /RAM/.test(part) ? 'Run the full RAM test, then each stick on its own.' : 'Run the full check.',
    before.length ? 'Undo the update listed above if the crashes started with it.' : null, 'Install Windows updates and the makers\u2019 latest drivers.', 'If it still crashes, send the saved report to the shop or warranty team.'];
  return { what, found, causes, steps };
}

function explain(id, data, title) {
  const r = data.results[id];
  if (r?.status !== 'fail' && r?.status !== 'suspect') return null;
  const kind = id.split(':')[0];
  let out;
  if (kind === 'crashes' && r.status === 'fail') out = crashes(data);
  else {
    // A load test stopped by heat or a restart is about cooling or power, whichever test it was.
    const about = /^Fan stopped/.test(r.detail) ? 'fan' : /reached/.test(r.detail) ? 'cooling' : /restarted during/.test(r.detail) ? 'power' : kind === 'vram' ? 'gpu' : kind === 'memtest' ? 'ram' : PARTS[kind] ? kind : 'hands';
    const base = PARTS[about](data);
    // A suspect is only signs, and is said to be.
    const what = r.status === 'suspect' && kind !== 'bios' ? 'There are signs of a fault here, but not proof.' : base.what;
    out = { ...base, what, found: [r.detail, ...(r.facts || [])] };
  }
  return { title, what: out.what, found: out.found.filter(Boolean), causes: out.causes.filter(Boolean), steps: out.steps.filter(Boolean) };
}
module.exports = { explain, MEANING };
