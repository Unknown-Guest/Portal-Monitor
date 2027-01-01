// The questions put to Windows, and what the answers mean. Nothing here changes the PC.

const PARTS = `
$ProgressPreference='SilentlyContinue'
$cim = { param($c) @(Get-CimInstance $c -ErrorAction SilentlyContinue) }
$cpu = (& $cim Win32_Processor)[0]
$board = (& $cim Win32_BaseBoard)[0]
$bios = (& $cim Win32_BIOS)[0]
$secure = $null
try { $secure = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\SecureBoot\\State' -ErrorAction Stop).UEFISecureBootEnabled -eq 1 } catch {}
$video = @(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue |
  Where-Object { $_.'HardwareInformation.qwMemorySize' } | ForEach-Object { [pscustomobject]@{ name = $_.DriverDesc; memory = $_.'HardwareInformation.qwMemorySize'; driver = $_.DriverVersion } })
if (-not $video.Count) { $video = @(& $cim Win32_VideoController | ForEach-Object { [pscustomobject]@{ name = $_.Name; memory = $_.AdapterRAM; driver = $_.DriverVersion } }) }
[pscustomobject]@{
  cpu = "$($cpu.Name)".Trim()
  board = "$($board.Manufacturer) $($board.Product)".Trim()
  bios = [pscustomobject]@{ version = $bios.SMBIOSBIOSVersion; date = if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('yyyy-MM-dd') } else { $null }; secureBoot = $secure }
  sticks = @(& $cim Win32_PhysicalMemory | ForEach-Object { [pscustomobject]@{ slot = "$($_.DeviceLocator) $($_.BankLabel)".Trim(); size = $_.Capacity; maker = "$($_.Manufacturer)".Trim(); part = "$($_.PartNumber)".Trim(); serial = "$($_.SerialNumber)".Trim(); speed = $_.ConfiguredClockSpeed; rated = $_.Speed } })
  gpus = $video
  drives = @(Get-PhysicalDisk -ErrorAction SilentlyContinue | Sort-Object { [int]$_.DeviceId } | ForEach-Object { [pscustomobject]@{ id = [int]$_.DeviceId; model = $_.FriendlyName; serial = "$($_.SerialNumber)".Trim(); size = $_.Size; type = "$($_.MediaType)"; bus = "$($_.BusType)"; health = "$($_.HealthStatus)" } })
  faults = @(& $cim Win32_PnPEntity | Where-Object { $_.ConfigManagerErrorCode -and @(22, 45) -notcontains $_.ConfigManagerErrorCode } | ForEach-Object { [pscustomobject]@{ name = "$($_.Name)"; code = $_.ConfigManagerErrorCode } })
  battery = @(& $cim Win32_Battery).Count -gt 0
} | ConvertTo-Json -Depth 4 -Compress`;

// Thirty days of the System log: blue screens, sudden power-offs, hardware and drive errors, memory tests.
const HISTORY = `
$ProgressPreference='SilentlyContinue'
$since = (Get-Date).AddDays(-30)
function events($provider, $ids) {
  $f = @{ LogName = 'System'; ProviderName = $provider; StartTime = $since }
  if ($ids) { $f.Id = $ids }
  try { @(Get-WinEvent -FilterHashtable $f -MaxEvents 200 -ErrorAction Stop) } catch { @() }
}
function ms($e) { ([DateTimeOffset]$e.TimeCreated).ToUnixTimeMilliseconds() }
[pscustomobject]@{
  crashes = @(events 'Microsoft-Windows-WER-SystemErrorReporting' 1001 | ForEach-Object { [pscustomobject]@{ time = ms $_; text = "$($_.Properties[0].Value)" } })
  power = @(events 'Microsoft-Windows-Kernel-Power' 41 | ForEach-Object { [pscustomobject]@{ time = ms $_; code = [long]$_.Properties[0].Value } })
  whea = @(events 'Microsoft-Windows-WHEA-Logger' $null | ForEach-Object { $c = if ($_.Message -match 'Component:\\s*([^\\r\\n]+)') { $matches[1].Trim() } else { '' }; [pscustomobject]@{ time = ms $_; id = $_.Id; level = [int]$_.Level; component = $c } })
  updates = @(events 'Microsoft-Windows-WindowsUpdateClient' @(19) | ForEach-Object { [pscustomobject]@{ time = ms $_; name = "$($_.Properties[0].Value)" } })
  disk = @(events 'disk' @(7, 51, 153)).Count
  memory = @(events 'Microsoft-Windows-MemoryDiagnostics-Results' $null | ForEach-Object { [pscustomobject]@{ time = ms $_; id = $_.Id } })
} | ConvertTo-Json -Depth 4 -Compress`;

