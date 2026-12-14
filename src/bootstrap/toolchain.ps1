# Private bootstrap: provision a private pnpm and Node toolchain.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Base)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$version = '12.29.0'
$nodeVersion = '26.15.0'
New-Item -ItemType Directory -Force -Path $Base | Out-Null
$Base = (Resolve-Path -LiteralPath $Base).Path
$processor = $env:PROCESSOR_ARCHITECTURE
if ($env:PROCESSOR_ARCHITEW6432) { $processor = $env:PROCESSOR_ARCHITEW6432 }
switch ($processor) {
  'AMD64' { $platform = 'win32-x64'; $expected = '0b8b9573e705d006127853a4cc4f8214d549e112600ad07d0ac2041e2a197adb' }
  'ARM64' { $platform = 'win32-arm64'; $expected = 'ef9a467d5ef60e5c35cbeb7a940466b5f2f82adb62580d4af88903bb1dfc19fa' }
  default { throw 'Unsupported processor' }
}
$env:PNPM_HOME = Join-Path $Base 'home'
$env:PNPM_CONFIG_GLOBAL_SHIMS = '{"node":true}'
$target = Join-Path $Base "pnpm-$version"
$program = Join-Path $target 'pnpm.exe'
if (-not (Test-Path -LiteralPath $program)) {
  $temp = Join-Path $Base ('.pnpm-' + [Guid]::NewGuid().ToString())
  New-Item -ItemType Directory -Path $temp | Out-Null
  try {
    $archive = Join-Path $temp 'release.zip'
    Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/pnpm/pnpm/releases/download/v$version/pnpm-$platform.zip" -OutFile $archive
    $stream = [IO.File]::OpenRead($archive)
    try { $actual = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($stream)).Replace('-', '') } finally { $stream.Dispose() }
    if ($actual -ne $expected) { throw 'Invalid pnpm archive checksum' }
    $unpacked = Join-Path $temp 'release'
    # Windows PowerShell 5.1 supports the two-argument .NET Framework overload.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $unpacked)
    if ((& (Join-Path $unpacked 'pnpm.exe') --version) -ne $version -or $LASTEXITCODE -ne 0) { throw 'Invalid pnpm version' }
    Move-Item -LiteralPath $unpacked -Destination $target
  } finally { Remove-Item -Recurse -Force -LiteralPath $temp }
}
if ((& $program --version) -ne $version -or $LASTEXITCODE -ne 0) { throw 'Invalid pnpm version' }
New-Item -ItemType Directory -Force -Path $env:PNPM_HOME | Out-Null
$node = Join-Path $env:PNPM_HOME 'bin/node.exe'
$oldPath = $env:Path
$env:Path = (Join-Path $env:PNPM_HOME "bin") + ";" + $oldPath
Push-Location -LiteralPath $Base
try {
  if (-not (Test-Path -LiteralPath $node) -or (& $node --version) -ne "v$nodeVersion") {
    & $program runtime set node $nodeVersion -g
    if ($LASTEXITCODE -ne 0) { throw 'Node installation failed' }
  }
  if ((& $node --version) -ne "v$nodeVersion" -or $LASTEXITCODE -ne 0) { throw 'Invalid Node version' }
} finally { $env:Path = $oldPath; Pop-Location }
