# Installs and starts the apps, for this user only. Needs no administrator rights.
#
#   powershell -ExecutionPolicy Bypass -File "$HOME\Downloads\bootstrap.ps1"
#
# Run it again to start the apps after the computer was off. Add -Remove to remove everything, except the folders that apps asked for.
# -RelayHost makes this the one computer that the relay sends the requests for data to.
# Without CmdletBinding, PowerShell ignores an option that it does not know.
[CmdletBinding()]
param([switch]$Remove, [switch]$RelayHost)

$ErrorActionPreference = 'Stop'
# Showing the progress makes downloads much slower in Windows PowerShell.
$ProgressPreference = 'SilentlyContinue'

$base = Join-Path $env:LOCALAPPDATA 'cf-infra'
$nodes = Join-Path $base 'node'
$current = Join-Path $nodes 'current'
$folders = Join-Path $base 'folders'
$launcher = Join-Path $base 'launcher.mjs'

# Returns the path of a Node.js that was installed here and works.
function Find-OwnNode {
  if (-not (Test-Path -LiteralPath $current)) { return $null }
  $version = ([IO.File]::ReadAllText($current)).Trim()
  $program = Join-Path (Join-Path $nodes $version) 'node.exe'
  if (-not (Test-Path -LiteralPath $program)) { return $null }
  try { if ((& $program --version) -eq "v$version") { return $program } } catch { }
  return $null
}

# Everything that -Remove removes. What is in the folders of apps belongs to those apps.
function Get-Removable {
  if (Test-Path -LiteralPath $folders) { Get-ChildItem -Force -LiteralPath $base | Where-Object { $_.Name -ne 'folders' } }
  elseif (Test-Path -LiteralPath $base) { Get-Item -Force -LiteralPath $base }
}

function Install-OwnNode {
  $version = '@@NODE_VERSION@@'
  $processor = $env:PROCESSOR_ARCHITECTURE
  if ($env:PROCESSOR_ARCHITEW6432) { $processor = $env:PROCESSOR_ARCHITEW6432 }
  if ($processor -eq 'AMD64') { $system = 'win-x64'; $expected = '@@SHA256_WIN_X64@@' }
  elseif ($processor -eq 'ARM64') { $system = 'win-arm64'; $expected = '@@SHA256_WIN_ARM64@@' }
  else { throw "The apps do not run on this computer, because it has a $processor processor." }

  Write-Host "Downloading Node.js $version (about 100 MB)..."
  $target = Join-Path $nodes $version
  New-Item -ItemType Directory -Force -Path $target | Out-Null
  $unfinished = Join-Path $target "node.$PID.unfinished"
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v$version/$system/node.exe" -OutFile $unfinished
    # Not with Get-FileHash, which Windows PowerShell does not find when it is started from PowerShell 7.
    $content = [IO.File]::OpenRead($unfinished)
    try { $actual = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($content)).Replace('-', '') } finally { $content.Dispose() }
    if ($actual -ne $expected) { throw 'The download of Node.js is damaged. Run this again.' }
    $program = Join-Path $target 'node.exe'
    Move-Item -Force -LiteralPath $unfinished -Destination $program
  } finally {
    if (Test-Path -LiteralPath $unfinished) { Remove-Item -Force -LiteralPath $unfinished }
  }
  [IO.File]::WriteAllText($current, $version)
  return $program
}

try {
  $node = Find-OwnNode
  if ($Remove) {
    if ($node -and (Test-Path -LiteralPath $launcher)) { & $node $launcher --stop }
    for ($try = 1; $rest = @(Get-Removable); $try++) {
      # Windows keeps a program until it has really stopped.
      try { $rest | Remove-Item -Recurse -Force } catch { if ($try -ge 10) { throw }; Start-Sleep -Seconds 1 }
    }
    if (Test-Path -LiteralPath $folders) { Write-Host "Everything is removed, except the folders of the apps, in $folders" }
    else { Write-Host 'Everything is removed.' }
    exit 0
  }
  if (-not $node) { $node = Install-OwnNode }
  # The launcher updates itself, so one that is there is never older than the one in this script.
  if (-not (Test-Path -LiteralPath $launcher)) {
    $unfinished = "$launcher.$PID.unfinished"
    [IO.File]::WriteAllBytes($unfinished, [Convert]::FromBase64String('@@LAUNCHER@@'))
    Move-Item -Force -LiteralPath $unfinished -Destination $launcher
  }
  $options = @()
  if ($RelayHost) { $options += '--relay-host' }
  & $node $launcher @options
  exit $LASTEXITCODE
} catch {
  Write-Host "This did not work: $_" -ForegroundColor Red
  exit 1
}
