#!/bin/sh
# Private bootstrap: provision the toolchain inside cf-infra, never modify shell profiles.
set -eu
umask 077
base="${1:?toolchain directory required}"
mkdir -p "$base"
base="$(cd "$base" && pwd)"
version=12.29.0
node_version=26.15.0
case "$(uname -s):$(uname -m)" in
  Linux:x86_64) platform=linux-x64; expected=a53b536f534d100d1b1d7e7409495910bd52b2014a73156ae1dd463db8b61eaf ;;
  Linux:aarch64) platform=linux-arm64; expected=62da1af9a1f23233c9871b5501cfc5ba380d985f9e584018871314d7359780e2 ;;
  *) echo "Unsupported system" >&2; exit 1 ;;
esac
export PNPM_HOME="$base/home"
export PNPM_CONFIG_GLOBAL_SHIMS='{"node":true}'
program="$base/pnpm-$version/pnpm"
if [ ! -x "$program" ]; then
  temp="$(mktemp -d "$base/.pnpm-XXXXXX")"
  trap 'rm -rf "$temp"' EXIT
  url="https://github.com/pnpm/pnpm/releases/download/v$version/pnpm-$platform.tar.gz"
  curl -fsSL --retry 2 -o "$temp/archive" "$url"
  [ "$(sha256sum "$temp/archive" | cut -d ' ' -f 1)" = "$expected" ] || { echo 'Invalid pnpm archive checksum' >&2; exit 1; }
  mkdir "$temp/release"
  tar -xzf "$temp/archive" -C "$temp/release"
  chmod +x "$temp/release/pnpm"
  [ "$("$temp/release/pnpm" --version)" = "$version" ]
  mv "$temp/release" "$base/pnpm-$version"
fi
[ "$("$program" --version)" = "$version" ]
mkdir -p "$PNPM_HOME"
cd "$base"
export PATH="$PNPM_HOME/bin:$PATH"
node="$PNPM_HOME/bin/node"
if [ ! -x "$node" ] || [ "$("$node" --version)" != "v$node_version" ]; then
  "$program" runtime set node "$node_version" -g
fi
[ "$("$node" --version)" = "v$node_version" ]
