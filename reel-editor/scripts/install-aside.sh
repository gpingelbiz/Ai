#!/bin/bash
# Adds the Aside browser app and its command line tool, checked before anything is copied into place.
#
#   install-aside.sh [--app-only|--cli-only]
#
# Prints:  RESULT app=<present|installed|failed:reason>   RESULT cli=<present|installed|foreign|failed:reason>
# Exits 0 only when each part it was asked for is present or installed.
#
# The app comes from the release link in Homebrew's public cask list, and only when its sha256 matches. The
# command line tool comes from Aside's own release folder. Both must carry Aside's developer signature
# (team 8CPD4K4TBB) before they are copied. Nothing is ever replaced: an existing Aside is left alone.
set -u

TEAM="8CPD4K4TBB"
APP_ID="at.studio.AsideBrowser"
CLI_ID="at.studio.AsideBrowser.cli"
CASK_URL="https://formulae.brew.sh/api/cask/aside.json"
CLI_LATEST="https://releases.aside.com/cli/AsideCLI-darwin-arm64-latest.json"
CLI_BASE="https://releases.aside.com/cli"
APPS_DIRS="${REEL_ASIDE_APPS_DIRS:-/Applications:$HOME/Applications}"
CLI_HOME="$HOME/.aside/cli"
CLI_LINK="$HOME/.local/bin/aside"

WANT_APP=1; WANT_CLI=1
case "${1:-}" in
  --app-only) WANT_CLI=0 ;;
  --cli-only) WANT_APP=0 ;;
  "") ;;
  *) echo "usage: install-aside.sh [--app-only|--cli-only]" >&2; exit 2 ;;
esac

TMP="$(mktemp -d "${TMPDIR:-/tmp}/reel-aside.XXXXXX")" || { echo "RESULT app=failed:no-temp-folder"; exit 1; }
MNT=""
cleanup() {
  if [ -n "$MNT" ]; then hdiutil detach "$MNT" -quiet >/dev/null 2>&1 || hdiutil detach "$MNT" -force -quiet >/dev/null 2>&1 || true; fi
  rm -rf "$TMP"
}
trap cleanup EXIT

# signed_by <bundle> <identifier>: the bundle is intact and carries Aside's team and the expected identifier.
signed_by() {
  local info
  codesign --verify --deep --strict "$1" >/dev/null 2>&1 || return 1
  info="$(codesign -dv --verbose=2 "$1" 2>&1)" || return 1
  printf '%s\n' "$info" | grep -qxF "TeamIdentifier=$TEAM" || return 1
  printf '%s\n' "$info" | grep -qxF "Identifier=$2" || return 1
  return 0
}

# place <bundle> <destination>: copy next to the destination under a temporary name, then rename it into place only
# while nothing is there. rename() onto a folder that has anything in it fails, so nothing is ever replaced or merged.
# Returns 0 placed, 3 something is already there, 1 failed.
place() {
  local src="$1" dest="$2" tmp
  tmp="$(dirname "$dest")/.$(basename "$dest").reel-$$"
  rm -rf "$tmp"
  ditto "$src" "$tmp" >/dev/null 2>&1 || { rm -rf "$tmp"; return 1; }
  if [ -e "$dest" ] || [ -L "$dest" ]; then rm -rf "$tmp"; return 3; fi
  perl -e 'rename($ARGV[0], $ARGV[1]) or exit 1' "$tmp" "$dest" 2>/dev/null || { rm -rf "$tmp"; [ -e "$dest" ] && return 3; return 1; }
  return 0
}

APP_RESULT="skipped"; CLI_RESULT="skipped"

