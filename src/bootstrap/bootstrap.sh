#!/bin/sh
# Installs and starts the apps, for this user only. Needs no administrator rights.
#
#   sh ~/Downloads/bootstrap.sh
#
# Run it again to start the apps after the computer was off. Add --remove to remove everything.
# --folder app/name=path puts a folder that an app asks for somewhere else, such as on another disk.
# --relay-host makes this the one computer that the relay sends the requests for data to.
set -eu
umask 077

folder="${XDG_DATA_HOME:-$HOME/.local/share}/cf-infra"
launcher="$folder/launcher.mjs"
node=''

fail() {
  echo "This did not work: $1" >&2
  exit 1
}

# Sets $node if a Node.js was installed here and works.
find_node() {
  node=''
  [ -f "$folder/node/current" ] || return 0
  version="$(cat "$folder/node/current")"
  if [ "$("$folder/node/$version/node" --version 2>/dev/null)" = "v$version" ]; then node="$folder/node/$version/node"; fi
}

install_node() {
  version='@@NODE_VERSION@@'
  [ "$(uname -s)" = Linux ] || fail "the apps do not run on $(uname -s)."
  case "$(uname -m)" in
    x86_64) system=linux-x64 expected=@@SHA256_LINUX_X64@@ ;;
    aarch64) system=linux-arm64 expected=@@SHA256_LINUX_ARM64@@ ;;
    *) fail "the apps do not run on this computer, because it has a $(uname -m) processor." ;;
  esac
  archive="node-v$version-$system"
  url="https://nodejs.org/dist/v$version/$archive.tar.gz"
  mkdir -p "$folder/node"
  unfinished="$(mktemp -d "$folder/node/unfinished-XXXXXX")"
  trap 'rm -rf "$unfinished"' EXIT
  echo "Downloading Node.js $version (about 60 MB)..."
  if command -v curl >/dev/null; then curl -fsSL -o "$unfinished/archive" "$url" || fail 'Node.js could not be downloaded.'
  elif command -v wget >/dev/null; then wget -qO "$unfinished/archive" "$url" || fail 'Node.js could not be downloaded.'
  else fail 'curl or wget is needed to download Node.js.'; fi
  [ "$(sha256sum "$unfinished/archive" | cut -d ' ' -f 1)" = "$expected" ] || fail 'the download of Node.js is damaged. Run this again.'
  tar -xzf "$unfinished/archive" -C "$unfinished" "$archive/bin/node"
  mkdir -p "$folder/node/$version"
  mv -f "$unfinished/$archive/bin/node" "$folder/node/$version/node"
  printf '%s' "$version" > "$folder/node/current"
  rm -rf "$unfinished"
  trap - EXIT
  find_node
  [ -n "$node" ] || fail 'Node.js does not run on this version of Linux.'
}

find_node
if [ "${1:-}" = --remove ]; then
  if [ -n "$node" ] && [ -f "$launcher" ]; then "$node" "$launcher" --stop; fi
  rm -rf "$folder"
  if [ -d "$folder-data" ]; then echo "Everything is removed, except the data of the apps in $folder-data"; else echo 'Everything is removed.'; fi
  exit 0
fi
expected=option
for option in "$@"; do
  case "$expected $option" in
    'option --relay-host') ;;
    'option --folder') expected=folder ;;
    'option '*) fail "\"$option\" is not an option. There are only --remove, --folder and --relay-host." ;;
    *) expected=option ;;
  esac
done
[ "$expected" = option ] || fail 'after --folder comes app/name=path.'

[ -n "$node" ] || install_node
# The launcher updates itself, so one that is there is never older than the one in this script.
if [ ! -f "$launcher" ]; then
  base64 -d > "$launcher.$$.unfinished" <<'LAUNCHER'
@@LAUNCHER@@
LAUNCHER
  mv -f "$launcher.$$.unfinished" "$launcher"
fi
exec "$node" "$launcher" "$@"
