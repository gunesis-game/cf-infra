[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$homeDir = Join-Path $env:LOCALAPPDATA 'cf-infra'
New-Item -ItemType Directory -Force -Path $homeDir | Out-Null
$temp = Join-Path $homeDir ('.bootstrap-' + [Guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $temp | Out-Null
try {
  [IO.File]::WriteAllBytes((Join-Path $temp 'toolchain.ps1'), [Convert]::FromBase64String('@@TOOLCHAIN_PS1@@'))
  [IO.File]::WriteAllBytes((Join-Path $temp 'start.mjs'), [Convert]::FromBase64String('@@NATIVE_START@@'))
  [IO.File]::WriteAllBytes((Join-Path $temp 'launcher.tgz'), [Convert]::FromBase64String('@@NATIVE_ARCHIVE@@'))
  & (Join-Path $temp 'toolchain.ps1') -Base (Join-Path $homeDir 'toolchain')
  $env:PNPM_HOME = Join-Path $homeDir 'toolchain/home'
  & (Join-Path $env:PNPM_HOME 'bin/node.exe') (Join-Path $temp 'start.mjs') $homeDir (Join-Path $homeDir 'toolchain/pnpm-12.29.0/pnpm.exe') (Join-Path $temp 'launcher.tgz') '@@NATIVE_HASH@@'
  if ($LASTEXITCODE -ne 0) { throw 'Native launcher failed' }
} finally { Remove-Item -Recurse -Force -LiteralPath $temp }