// The adapters that are real hardware, and whether the router answers. Nothing goes beyond it.
const NETWORK = `
$ProgressPreference='SilentlyContinue'
$a = @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ name = $_.InterfaceDescription; up = $_.Status -eq 'Up'; speed = "$($_.LinkSpeed)" } })
$gate = (Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Where-Object { $_.NextHop -ne '0.0.0.0' } | Select-Object -First 1).NextHop
$reply = $null
if ($gate) { $reply = [bool](Test-Connection -ComputerName $gate -Count 2 -Quiet -ErrorAction SilentlyContinue) }
[pscustomobject]@{ adapters = $a; router = $reply } | ConvertTo-Json -Depth 3 -Compress`;

const BATTERY = `
$ProgressPreference='SilentlyContinue'
$file = Join-Path $env:TEMP ('pm-battery-' + [guid]::NewGuid() + '.xml')
powercfg /batteryreport /xml /output $file | Out-Null
[xml]$x = Get-Content -LiteralPath $file -Raw
Remove-Item -LiteralPath $file -Force
[pscustomobject]@{ batteries = @($x.BatteryReport.Batteries.Battery | ForEach-Object { [pscustomobject]@{ design = [long]$_.DesignCapacity; full = [long]$_.FullChargeCapacity; cycles = [long]$_.CycleCount } }) } | ConvertTo-Json -Depth 3 -Compress`;

// Plugged-in USB devices (not hubs, and one line each), with the port each is in.
const USB = `
$ProgressPreference='SilentlyContinue'
ConvertTo-Json -Compress -InputObject @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -like 'USB\\VID_*' -and $_.InstanceId -notlike '*&MI_*' } | ForEach-Object {
  $p = @{}
  Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName 'DEVPKEY_Device_BusReportedDeviceDesc','DEVPKEY_Device_LocationInfo' -ErrorAction SilentlyContinue | ForEach-Object { $p[$_.KeyName] = "$($_.Data)" }
  $name = $p['DEVPKEY_Device_BusReportedDeviceDesc']
  if (-not $name) { $name = "$($_.FriendlyName)" }
  if ($name -notmatch '\\bhub\\b') {
    $port = $p['DEVPKEY_Device_LocationInfo']
    if ($port -match 'Port_#0*(\\d+)\\.Hub_#0*(\\d+)') { $port = "Port $($matches[1]), hub $($matches[2])" }
    [pscustomobject]@{ id = $_.InstanceId; name = $name; port = "$port" }
  }
})`;

