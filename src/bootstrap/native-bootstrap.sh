#!/bin/sh
set -eu
umask 077
home="${XDG_DATA_HOME:-$HOME/.local/share}/cf-infra"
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
sh "$temp/toolchain.sh" "$home/toolchain"
export PNPM_HOME="$home/toolchain/home"
"$PNPM_HOME/bin/node" "$temp/start.mjs" "$home" "$home/toolchain/pnpm-12.29.0/pnpm" "$temp/launcher.tgz" '@@NATIVE_HASH@@' '@@NATIVE_VERSION@@'
