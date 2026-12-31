// Makes the test USB stick: finds USB drives, downloads the USB system from the releases, checks its
// fingerprint and writes it. Also finds the reports a stick has saved.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { quote } = require('./powershell');

const REPO = 'Unknown-Guest/Portal-Monitor';
const ZIP = 'PortalMonitorUSB.zip';
const SMALLEST = 3.5e9;   // a "4 GB" stick is a little under 4 billion bytes

// Only USB drives, and never one Windows starts from, runs from or keeps its page file on.
const DRIVES = `
$ErrorActionPreference='Stop'
$used = @($env:SystemDrive[0]) + @(Get-CimInstance Win32_PageFileUsage -ErrorAction SilentlyContinue | ForEach-Object { $_.Name[0] })
$out = foreach($d in Get-Disk | Where-Object { $_.BusType -eq 'USB' -and -not $_.IsBoot -and -not $_.IsSystem }){
  $letters = @(Get-Partition -DiskNumber $d.Number -ErrorAction SilentlyContinue | Where-Object DriveLetter | ForEach-Object { [string]$_.DriveLetter })
  if($letters | Where-Object { $used -contains $_ }){ continue }
  @{ number=$d.Number; id=[string]$d.UniqueId; name=[string]$d.FriendlyName; size=[long]$d.Size; letters=$letters; readOnly=[bool]$d.IsReadOnly }
}
ConvertTo-Json -Compress -Depth 4 @($out)`;

function drives(json) {
  return [JSON.parse(json || '[]')].flat().filter((d) => d && Number.isInteger(d.number) && d.id && !d.readOnly)
    .map((d) => ({ number: d.number, id: d.id, name: String(d.name).trim() || `USB drive ${d.number}`, size: d.size, letters: [d.letters].flat().filter(Boolean), small: d.size < SMALLEST }));
}

// The newest published USB system.
async function latest(fetch) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=40`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'PortalMonitor' } });
  if (!res.ok) throw new Error('GitHub could not be reached');
  for (const r of await res.json()) {
    if (r.draft || !/^usb-/.test(r.tag_name)) continue;
    const zip = r.assets.find((a) => a.name === ZIP), sum = r.assets.find((a) => a.name === `${ZIP}.sha256`);
    if (zip && sum) return { version: r.tag_name.slice(4), url: zip.browser_download_url, sumUrl: sum.browser_download_url, size: zip.size };
  }
  throw new Error('No USB system has been published yet');
}

const hashOf = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', (b) => h.update(b)).on('error', reject).on('end', () => resolve(h.digest('hex')));
});

// Downloads the USB system unless the same copy is already here. Returns its file and fingerprint.
async function download(fetch, release, dir, onProgress = () => {}) {
  const sumRes = await fetch(release.sumUrl);
  if (!sumRes.ok) throw new Error('The download failed');
  const sum = (await sumRes.text()).trim().split(/\s+/)[0].toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sum)) throw new Error('The download failed its check');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, ZIP);
  if (fs.existsSync(file) && (await hashOf(file)) === sum) return { file, sum };
  const res = await fetch(release.url);
  if (!res.ok || !res.body) throw new Error('The download failed');
  const out = await fs.promises.open(`${file}.part`, 'w');
  const hash = crypto.createHash('sha256');
  let got = 0;
  try {
    for await (const chunk of res.body) {
      await out.write(chunk);
      hash.update(chunk);
      got += chunk.length;
      onProgress(Math.min(100, Math.round((100 * got) / release.size)));
    }
  } finally { await out.close(); }
  if (hash.digest('hex') !== sum) {
    fs.rmSync(`${file}.part`, { force: true });
    throw new Error('The download failed its check');
  }
  fs.renameSync(`${file}.part`, file);
  return { file, sum };
}

// What the admin part exits with when something goes wrong.
const FAILS = { 2: 'That drive is not a USB stick that can be erased', 3: 'The download changed before it could be written', 4: 'The stick could not be erased', 5: 'The files could not be written to the stick' };

// Runs as admin. It looks the drive up again itself and refuses anything that is not the USB drive
// that was picked, so nothing the app passes in can point it at another disk.
// `bus` exists for the build's own test, which uses a virtual disk. The app always means USB.
function writeScript({ number, id, size, file, sum }, bus = 'USB') {
  if (!Number.isInteger(number) || !Number.isInteger(size) || !/^[0-9a-f]{64}$/.test(sum)) throw new Error('Bad drive');
  // Anything that cannot be checked stops it here: nothing below may carry on past an error.
  return `