// Stop codes: name, the part most often behind it, and what to do first.
const RAM_NEXT = 'Test the RAM, one stick at a time';
const DRIVER = ['Driver or Windows', 'Update drivers and Windows'];
const DRIVE = ['Drive', 'Back up, then test the drive'];
const STOPS = {
  0x0a: ['IRQL_NOT_LESS_OR_EQUAL', 'Driver or RAM', RAM_NEXT], 0x19: ['BAD_POOL_HEADER', 'Driver or RAM', RAM_NEXT],
  0x1a: ['MEMORY_MANAGEMENT', 'RAM', RAM_NEXT], 0x1e: ['KMODE_EXCEPTION_NOT_HANDLED', ...DRIVER], 0x24: ['NTFS_FILE_SYSTEM', ...DRIVE],
  0x3b: ['SYSTEM_SERVICE_EXCEPTION', ...DRIVER], 0x4e: ['PFN_LIST_CORRUPT', 'RAM', RAM_NEXT], 0x50: ['PAGE_FAULT_IN_NONPAGED_AREA', 'RAM or driver', RAM_NEXT],
  0x77: ['KERNEL_STACK_INPAGE_ERROR', ...DRIVE], 0x7a: ['KERNEL_DATA_INPAGE_ERROR', 'Drive or RAM', 'Back up, then test the drive'], 0x7b: ['INACCESSIBLE_BOOT_DEVICE', 'Drive', 'Check the drive and its cable'],
  0x7e: ['SYSTEM_THREAD_EXCEPTION_NOT_HANDLED', ...DRIVER], 0x9f: ['DRIVER_POWER_STATE_FAILURE', ...DRIVER], 0xbe: ['ATTEMPTED_WRITE_TO_READONLY_MEMORY', ...DRIVER],
  0xc2: ['BAD_POOL_CALLER', ...DRIVER], 0xc5: ['DRIVER_CORRUPTED_EXPOOL', ...DRIVER], 0xd1: ['DRIVER_IRQL_NOT_LESS_OR_EQUAL', ...DRIVER],
  0xef: ['CRITICAL_PROCESS_DIED', 'Windows files or drive', 'Back up, then test the drive'], 0xf4: ['CRITICAL_OBJECT_TERMINATION', ...DRIVE],
  0x101: ['CLOCK_WATCHDOG_TIMEOUT', 'CPU', 'Test the CPU and check BIOS defaults'], 0x109: ['CRITICAL_STRUCTURE_CORRUPTION', 'RAM or driver', RAM_NEXT],
  0x116: ['VIDEO_TDR_FAILURE', 'Graphics card or its driver', 'Reinstall the graphics driver, then test the GPU'], 0x117: ['VIDEO_TDR_TIMEOUT_DETECTED', 'Graphics card or its driver', 'Reinstall the graphics driver, then test the GPU'],
  0x124: ['WHEA_UNCORRECTABLE_ERROR', 'CPU, motherboard or power', 'Reset BIOS to defaults, check cooling'], 0x12b: ['FAULTY_HARDWARE_CORRUPTED_PAGE', 'RAM', RAM_NEXT],
  0x133: ['DPC_WATCHDOG_VIOLATION', 'Driver or drive', 'Update drivers, then test the drive'], 0x139: ['KERNEL_SECURITY_CHECK_FAILURE', 'Driver or RAM', RAM_NEXT],
  0x13a: ['KERNEL_MODE_HEAP_CORRUPTION', 'Driver or RAM', RAM_NEXT], 0x154: ['UNEXPECTED_STORE_EXCEPTION', 'Drive or RAM', 'Back up, then test the drive'],
};
const hex = (n) => `0x${n.toString(16).toUpperCase()}`;
const stop = (code) => {
  const [name, part, next] = STOPS[code] || ['Stop code', 'Unknown', 'Update drivers, then run a full check'];
  return { code: hex(code), name, part, next };
};

const list = (x) => (Array.isArray(x) ? x : x ? [x] : []);
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const gb = (n) => `${(n / 1024 ** 3).toFixed(1)} GB`;
const result = (status, detail, next = '') => ({ status, detail, next });

// Blue screens from the log and from dump files, the same one counted once.
function crashList(history, dumps = []) {
  const found = list(history?.crashes).map((c) => ({ time: c.time, code: parseInt(String(c.text).match(/0x[0-9a-f]+/i)?.[0] ?? '', 16) }));
  for (const p of list(history?.power)) if (p.code) found.push({ time: p.time, code: p.code });
  for (const d of list(dumps)) found.push({ time: d.time, code: d.code });
  const kept = [];
  for (const c of found.filter((x) => Number.isFinite(x.code)).sort((a, b) => b.time - a.time)) {
    if (!kept.some((k) => k.code === hex(c.code) && Math.abs(k.time - c.time) < 10 * 60000)) kept.push({ ...c, ...stop(c.code), code: hex(c.code) });
  }
  return kept;
}
const powerOffs = (history) => list(history?.power).filter((p) => !p.code).length;

