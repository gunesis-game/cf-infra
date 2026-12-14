#!/bin/sh
set -eu
umask 077
home="${XDG_DATA_HOME:-$HOME/.local/share}/cf-infra"
if [ "$#" -gt 1 ] || { [ "$#" = 1 ] && [ "$1" != --remove ]; }; then
  echo 'Only --remove is supported' >&2
  exit 1
fi
[ ! -L "$home" ] || exit 1
if [ "${1:-}" = --remove ] && [ ! -d "$home" ]; then exit 0; fi
mkdir -p "$home"
home="$(cd "$home" && pwd)"
temp="$(mktemp -d "$home/.bootstrap-XXXXXX")"
trap 'rm -rf "$temp"' EXIT
base64 -d > "$temp/toolchain.sh" <<'TOOLCHAIN'
@@TOOLCHAIN_SH@@
TOOLCHAIN
base64 -d > "$temp/start.mjs" <<'START'
@@NATIVE_START@@
START
base64 -d > "$temp/native-selection.ts" <<'START'
@@native_selection@@
START
base64 -d > "$temp/launcher-installation.ts" <<'START'
@@launcher_installation@@
START
base64 -d > "$temp/home-folder.ts" <<'START'
@@home_folder@@
START
base64 -d > "$temp/launcher.tgz" <<'ARCHIVE'
@@NATIVE_ARCHIVE@@
ARCHIVE
cd "$home"
export PNPM_HOME="$home/toolchain/home"
if [ "${1:-}" = --remove ]; then
  if [ -f "$home/native-launcher.json" ]; then
    "$PNPM_HOME/bin/node" "$temp/start.mjs" "$home" "$home/toolchain/pnpm-12.29.0/pnpm" "$temp/launcher.tgz" '@@NATIVE_HASH@@' '@@NATIVE_VERSION@@' --remove
  fi
  cd ..
  # Preserve the app data and any previous page installation.
  rm -rf "$home/toolchain" "$home/native-launchers" "$home/pnpm-apps" "$home/native-launcher.json"
  rm -f "$home/registry-sign-in.json" "$home/sign-in.json"
  if [ ! -f "$home/launcher.mjs" ]; then rm -rf "$home/computer.json" "$home/logs" "$home/launcher.sock"; fi
  rm -rf "$temp"
  trap - EXIT
  rmdir "$home" 2>/dev/null || :
  exit 0
fi
sh "$temp/toolchain.sh" "$home/toolchain"
"$PNPM_HOME/bin/node" "$temp/start.mjs" "$home" "$home/toolchain/pnpm-12.29.0/pnpm" "$temp/launcher.tgz" '@@NATIVE_HASH@@' '@@NATIVE_VERSION@@'