$ErrorActionPreference='Stop'
trap { exit 1 }
$d = Get-Disk -Number ${number} -ErrorAction SilentlyContinue
if(-not $d -or [string]$d.UniqueId -ne ${quote(id)} -or $d.Size -ne ${size} -or $d.BusType -ne ${quote(bus)} -or $d.IsBoot -or $d.IsSystem){ exit 2 }
$used = @($env:SystemDrive[0]) + @(Get-CimInstance Win32_PageFileUsage -ErrorAction SilentlyContinue | ForEach-Object { $_.Name[0] })
if(Get-Partition -DiskNumber ${number} -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter -and $used -contains [string]$_.DriveLetter }){ exit 2 }
$stream = [IO.File]::OpenRead(${quote(file)})
$have = -join ([Security.Cryptography.SHA256]::Create().ComputeHash($stream) | ForEach-Object { $_.ToString('x2') })
$stream.Dispose()
if($have -ne ${quote(sum)}){ exit 3 }
try {
  if($d.PartitionStyle -ne 'RAW'){ Clear-Disk -Number ${number} -RemoveData -RemoveOEM -Confirm:$false }
  if((Get-Disk -Number ${number}).PartitionStyle -eq 'RAW'){ Initialize-Disk -Number ${number} -PartitionStyle MBR }
  if((Get-Disk -Number ${number}).PartitionStyle -ne 'MBR'){ Set-Disk -Number ${number} -PartitionStyle MBR }
  if($d.Size -gt 8GB){ $p = New-Partition -DiskNumber ${number} -Size 8GB -MbrType FAT32 } else { $p = New-Partition -DiskNumber ${number} -UseMaximumSize -MbrType FAT32 }
  Format-Volume -Partition $p -FileSystem FAT32 -NewFileSystemLabel PORTALPC -Confirm:$false | Out-Null
  $p | Add-PartitionAccessPath -AssignDriveLetter
  $letter = (Get-Partition -DiskNumber ${number} -PartitionNumber $p.PartitionNumber).DriveLetter
  if(-not $letter){ exit 4 }
} catch { exit 4 }
try {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead(${quote(file)})
  foreach($e in $zip.Entries){
    if($e.FullName.EndsWith('/')){ continue }
    $to = "$($letter):\\" + $e.FullName.Replace('/','\\')
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to)) | Out-Null
    [IO.Compression.ZipFileExtensions]::ExtractToFile($e, $to, $true)
  }
  $zip.Dispose()
  Write-VolumeCache -DriveLetter $letter
} catch { exit 5 }
exit 0`;
}

// How much is on the stick so far, to show progress while the admin part writes it.
const written = (number) => `
$v = Get-Partition -DiskNumber ${Number(number)} -ErrorAction SilentlyContinue | Get-Volume -ErrorAction SilentlyContinue | Where-Object FileSystemLabel -eq 'PORTALPC'
if($v){ [long]($v.Size - $v.SizeRemaining) } else { 0 }`;

const failure = (e) => FAILS[/^exit (\d+)/.exec(String(e.cause || ''))?.[1]] || e.message;

// Drives that may hold reports from a stick.
const STICKS = `
ConvertTo-Json -Compress @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=2 OR DriveType=3" | Where-Object { $_.VolumeName -eq 'PORTALPC' } | ForEach-Object { [string]$_.DeviceID })`;

function reports(roots) {
  const found = [];
  for (const root of roots) {
    let pcs = [];
    try { pcs = fs.readdirSync(path.join(root, 'reports')); } catch { continue; }
    for (const pc of pcs) {
      const file = path.join(root, 'reports', pc, 'report.html');
      try { found.push({ file, pc, when: fs.statSync(file).mtimeMs }); } catch {}
    }
  }
  return found.sort((a, b) => b.when - a.when);
}

// The whole job, one at a time. `job` is what the window shows.
function createMaker({ ask, elevated, fetch, dir, every = 2000 }) {
  let job = null;
  const list = async () => drives(await ask(DRIVES));
  async function write(drive) {
    const release = await latest(fetch);
    job.stage = 'Downloading';
    const got = await download(fetch, release, dir, (p) => { job.percent = p; });
    Object.assign(job, { stage: 'Writing', percent: 0 });
    let looking = false;
    const timer = setInterval(async () => {
      if (looking) return;
      looking = true;
      try { job.percent = Math.min(99, Math.round((100 * Number(await ask(written(drive.number)))) / release.size)) || 0; } catch {}
      looking = false;
    }, every);
    try { await elevated(writeScript({ ...drive, ...got }), 30 * 60000); } finally { clearInterval(timer); }
    Object.assign(job, { stage: 'Ready', percent: 100 });
  }
  return {
    list,
    release: () => latest(fetch),
    // Only what the window shows: the promise of the work itself cannot be sent to it.
    job: () => job && { name: job.name, stage: job.stage, percent: job.percent, done: job.done, error: job.error },
    // The drive is looked up again now, and its name has to have been typed, before anything is touched.
    async start(number, id, typed) {
      if (job && !job.done) throw new Error('A stick is already being made');
      job = { stage: 'Checking', percent: 0, done: false, error: '' };
      const mine = job;
      let drive;
      try {
        drive = (await list()).find((d) => d.number === number && d.id === id);
        if (!drive) throw new Error('That drive has gone');
        if (drive.small) throw new Error('That drive is too small');
        if (String(typed).trim().toLowerCase() !== drive.name.toLowerCase()) throw new Error('The name does not match');
      } catch (e) { job = null; throw e; }
      mine.name = drive.name;
      mine.finished = write(drive).catch((e) => { mine.error = failure(e); }).finally(() => { mine.done = true; });
    },
  };
}

module.exports = { DRIVES, STICKS, drives, latest, download, writeScript, written, failure, reports, createMaker };