function crashes(history, dumps) {
  if (!history) return result('none', 'The event log could not be read');
  const found = crashList(history, dumps), off = powerOffs(history), hardware = list(history.whea).filter((w) => w.level <= 2).length;
  const corrected = list(history.whea).length - hardware;
  const detail = [found.length && count(found.length, 'blue screen'), [...new Set(found.map((c) => c.name))].slice(0, 3).join(', '),
    hardware && count(hardware, 'hardware error'), corrected && `${corrected} corrected`, off && count(off, 'sudden power-off'),
    history.disk && count(history.disk, 'drive error')].filter(Boolean).join(' \u00b7 ');
  if (!found.length && !hardware && !off && !history.disk) return result('pass', 'Nothing logged in 30 days');
  // Several different codes usually point at memory or the processor rather than one driver.
  if (new Set(found.map((c) => c.code)).size >= 3) return { ...result('fail', detail, 'Different stop codes: test the RAM, one stick at a time'), part: 'RAM' };
  if (hardware) return { ...result('fail', detail, 'Reset BIOS to defaults, check cooling'), part: 'CPU, motherboard or power' };
  if (found.length) return { ...result('fail', detail, `${found[0].part}: ${found[0].next}`), part: found[0].part };
  if (history.disk) return { ...result('fail', detail, 'Back up, then test the drive'), part: 'Drive' };
  return { ...result('fail', detail, 'Check power cables and the power supply'), part: 'Power' };
}

// From the USB there is no event log: only the dump files on the Windows drive.
function dumpFiles(answer) {
  if (!answer.windows) return result('none', answer.locked ? 'The Windows drive is locked with BitLocker' : answer.unread ? 'A Windows-type drive could not be opened' : 'No Windows drive could be read');
  const found = crashList(null, answer.dumps);
  if (!found.length) return result('none', 'No blue screen files found');
  const names = [...new Set(found.map((c) => c.name))];
  const mixed = new Set(found.map((c) => c.code)).size >= 3;
  return { ...result('fail', `${count(found.length, 'blue screen file')} \u00b7 ${names.slice(0, 3).join(', ')}`, mixed ? 'Different stop codes: test the RAM, one stick at a time' : `${found[0].part}: ${found[0].next}`), part: mixed ? 'RAM' : found[0].part };
}

function board(parts, history) {
  if (!parts) return result('none', 'The parts could not be read');
  const faults = list(parts.faults);
  if (faults.length) return result('fail', faults.slice(0, 3).map((f) => `${f.name} (code ${f.code})`).join(' \u00b7 '), 'Reinstall that device\u2019s driver');
  const hardware = list(history?.whea).filter((w) => w.level <= 2).length;
  if (hardware) return result('fail', count(hardware, 'hardware error'), 'Reset BIOS to defaults, check cooling');
  return result('none', 'No device errors. A whole board cannot be tested');
}

function bios(parts) {
  if (!parts) return result('none', 'The parts could not be read');
  const b = parts.bios || {}, stick = list(parts.sticks)[0];
  return result('none', [b.version && `BIOS ${b.version}`, b.date, b.secureBoot === true ? 'Secure Boot on' : b.secureBoot === false ? 'Secure Boot off' : null,
    stick?.speed && `RAM at ${stick.speed} MT/s`].filter(Boolean).join(' \u00b7 '));
}

function battery(report) {
  const all = list(report?.batteries).filter((b) => b.design > 0 && b.full > 0);
  if (!all.length) return result('none', 'No battery found');
  const worst = Math.min(...all.map((b) => Math.round((b.full / b.design) * 100)));
  if (worst < 60) return result('fail', `Holds ${worst}% of its design capacity`, 'Replace the battery');
  return result('none', `Holds ${worst}% of its design capacity. Run time not timed`);
}

function network(answer) {
  const adapters = list(answer?.adapters);
  if (!adapters.length) return result('fail', 'No network adapter found', 'Check the adapter\u2019s driver');
  const up = adapters.filter((a) => a.up);
  if (!up.length) return result('none', 'No adapter is connected', 'Connect a cable or Wi-Fi and test again');
  const detail = up.map((a) => `${a.name} ${a.speed}`).join(' \u00b7 ');
  // Some routers never answer a ping, so silence alone proves nothing.
  if (answer.router === false) return result('none', `${detail} \u00b7 router did not reply to a ping`, 'If the internet is down, restart the router and try another cable');
  return answer.router ? result('pass', `${detail} \u00b7 router replied`) : result('none', detail);
}

