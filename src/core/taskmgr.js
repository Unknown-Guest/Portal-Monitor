// Opening Portal Monitor with Ctrl+Shift+Esc. Windows has one documented place for this: a "Debugger"
// value for taskmgr.exe. Whatever was there before is kept, and put back when this is switched off.
const ps = require('./powershell');

const KEY = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\taskmgr.exe';
const OURS = 'HKLM:\\SOFTWARE\\PortalMonitor';
const command = (exe) => `"${exe}" --taskmgr`;

const onScript = (exe) => `
$key=${ps.quote(KEY)}; $ours=${ps.quote(OURS)}; $value=${ps.quote(command(exe))}
if(-not (Test-Path -LiteralPath $key)){ New-Item -Path $key -Force | Out-Null }
if(-not (Test-Path -LiteralPath $ours)){ New-Item -Path $ours -Force | Out-Null }
$before=(Get-ItemProperty -LiteralPath $key).Debugger
if($before -and $before -ne $value){ New-ItemProperty -LiteralPath $ours -Name PreviousDebugger -Value $before -Force | Out-Null }
New-ItemProperty -LiteralPath $ours -Name Debugger -Value $value -Force | Out-Null
New-ItemProperty -LiteralPath $key -Name Debugger -Value $value -Force | Out-Null`;

// Only ever removes our own value; another program's choice made since is left alone.
const offScript = () => `
$key=${ps.quote(KEY)}; $ours=${ps.quote(OURS)}
$saved=Get-ItemProperty -LiteralPath $ours -ErrorAction SilentlyContinue
$now=(Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).Debugger
if($now -and $saved.Debugger -and $now -eq $saved.Debugger){
  if($saved.PreviousDebugger){ New-ItemProperty -LiteralPath $key -Name Debugger -Value $saved.PreviousDebugger -Force | Out-Null }
  else { Remove-ItemProperty -LiteralPath $key -Name Debugger }
}
if($saved){ Remove-Item -LiteralPath $ours -Recurse -Force }`;

async function status(exe, runner = ps.run) {
  const out = await runner(`[Console]::OutputEncoding=[Text.Encoding]::UTF8\n(Get-ItemProperty -LiteralPath ${ps.quote(KEY)} -ErrorAction SilentlyContinue).Debugger\nexit 0`);
  return out.trim().toLowerCase() === command(exe).toLowerCase();
}
const set = (exe, on, runner = ps.elevated) => runner(on ? onScript(exe) : offScript());
module.exports = { status, set, onScript, offScript, command };
