// The optional PawnIO driver, which CPU temperatures and motherboard fans need. It is not ours to hand out,
// so when asked we fetch its author's own signed installer and run it, only if it is exactly that file.
const { quote } = require('./powershell');

const URL = 'https://github.com/namazso/PawnIO.Setup/releases/download/2.2.0/PawnIO_setup.exe';
// The same figure Microsoft's winget list has for this release.
const SHA256 = '1F519A22E47187F70A1379A48CA604981C4FCF694F4E65B734AAA74A9FBA3032';

// Downloaded into a new folder under Program Files, which only an administrator can write to,
// so the file cannot be swapped between being checked and being run.
const script = (url = URL, sha256 = SHA256) => `
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$folder = Join-Path $env:ProgramFiles ('Portal Monitor driver ' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $folder | Out-Null
try {
  $file = Join-Path $folder 'PawnIO_setup.exe'
  Invoke-WebRequest -Uri ${quote(url)} -OutFile $file -UseBasicParsing
  # Asked of .NET directly: the Get-FileHash command is missing from some PowerShell setups.
  $hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($file))) -replace '-'
  if ($hash -ne ${quote(sha256)}) { throw 'Not the expected file' }
  $p = Start-Process -FilePath $file -ArgumentList '-install','-silent' -Wait -PassThru
  if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { throw "Installer ended with $($p.ExitCode)" }
  # So the sensor service looks for the driver again.
  if (Get-Service PortalMonitorSensors -ErrorAction SilentlyContinue) { Restart-Service PortalMonitorSensors }
} finally {
  Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue
}`;

const install = (elevated) => elevated(script());
module.exports = { install, script, URL, SHA256 };