// What can be said without joining a network: hearing networks or seeing a cable is not a full test.
function adapters(answer) {
  const found = list(answer?.adapters);
  const said = found.map((a) => (a.wifi ? (a.networks === null || a.networks === undefined ? `Wi-Fi ${a.name} found` : `Wi-Fi heard ${count(a.networks, 'network')}`)
    : a.up ? `Cable detected on ${a.name} ${a.speed}`.trim() : `No cable on ${a.name}`));
  if (answer?.bluetooth) said.push('Bluetooth found');
  return result('none', said.length ? said.join(' \u00b7 ') : 'No network adapter seen', '');
}

// Whether Windows has what it needs to start. Files being there is not proof that it will.
function startup(w) {
  if (!w.windows) return w.unread ? result('none', 'A Windows-type drive could not be opened') : result('none', w.locked ? 'The Windows drive is locked with BitLocker' : 'No Windows drive found');
  const facts = [w.loader === false ? 'Windows boot manager is missing' : null, w.system === false ? 'winload.efi is missing' : null].filter(Boolean);
  const low = w.free !== null && w.free !== undefined && w.free < 2 * 1024 ** 3;
  const room = w.free !== null && w.free !== undefined ? `${gb(w.free)} free` : null;
  if (facts.length) return result('suspect', [...facts, room].filter(Boolean).join(' \u00b7 '), 'Run Windows Startup Repair from a Windows USB');
  if (low) return result('suspect', `The Windows drive is nearly full: ${room}`, 'Free up space on the Windows drive');
  return result('none', ['Boot files found', room].filter(Boolean).join(' \u00b7 '));
}

// health is what Windows says of the drive; read is what reading it found (if it was read).
function drive(info, health, read) {
  const bad = (info?.health && info.health !== 'Healthy') || (health?.readErrors || 0) + (health?.writeErrors || 0) > 0;
  const facts = [info?.health || health?.health, health?.wear !== undefined && health?.wear !== null ? `${health.wear}% worn` : null,
    health?.hours ? `${health.hours} hours on` : null, health?.moved ? count(health.moved, 'moved sector') : null,
    health?.pending ? count(health.pending, 'sector') + ' waiting to be moved' : null].filter(Boolean);
  const failing = (!info?.health && health?.health === 'Unhealthy') || health?.pending > 0 || health?.selftest === false;
  if (health?.selftest === false) facts.push('failed its own self-test');
  if (read?.errors) {
    const where = list(read.at).map((n) => `${n} GB`).join(', ');
    return { ...result('fail', [...facts, count(read.errors, 'unreadable area')].join(' \u00b7 '), 'Back up now and replace the drive'), facts: where ? [`Unreadable at ${where} into the drive`] : [] };
  }
  if (bad || failing) return result('fail', [...facts, 'errors reported by the drive'].join(' \u00b7 '), 'Back up now and replace the drive');
  if (read?.slow) facts.push(count(read.slow, 'slow area'));
  // Sectors already moved aside mean the drive has had a fault, even when all of it reads now.
  if (health?.moved > 0 || health?.wear >= 100) return result('suspect', [...facts, read && read.read >= read.total ? 'every block read' : null].filter(Boolean).join(' \u00b7 '), 'Back up, and plan to replace the drive');
  if (read && read.read >= read.total) return result('pass', [...facts, 'every block read'].join(' \u00b7 '), read.slow > 20 ? 'Back up, and test again in a week' : '');
  return result('none', [...facts, read ? `${gb(read.read)} of ${gb(read.total)} read` : 'not read through'].join(' \u00b7 '));
}

const files = (answer) => (answer?.result === 'NoErrorsFound' ? result('pass', 'No errors found')
  : answer?.result ? result('fail', answer.result, 'Back up, then run Windows drive repair') : result('none', 'Windows did not answer'));