install_app() {
  local dir found="" target="" cask url sha have dmg app rc
  local -a DIRS
  IFS=: read -r -a DIRS <<< "$APPS_DIRS"
  for dir in "${DIRS[@]}"; do [ -d "$dir/Aside.app" ] && { found="$dir/Aside.app"; break; }; done
  if [ -n "$found" ]; then APP_RESULT="present"; return 0; fi

  [ "$(uname -m)" = arm64 ] || { APP_RESULT="failed:needs-apple-silicon"; return 1; }
  cask="$TMP/cask.json"
  curl -fsSL --max-time 60 "$CASK_URL" -o "$cask" >/dev/null 2>&1 || { APP_RESULT="failed:no-network"; return 1; }
  url="$(plutil -extract url raw -o - "$cask" 2>/dev/null)" || url=""
  sha="$(plutil -extract sha256 raw -o - "$cask" 2>/dev/null)" || sha=""
  [[ "$url" =~ ^https://releases\.aside\.com/dev-updater/Aside-[0-9.]+-arm64\.dmg$ ]] || { APP_RESULT="failed:unexpected-download-address"; return 1; }
  [[ "$sha" =~ ^[0-9a-fA-F]{64}$ ]] || { APP_RESULT="failed:no-checksum"; return 1; }
  sha="$(printf '%s' "$sha" | tr 'A-F' 'a-f')"

  dmg="$TMP/Aside.dmg"
  curl -fL --retry 2 --max-time 1500 -sS "$url" -o "$dmg" >/dev/null 2>&1 || { APP_RESULT="failed:download"; return 1; }
  have="$(shasum -a 256 "$dmg" 2>/dev/null | awk '{print $1}')"
  [ "$have" = "$sha" ] || { APP_RESULT="failed:checksum-mismatch"; return 1; }

  mkdir -p "$TMP/mnt"
  hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$TMP/mnt" "$dmg" </dev/null >/dev/null 2>&1 || { APP_RESULT="failed:open-image"; return 1; }
  MNT="$TMP/mnt"
  app="$MNT/Aside.app"
  { [ -d "$app" ] && [ ! -L "$app" ]; } || { APP_RESULT="failed:app-not-in-image"; return 1; }
  signed_by "$app" "$APP_ID" || { APP_RESULT="failed:signature"; return 1; }
  spctl -a -t exec "$app" >/dev/null 2>&1 || { APP_RESULT="failed:not-accepted-by-macos"; return 1; }

  # Check again right before copying, then use the first folder this person can write to.
  for dir in "${DIRS[@]}"; do
    [ -d "$dir/Aside.app" ] && { APP_RESULT="present"; return 0; }
  done
  for dir in "${DIRS[@]}"; do
    [ -d "$dir" ] || mkdir -p "$dir" 2>/dev/null
    if [ -d "$dir" ] && [ -w "$dir" ]; then target="$dir"; break; fi
  done
  [ -n "$target" ] || { APP_RESULT="failed:no-writable-applications-folder"; return 1; }
  place "$app" "$target/Aside.app"; rc=$?
  [ "$rc" != 3 ] || { APP_RESULT="present"; return 0; }
  [ "$rc" = 0 ] || { APP_RESULT="failed:copy"; return 1; }
  signed_by "$target/Aside.app" "$APP_ID" || { APP_RESULT="failed:signature-after-copy"; return 1; }
  APP_RESULT="installed"
  return 0
}

# app_of <path>: the .app bundle a path points into, after following links.
app_of() {
  local real
  real="$(perl -MCwd=realpath -e 'my $p = realpath(shift); print $p if defined $p' "$1" 2>/dev/null)" || return 1
  case "$real" in *.app/*) printf '%s' "${real%%.app/*}.app" ;; *) return 1 ;; esac
}

link_cli() {
  # Only link when nothing is there; an existing link or file is never replaced.
  mkdir -p "$(dirname "$CLI_LINK")"
  if [ -e "$CLI_LINK" ] || [ -L "$CLI_LINK" ]; then return 0; fi
  ln -s "$CLI_HOME/Aside CLI.app/Contents/MacOS/aside" "$CLI_LINK"
}

install_cli() {
  local bundle version zip x rc have_app="$CLI_HOME/Aside CLI.app"
  if [ -e "$CLI_LINK" ] || [ -L "$CLI_LINK" ]; then
    bundle="$(app_of "$CLI_LINK")" || bundle=""
    if [ -n "$bundle" ] && signed_by "$bundle" "$CLI_ID"; then CLI_RESULT="present"; return 0; fi
    CLI_RESULT="foreign"; return 1
  fi
  if [ -d "$have_app" ]; then
    signed_by "$have_app" "$CLI_ID" || { CLI_RESULT="foreign"; return 1; }
    link_cli || { CLI_RESULT="failed:link"; return 1; }
    CLI_RESULT="installed"; return 0
  fi

  [ "$(uname -m)" = arm64 ] || { CLI_RESULT="failed:needs-apple-silicon"; return 1; }
  curl -fsSL --max-time 60 "$CLI_LATEST" -o "$TMP/cli-latest.json" >/dev/null 2>&1 || { CLI_RESULT="failed:no-network"; return 1; }
  version="$(plutil -extract version raw -o - "$TMP/cli-latest.json" 2>/dev/null)" || version=""
  [[ "$version" =~ ^[0-9][0-9.]*$ ]] || { CLI_RESULT="failed:unexpected-version"; return 1; }
  zip="$TMP/AsideCLI.zip"
  curl -fL --retry 2 --max-time 600 -sS "$CLI_BASE/AsideCLI-darwin-arm64-$version.zip" -o "$zip" >/dev/null 2>&1 || { CLI_RESULT="failed:download"; return 1; }
  x="$TMP/cli"; mkdir -p "$x"
  ditto -x -k "$zip" "$x" >/dev/null 2>&1 || { CLI_RESULT="failed:unzip"; return 1; }
  bundle="$x/Aside CLI.app"
  [ -d "$bundle" ] || bundle="$(find "$x" -maxdepth 2 -name '*.app' -type d -print 2>/dev/null | sed -n '1p')"
  { [ -n "$bundle" ] && [ -d "$bundle" ] && [ ! -L "$bundle" ]; } || { CLI_RESULT="failed:cli-not-in-download"; return 1; }
  signed_by "$bundle" "$CLI_ID" || { CLI_RESULT="failed:signature"; return 1; }
  spctl -a -t exec "$bundle" >/dev/null 2>&1 || { CLI_RESULT="failed:not-accepted-by-macos"; return 1; }
  mkdir -p "$CLI_HOME"
  place "$bundle" "$have_app"; rc=$?
  [ "$rc" != 3 ] || { CLI_RESULT="foreign"; return 1; }
  [ "$rc" = 0 ] || { CLI_RESULT="failed:copy"; return 1; }
  signed_by "$have_app" "$CLI_ID" || { rm -rf "$have_app"; CLI_RESULT="failed:signature-after-copy"; return 1; }
  link_cli || { CLI_RESULT="failed:link"; return 1; }
  "$CLI_LINK" --version >/dev/null 2>&1 || { CLI_RESULT="failed:does-not-start"; return 1; }
  CLI_RESULT="installed"
  return 0
}

STATUS=0
if [ "$WANT_APP" = 1 ]; then
  install_app || STATUS=1
  echo "RESULT app=$APP_RESULT"
fi
if [ "$WANT_CLI" = 1 ]; then
  install_cli || STATUS=1
  echo "RESULT cli=$CLI_RESULT"
fi
exit "$STATUS"
