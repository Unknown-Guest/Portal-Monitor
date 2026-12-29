// The programs Windows starts at sign-in, switched the same way Task Manager does it, so nothing is deleted.
const ps = require('./powershell');

const APPROVED = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved';
const SOURCES = {
  'user-run': { hive: 'HKCU', key: 'Run' }, 'machine-run': { hive: 'HKLM', key: 'Run' }, 'machine-run32': { hive: 'HKLM', key: 'Run32' },
  'user-folder': { hive: 'HKCU', key: 'StartupFolder' }, 'machine-folder': { hive: 'HKLM', key: 'StartupFolder' },
};

const LIST = `
$ErrorActionPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$list=New-Object System.Collections.ArrayList
function On($hive,$key,$name){ $v=(Get-ItemProperty -LiteralPath "$($hive):\\${APPROVED}\\$key").$name; -not ($v -and ($v[0] -band 1)) }
foreach($s in @(@('user-run','HKCU','Software\\Microsoft\\Windows\\CurrentVersion\\Run','Run'),
  @('machine-run','HKLM','Software\\Microsoft\\Windows\\CurrentVersion\\Run','Run'),
  @('machine-run32','HKLM','Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run','Run32'))){
  $item=Get-Item -LiteralPath "$($s[1]):\\$($s[2])"
  foreach($n in $item.GetValueNames()){ if($n){ [void]$list.Add(@{source=$s[0];name=$n;command=[string]$item.GetValue($n);on=(On $s[1] $s[3] $n)}) } }
}
$shell=New-Object -ComObject WScript.Shell
foreach($s in @(@('user-folder','HKCU',[Environment]::GetFolderPath('Startup')),@('machine-folder','HKLM',[Environment]::GetFolderPath('CommonStartup')))){
  foreach($f in Get-ChildItem -LiteralPath $s[2] -File){ if($f.Name -ne 'desktop.ini'){
    $target=$f.FullName; if($f.Extension -eq '.lnk'){ $target=$shell.CreateShortcut($f.FullName).TargetPath }
    [void]$list.Add(@{source=$s[0];name=$f.Name;command=[string]$target;on=(On $s[1] 'StartupFolder' $f.Name)}) } }
}
ConvertTo-Json -Compress -InputObject @($list.ToArray())
`;

// The program file named by a startup command, for its icon and folder.
function program(command, env = process.env) {
  const text = String(command || '').replace(/%([^%]+)%/g, (all, name) => env[name] ?? env[Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase())] ?? all).trim();
  const quoted = /^"([^"]+)"/.exec(text);
  if (quoted) return quoted[1];
  return /^(.*?\.(?:exe|cmd|bat|com|lnk|vbs))(?=\s|$)/i.exec(text)?.[1] || text.split(' ')[0];
}

function toggleScript(source, name, on) {
  const { hive, key } = SOURCES[source];
  return `
$key=${ps.quote(`${hive}:\\${APPROVED}\\${key}`)}
if(-not (Test-Path -LiteralPath $key)){ New-Item -Path $key -Force | Out-Null }
$data=New-Object byte[] 12
$data[0]=${on ? 2 : 3}
${on ? '' : '[BitConverter]::GetBytes([DateTime]::UtcNow.ToFileTimeUtc()).CopyTo($data,4)'}
New-ItemProperty -LiteralPath $key -Name ${ps.quote(name)} -PropertyType Binary -Value $data -Force | Out-Null
`;
}

async function list(runner = ps.run) {
  if (process.platform !== 'win32' && runner === ps.run) return [];
  const rows = JSON.parse(await runner(LIST));
  return rows.filter((r) => SOURCES[r.source]).map((r, id) => ({ ...r, id, path: program(r.command), everyone: SOURCES[r.source].hive === 'HKLM' }));
}

async function set(item, on) {
  const script = toggleScript(item.source, item.name, on);
  await (SOURCES[item.source].hive === 'HKLM' ? ps.elevated(script) : ps.run(script));
}
module.exports = { list, set, program, toggleScript, SOURCES };
