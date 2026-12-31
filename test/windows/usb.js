// The USB maker's admin part, run for real on the build machine against a virtual disk. The machine
// runs as admin, so the script runs as it is. A virtual disk is not on USB, which is also used to
// check that the app's own script refuses anything that is not.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');
const ps = require('../../src/core/powershell');
const usb = require('../../src/core/usbmaker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-vhd-'));
const vhd = path.join(dir, 'stick.vhd');
const diskpart = (lines) => {
  const file = path.join(dir, 'diskpart.txt');
  fs.writeFileSync(file, lines.join('\r\n'));
  return ps.run(`diskpart /s ${ps.quote(file)}; if($LASTEXITCODE -ne 0){ exit 1 }`);
};
const code = (script) => ps.run(script, 600000).then(() => 0, (e) => Number(/^exit (\d+)/.exec(e.cause)?.[1] ?? -1));
const disk = async (number) => JSON.parse(await ps.run(`Get-Disk -Number ${number} | Select-Object Number, @{n='id';e={[string]$_.UniqueId}}, Size, @{n='bus';e={[string]$_.BusType}}, IsBoot, IsSystem, @{n='style';e={[string]$_.PartitionStyle}} | ConvertTo-Json -Compress`));

async function main() {
  // Something with a folder in it, zipped the way the release is.
  fs.mkdirSync(path.join(dir, 'tree', 'EFI', 'boot'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tree', 'EFI', 'boot', 'bootx64.efi'), crypto.randomBytes(3 * 1024 * 1024));
  fs.writeFileSync(path.join(dir, 'tree', 'top file.txt'), 'hello');
  const zip = path.join(dir, 'PortalMonitorUSB.zip');
  await ps.run(`Set-Location -LiteralPath ${ps.quote(path.join(dir, 'tree'))}; tar.exe -a -c -f ${ps.quote(zip)} EFI 'top file.txt'; if($LASTEXITCODE -ne 0){ exit 1 }`);
  const sum = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');

  // The drive list runs, and never names the drive Windows is on.
  const listed = usb.drives(await ps.run(usb.DRIVES));
  const system = Number(await ps.run('(Get-Partition -DriveLetter $env:SystemDrive[0]).DiskNumber'));
  assert.ok(!listed.some((d) => d.number === system), 'the Windows drive was listed');

  await diskpart([`create vdisk file="${vhd}" maximum=4096 type=expandable`, 'attach vdisk']);
  const number = Number(await ps.run(`(Get-DiskImage -ImagePath ${ps.quote(vhd)}).Number`));
  const d = await disk(number);
  assert.ok(!d.IsBoot && !d.IsSystem && d.bus !== 'USB');
  const pick = { number, id: d.id, size: d.Size, file: zip, sum };

  assert.equal(await code(usb.writeScript(pick)), 2, 'a drive that is not on USB was accepted');
  assert.equal(await code(usb.writeScript({ ...pick, id: 'someone else' }, d.bus)), 2, 'a different drive was accepted');
  const windows = await disk(system);
  assert.equal(await code(usb.writeScript({ ...pick, number: system, id: windows.id, size: windows.Size }, windows.bus)), 2, 'the Windows drive was accepted');
  assert.equal(await code(usb.writeScript({ ...pick, sum: '0'.repeat(64) }, d.bus)), 3, 'a changed download was accepted');
  assert.equal((await disk(number)).style, 'RAW', 'a refused drive was touched');

  // Twice: onto a blank disk, then over a stick that already has things on it.
  for (const round of [1, 2]) {
    assert.equal(await code(usb.writeScript(pick, d.bus)), 0, `writing failed, round ${round}`);
    const letter = (await ps.run(`(Get-Partition -DiskNumber ${number} | Where-Object DriveLetter | Select-Object -First 1).DriveLetter`)).trim();
    assert.ok(fs.readFileSync(`${letter}:\\EFI\\boot\\bootx64.efi`).equals(fs.readFileSync(path.join(dir, 'tree', 'EFI', 'boot', 'bootx64.efi'))));
    assert.equal(fs.readFileSync(`${letter}:\\top file.txt`, 'utf8'), 'hello');
    assert.equal((await ps.run(`(Get-Volume -DriveLetter ${letter}) | ForEach-Object { "$($_.FileSystem) $($_.FileSystemLabel)" }`)).trim(), 'FAT32 PORTALPC');
    assert.ok(Number(await ps.run(usb.written(number))) >= 3 * 1024 * 1024, 'progress could not be read');
  }
  console.log('USB maker checks passed');
}

main().finally(() => diskpart([`select vdisk file="${vhd}"`, 'detach vdisk']).catch(() => {}))
  .catch((e) => { console.error(e, e.cause || ''); process.exit(1); });