function cpu(answer, full) {
  if (answer.errors) {
    const cores = list(answer.cores);
    return { ...result('fail', count(answer.errors, 'wrong answer'), 'Reset BIOS to defaults, check cooling'),
      facts: cores.length ? [`Wrong answers came from logical processor ${cores.join(', ')} of ${answer.threads}`] : [] };
  }
  return full ? result('pass', `${answer.threads} threads, no wrong answers`) : result('none', 'Short run: no wrong answers');
}

// Memory in use cannot be tested from inside Windows, so this never passes.
function ram(answer) {
  if (answer.errors) {
    return { ...result('fail', `${count(answer.errors, 'error')} in ${gb(answer.tested)}`, `Back up. ${RAM_NEXT}`),
      facts: [answer.bits ? `${count(answer.bits, 'bit position')} came back wrong${answer.bits === 1 ? ', which usually means one bad cell or data line' : ''}` : null,
        list(answer.patterns).length ? `Failed with: ${list(answer.patterns).join(', ')}` : null].filter(Boolean) };
  }
  return result('none', `No errors in ${gb(answer.tested)} of ${gb(answer.total)}`);
}

// One answer out of all the results: what is most likely at fault and what to do first.
// A part that failed its own test counts for more than what the crash log suggests.
const ORDER = ['drive', 'memtest', 'ram', 'cpu', 'vram', 'gpu', 'cooling', 'power', 'files', 'boot', 'board', 'bios', 'battery', 'network'];
function verdict(components, results) {
  const tally = { pass: 0, fail: 0, suspect: 0, none: 0 };
  for (const c of components) tally[results[c.id]?.status || 'none']++;
  if (!components.some((c) => results[c.id])) return null;
  const rank = (c) => { const i = ORDER.indexOf(c.id.split(':')[0]); return i < 0 ? ORDER.length : i; };
  const failed = components.filter((c) => results[c.id]?.status === 'fail');
  const own = failed.filter((c) => c.id !== 'crashes').sort((a, b) => rank(a) - rank(b));
  const log = failed.find((c) => c.id === 'crashes');
  // Proof comes before signs.
  const signs = components.filter((c) => results[c.id]?.status === 'suspect').sort((a, b) => rank(a) - rank(b));
  const first = own[0] || log || signs[0];
  if (!first) return { ...tally, part: null, next: tally.none ? 'Run a full check' : '' };
  return { ...tally, id: first.id, part: first.id === 'crashes' ? results.crashes.part || 'Unknown' : first.title, next: results[first.id].next,
    also: [...own, ...signs].filter((c) => c.id !== first.id).map((c) => c.title), suspected: first.id === 'crashes' || results[first.id].status === 'suspect' };
}

// Which stick to try by itself next, once there is a reason to suspect the memory.
function stickGuide(known, alone, fitted, results) {
  const serials = Object.keys(known);
  const suspect = results.ram?.status === 'fail' || results.memtest?.status === 'fail' || results.crashes?.part === 'RAM' || Object.keys(alone).length > 0;
  if (serials.length < 2 || !suspect) return null;
  const sticks = serials.map((serial) => ({ serial, ...known[serial], fitted: fitted.includes(serial), alone: alone[serial] || null }));
  const single = fitted.length === 1 ? sticks.find((s) => s.serial === fitted[0]) : null;
  // A short run is not enough to clear a stick.
  const done = (s) => s.alone && (s.alone.status === 'fail' || s.alone.mode === 'full');
  const waiting = sticks.filter((s) => !done(s));
  const faulty = sticks.filter((s) => s.alone?.status === 'fail').map((s) => s.serial);
  let step = null;
  if (single && !done(single)) step = { test: true, serial: single.serial };
  else if (waiting.length) step = { test: false, serial: waiting[0].serial };
  return { sticks, faulty, step };
}

module.exports = { startup, verdict, stickGuide, dumpFiles, PARTS, HISTORY, NETWORK, BATTERY, USB, STOPS, stop, list, result, count, gb, crashList, powerOffs, crashes, board, bios, battery, network, adapters, drive, files, cpu, ram };
