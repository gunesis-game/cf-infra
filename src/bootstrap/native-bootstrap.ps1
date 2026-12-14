[CmdletBinding()]
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$homeDir = Join-Path $env:LOCALAPPDATA 'cf-infra'
if ($Remove -and !(Test-Path -LiteralPath $homeDir)) { return }
if ((Test-Path -LiteralPath $homeDir) -and ((Get-Item -Force -LiteralPath $homeDir).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected launcher home link' }
New-Item -ItemType Directory -Force -Path $homeDir | Out-Null
$temp = Join-Path $homeDir ('.bootstrap-' + [Guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $temp | Out-Null
Push-Location -LiteralPath $homeDir
try {
  [IO.File]::WriteAllBytes((Join-Path $temp 'toolchain.ps1'), [Convert]::FromBase64String('@@TOOLCHAIN_PS1@@'))
  [IO.File]::WriteAllBytes((Join-Path $temp 'start.mjs'), [Convert]::FromBase64String('@@NATIVE_START@@'))
  [IO.File]::WriteAllBytes((Join-Path $temp 'native-selection.ts'), [Convert]::FromBase64String('@@native_selection@@'))
  [IO.File]::WriteAllBytes((Join-Path $temp 'launcher-installation.ts'), [Convert]::FromBase64String('@@launcher_installation@@'))
  [IO.File]::WriteAllBytes((Join-Path $temp 'home-folder.ts'), [Convert]::FromBase64String('@@home_folder@@'))
  [IO.File]::WriteAllBytes((Join-Path $temp 'launcher.tgz'), [Convert]::FromBase64String('@@NATIVE_ARCHIVE@@'))
  $env:PNPM_HOME = Join-Path $homeDir 'toolchain/home'
  if ($Remove) {
    if (Test-Path -LiteralPath (Join-Path $homeDir 'native-launcher.json')) {
      & (Join-Path $env:PNPM_HOME 'bin/node.exe') (Join-Path $temp 'start.mjs') $homeDir (Join-Path $homeDir 'toolchain/pnpm-12.29.0/pnpm.exe') (Join-Path $temp 'launcher.tgz') '@@NATIVE_HASH@@' '@@NATIVE_VERSION@@' '--remove'
      if ($LASTEXITCODE -ne 0) { throw 'Could not stop launcher' }
    }
    $items = @('toolchain','native-launchers','pnpm-apps','native-launcher.json','registry-sign-in.json','sign-in.json')
    if (!(Test-Path -LiteralPath (Join-Path $homeDir 'launcher.mjs'))) { $items += @('computer.json','logs') }
    foreach ($name in $items) {
      $path = Join-Path $homeDir $name
      if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
    }
  } else {
    & (Join-Path $temp 'toolchain.ps1') -Base (Join-Path $homeDir 'toolchain')
    & (Join-Path $env:PNPM_HOME 'bin/node.exe') (Join-Path $temp 'start.mjs') $homeDir (Join-Path $homeDir 'toolchain/pnpm-12.29.0/pnpm.exe') (Join-Path $temp 'launcher.tgz') '@@NATIVE_HASH@@' '@@NATIVE_VERSION@@'
    if ($LASTEXITCODE -ne 0) { throw 'Native launcher failed' }
  }
} finally { Pop-Location; Remove-Item -Recurse -Force -LiteralPath $temp }
if ($Remove -and !(Get-ChildItem -LiteralPath $homeDir -Force)) { Remove-Item -LiteralPath $homeDir }
