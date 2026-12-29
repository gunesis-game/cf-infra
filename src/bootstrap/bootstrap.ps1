# Installs and starts the apps, for this user only. Needs no administrator rights.
#
#   powershell -ExecutionPolicy Bypass -File "$HOME\Downloads\bootstrap.ps1"
#
# Run it again to start the apps after the computer was off. Add -Remove to remove everything, except the folders that apps asked for.
# Without CmdletBinding, PowerShell ignores an option that it does not know.
[CmdletBinding()]
param([switch]$Remove)

$ErrorActionPreference = 'Stop'
# Showing the progress makes downloads much slower in Windows PowerShell.
$ProgressPreference = 'SilentlyContinue'

$base = Join-Path $env:LOCALAPPDATA 'cf-infra'
$folders = Join-Path $base 'folders'
$projects = Join-Path $base 'projects'
$current = Join-Path $base 'current'
$pnpm = Join-Path $base 'pnpm\pnpm.exe'

# For the launcher, and for pnpm, which then keeps everything in our folder.
$env:CF_INFRA_HOME = $base
$env:PNPM_CONFIG_STORE_DIR = Join-Path $base 'store'
$env:PNPM_CONFIG_CACHE_DIR = Join-Path $base 'cache'
$env:PNPM_CONFIG_STATE_DIR = Join-Path $base 'state'

# Everything that -Remove removes. What is in the folders of apps belongs to those apps.
function Get-Removable {
  if (Test-Path -LiteralPath $folders) { Get-ChildItem -Force -LiteralPath $base | Where-Object { $_.Name -ne 'folders' } }
  elseif (Test-Path -LiteralPath $base) { Get-Item -Force -LiteralPath $base }
}

function Start-Launcher([string[]]$Options) {
  $modules = Join-Path (Join-Path $projects ([IO.File]::ReadAllText($current)).Trim()) 'node_modules'
  & (Join-Path $modules '.bin\node.exe') --disable-warning=ExperimentalWarning (Join-Path $modules '@gunesis-game\cf-infra-launcher\launcher\start.mjs') @Options
}

function Install-Pnpm {
  $processor = $env:PROCESSOR_ARCHITECTURE
  if ($env:PROCESSOR_ARCHITEW6432) { $processor = $env:PROCESSOR_ARCHITEW6432 }
  if ($processor -eq 'AMD64') { $system = 'win32-x64'; $expected = '0b8b9573e705d006127853a4cc4f8214d549e112600ad07d0ac2041e2a197adb' }
  elseif ($processor -eq 'ARM64') { $system = 'win32-arm64'; $expected = 'ef9a467d5ef60e5c35cbeb7a940466b5f2f82adb62580d4af88903bb1dfc19fa' }
  else { throw "The apps do not run on this computer, because it has a $processor processor." }
  Write-Host 'Downloading pnpm...'
  $unfinished = Join-Path $base "pnpm.$PID.unfinished"
  New-Item -ItemType Directory -Force -Path $unfinished | Out-Null
  try {
    $archive = Join-Path $unfinished 'pnpm.zip'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/pnpm/pnpm/releases/download/v12.29.0/pnpm-$system.zip" -OutFile $archive
    # Not with Get-FileHash, which Windows PowerShell does not find when it is started from PowerShell 7.
    $content = [IO.File]::OpenRead($archive)
    try { $actual = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($content)).Replace('-', '') } finally { $content.Dispose() }
    if ($actual -ne $expected) { throw 'The download of pnpm is damaged. Run this again.' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, (Join-Path $unfinished 'pnpm'))
    Move-Item -LiteralPath (Join-Path $unfinished 'pnpm') -Destination (Split-Path $pnpm)
  } finally {
    Remove-Item -Recurse -Force -LiteralPath $unfinished
  }
}

# The launcher and its Node.js. The launcher installs the next projects itself, with the apps.
function Install-FirstProject {
  $first = Join-Path $projects 'first'
  New-Item -ItemType Directory -Force -Path $first | Out-Null
  [IO.File]::WriteAllText((Join-Path $first 'package.json'), '@@PROJECT@@')
  [IO.File]::WriteAllBytes((Join-Path $first 'launcher.tgz'), [Convert]::FromBase64String('@@LAUNCHER@@'))
  Push-Location -LiteralPath $first
  try { & $pnpm install --prod --ignore-scripts } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { throw 'The launcher could not be installed.' }
  [IO.File]::WriteAllText($current, 'first')
}

try {
  if ($Remove) {
    if (Test-Path -LiteralPath $current) {
      Start-Launcher '--stop'
      if ($LASTEXITCODE -ne 0) { throw 'The apps were not stopped, so nothing was removed.' }
    }
    for ($try = 1; $rest = @(Get-Removable); $try++) {
      # Windows keeps a program until it has really stopped.
      try { $rest | Remove-Item -Recurse -Force } catch { if ($try -ge 10) { throw }; Start-Sleep -Seconds 1 }
    }
    if (Test-Path -LiteralPath $folders) { Write-Host "Everything is removed, except the folders of the apps, in $folders" }
    else { Write-Host 'Everything is removed.' }
    exit 0
  }
  if (-not (Test-Path -LiteralPath $pnpm)) { Install-Pnpm }
  if (-not (Test-Path -LiteralPath $current)) { Install-FirstProject }
  Start-Launcher
  exit $LASTEXITCODE
} catch {
  Write-Host "This did not work: $_" -ForegroundColor Red
  exit 1
}
