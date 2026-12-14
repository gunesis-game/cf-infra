[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$homeDir = Join-Path $env:LOCALAPPDATA 'cf-infra'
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
  & (Join-Path $temp 'toolchain.ps1') -Base (Join-Path $homeDir 'toolchain')
  $env:PNPM_HOME = Join-Path $homeDir 'toolchain/home'
  & (Join-Path $env:PNPM_HOME 'bin/node.exe') (Join-Path $temp 'start.mjs') $homeDir (Join-Path $homeDir 'toolchain/pnpm-12.29.0/pnpm.exe') (Join-Path $temp 'launcher.tgz') '@@NATIVE_HASH@@' '@@NATIVE_VERSION@@'
  if ($LASTEXITCODE -ne 0) { throw 'Native launcher failed' }
} finally { Pop-Location; Remove-Item -Recurse -Force -LiteralPath $temp }
