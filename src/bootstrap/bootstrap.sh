#!/bin/sh
# Installs and starts the apps, for this user only. Needs no administrator rights.
#
#   sh ~/Downloads/bootstrap.sh
#
# Run it again to start the apps after the computer was off. Add --remove to remove everything, except the folders that apps asked for.
set -eu
umask 077

folder="${XDG_DATA_HOME:-$HOME/.local/share}/cf-infra"
pnpm="$folder/pnpm/pnpm"
project="$folder/project"
node="$project/node_modules/.bin/node"
start="$project/node_modules/@gunesis-game/cf-infra-launcher/launcher/start.mjs"

# For the launcher, and for pnpm, which then keeps everything in our folder.
export CF_INFRA_HOME="$folder"
export PNPM_CONFIG_STORE_DIR="$folder/store"
export PNPM_CONFIG_CACHE_DIR="$folder/cache"
export PNPM_CONFIG_STATE_DIR="$folder/state"

fail() {
  echo "This did not work: $1" >&2
  exit 1
}

has_launcher() { [ -e "$node" ] && [ -e "$start" ]; }

start_launcher() { "$node" --disable-warning=ExperimentalWarning "$start" "$@"; }

install_pnpm() {
  [ "$(uname -s)" = Linux ] || fail "the apps do not run on $(uname -s)."
  case "$(uname -m)" in
    x86_64) system=linux-x64 expected=a53b536f534d100d1b1d7e7409495910bd52b2014a73156ae1dd463db8b61eaf ;;
    aarch64) system=linux-arm64 expected=62da1af9a1f23233c9871b5501cfc5ba380d985f9e584018871314d7359780e2 ;;
    *) fail "the apps do not run on this computer, because it has a $(uname -m) processor." ;;
  esac
  url="https://github.com/pnpm/pnpm/releases/download/v12.29.0/pnpm-$system.tar.gz"
  mkdir -p "$folder"
  unfinished="$(mktemp -d "$folder/unfinished-XXXXXX")"
  trap 'rm -rf "$unfinished"' EXIT
  echo 'Downloading pnpm...'
  if command -v curl >/dev/null; then curl -fsSL -o "$unfinished/archive" "$url" || fail 'pnpm could not be downloaded.'
  elif command -v wget >/dev/null; then wget -qO "$unfinished/archive" "$url" || fail 'pnpm could not be downloaded.'
  else fail 'curl or wget is needed to download pnpm.'; fi
  [ "$(sha256sum "$unfinished/archive" | cut -d ' ' -f 1)" = "$expected" ] || fail 'the download of pnpm is damaged. Run this again.'
  mkdir "$unfinished/pnpm"
  tar -xzf "$unfinished/archive" -C "$unfinished/pnpm"
  mv "$unfinished/pnpm" "$folder/pnpm"
  rm -rf "$unfinished"
  trap - EXIT
}

# The launcher and its Node.js. The launcher then updates the project itself, with the apps.
install_first_project() {
  # What is left if the computer stopped during an update.
  rm -rf "$project"
  mkdir -p "$project"
  cat > "$project/package.json" <<'PROJECT'
@@PROJECT@@
PROJECT
  base64 -d > "$project/launcher.tgz" <<'LAUNCHER'
@@LAUNCHER@@
LAUNCHER
  (cd "$project" && "$pnpm" install --prod --ignore-scripts) || fail 'the launcher could not be installed.'
}

if [ "${1:-}" = --remove ]; then
  if has_launcher; then start_launcher --stop || fail 'the apps were not stopped, so nothing was removed.'; fi
  # What is in the folders of apps belongs to those apps.
  if [ -d "$folder/folders" ]; then
    find "$folder" -mindepth 1 -maxdepth 1 ! -name folders -exec rm -rf {} +
    echo "Everything is removed, except the folders of the apps, in $folder/folders"
  else
    rm -rf "$folder"
    echo 'Everything is removed.'
  fi
  exit 0
fi
[ $# = 0 ] || fail "\"$1\" is not an option. There is only --remove."

[ -x "$pnpm" ] || install_pnpm
has_launcher || install_first_project
start_launcher
