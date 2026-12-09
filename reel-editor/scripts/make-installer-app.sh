#!/bin/bash
# The kit's installer app: an AppleScript launcher that finds its kit folder and runs install.sh in Terminal, signed
# with the Developer ID, notarized by Apple, stapled and checked, then moved into the kit. Keep personalised files
# outside the signed app so the seal stays intact.
#
#   make-installer-app.sh <kit folder>
#
# REEL_NOTARY_PROFILE names the saved `xcrun notarytool store-credentials` profile. Unset means "pingel-notary"
# (except under the test runner, so a test never sends an app to Apple), empty turns the app off, and any other value
# is the profile's name.
# REEL_INSTALLER_CACHE keeps each notarized app by script version, signing identity and app name, so Apple checks one
# version once instead of once per kit (default ~/Library/Caches/com.pingel.reel-installer). A reused copy is checked
# again before it goes into a kit.
#
# Exit 0: the app was added, or there is no Developer ID or the profile is off (the kit ships the Terminal steps).
# A notarized app is cached once it is built, so later kits (the nightly build, while the Mac is locked) reuse it
# without the signing key or the notary sign-in, which macOS hides from background jobs on a locked Mac.
# Exit 1 or 2: the arguments or the kit are wrong. Exit 3: the notary sign-in could not be read, or a build, signing,
# notarizing or checking step failed or timed out. No app was added, and the kit still works with its Terminal steps.
set -Eeuo pipefail
SKIP='No Developer ID on this Mac: kits ship the Terminal steps.'
if [ -n "${NODE_TEST_CONTEXT:-}" ]; then PROFILE="${REEL_NOTARY_PROFILE:-}"; else PROFILE="${REEL_NOTARY_PROFILE-pingel-notary}"; fi
if [ "$#" != 1 ] || [ ! -d "$1" ]; then
  printf 'Usage: make-installer-app.sh <kit folder>\n' >&2
  exit 2
fi
IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Developer ID Application:.*\)".*/\1/p' | head -n 1 || true)"
if [ -z "$IDENTITY" ] || [ -z "$PROFILE" ]; then
  printf '%s\n' "$SKIP"
  exit 0
fi
KIT="$(cd "$1" && pwd)"
NAME='Install Reel Editor'
STUDIO=''
if [ -f "$KIT/Install Reels.command" ]; then NAME='Install Reels'; STUDIO=' --studio'; fi
EXPECTED='bash "$KIT/install.sh" --brand "$KIT/Brand"'
EXPECTED="$EXPECTED$STUDIO"' --release "$KIT/release.json"'
if [ ! -f "$KIT/install.sh" ] || [ ! -f "$KIT/release.json" ] || [ ! -d "$KIT/Brand" ] || ! grep -Fxq "$EXPECTED" "$KIT/$NAME.command"; then
  printf 'The kit setup files do not match its installer.\n' >&2
  exit 1
fi
if [ -e "$KIT/$NAME.app" ]; then
  printf 'An installer app is already in this kit. Use a fresh kit folder.\n' >&2
  exit 1
fi
# Every Apple step gets a time limit. A Keychain prompt nobody answers, or a slow Apple server, must end in exit 3
# (the kit ships its Terminal steps), never a nightly build that waits forever.
# REEL_INSTALLER_TIME_LIMIT (seconds) replaces every limit, for tests.
limit() { local seconds="${REEL_INSTALLER_TIME_LIMIT:-$1}"; shift; /usr/bin/perl -e 'alarm shift; exec @ARGV' "$seconds" "$@"; }
TEMP_PARENT="${TMPDIR:-/tmp}"
WORK="$(mktemp -d "${TEMP_PARENT%/}/reel-installer.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
APP="$WORK/$NAME.app"

# A notarized copy of this same app (same script, identity and name) is reused once it passes every check again.
CACHE_ROOT="${REEL_INSTALLER_CACHE:-$HOME/Library/Caches/com.pingel.reel-installer}"
KEY="$({ cat "$0"; printf '\n%s\n%s\n' "$IDENTITY" "$NAME"; } | shasum -a 256 | cut -d ' ' -f 1)"
CACHED="$CACHE_ROOT/$KEY/$NAME.app"
if [ -d "$CACHED" ]; then
  if /usr/bin/ditto "$CACHED" "$APP" </dev/null \
    && limit 120 codesign --verify --deep --strict "$APP" </dev/null \
    && limit 120 xcrun stapler validate "$APP" </dev/null \
    && limit 120 spctl -a -vv --type execute "$APP" </dev/null; then
    if mv "$APP" "$KIT/$NAME.app"; then
      printf 'Signed installer app added to the kit (reused the notarized copy).\n'
      exit 0
    fi
    rm -rf "$KIT/$NAME.app"
    printf 'The installer app could not be moved into the kit. No app was added.\n' >&2
    exit 3
  fi
  rm -rf "$CACHE_ROOT/$KEY" "$APP" || true
fi

# After a failure or timeout, Apple is left alone for 6 hours: one slow night costs one wait, not one per kit.
FAILED="$CACHE_ROOT/$KEY.failed"
if [ -n "$(find "$FAILED" -mmin -360 2>/dev/null || true)" ]; then
  printf 'Apple failed for this installer app in the last 6 hours. No app was added; the kit ships the Terminal steps.\n' >&2
  exit 3
fi
remember_failure() { mkdir -p "$CACHE_ROOT" 2>/dev/null && : > "$FAILED" 2>/dev/null || true; }
# A new app needs the saved notary sign-in, read only now: a cached app above needs neither it nor the signing key.
# While the Mac is locked (the nightly build) macOS hides both, so that is exit 3 (Terminal steps, reported), never a
# silent skip. Never open a credential prompt or save credentials here.
if ! limit 120 xcrun notarytool history --keychain-profile "$PROFILE" --output-format json </dev/null >/dev/null 2>&1; then
  printf 'The notary sign-in "%s" could not be read (macOS hides it while the Mac is locked). No app was added; the kit ships the Terminal steps.\n' "$PROFILE" >&2
  exit 3
fi

# From here every failed step means no app (exit 3). An ERR trap, not `step || exit 3`: bash turns `set -e` off
# inside anything called that way.
trap 'remember_failure; printf "The installer app could not be signed and notarized. No app was added to the kit.\n" >&2; exit 3' ERR
# Resolve the folder at launch time. macOS may run the app from a temporary folder.
cat > "$WORK/installer.applescript" <<APPLESCRIPT
on run
  set kitPath to do shell script "/usr/bin/dirname " & quoted form of (POSIX path of (path to me))
  try
    do shell script "/bin/test -f " & quoted form of (kitPath & "/install.sh") & " && /bin/test -f " & quoted form of (kitPath & "/release.json") & " && /bin/test -d " & quoted form of (kitPath & "/Brand")
  on error
    set kitPath to POSIX path of (choose folder with prompt "Choose the unzipped Reels kit folder that contains the Install file.")
  end try
  set installCommand to "bash " & quoted form of (kitPath & "/install.sh") & " --brand " & quoted form of (kitPath & "/Brand") & "$STUDIO --release " & quoted form of (kitPath & "/release.json")
  tell application "Terminal"
    activate
    do script installCommand
  end tell
end run
APPLESCRIPT
limit 120 osacompile -o "$APP" "$WORK/installer.applescript" </dev/null
plutil -replace CFBundleIdentifier -string com.pingel.reel-installer "$APP/Contents/Info.plist"
plutil -replace NSAppleEventsUsageDescription -string 'Opens Terminal to install Reels in your account.' "$APP/Contents/Info.plist"
# Hardened apps need permission to send the install command to Terminal.
cat > "$WORK/entitlements.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>com.apple.security.automation.apple-events</key><true/></dict></plist>
PLIST
limit 120 codesign --force --options runtime --timestamp --entitlements "$WORK/entitlements.plist" --sign "$IDENTITY" "$APP" </dev/null
limit 120 codesign --verify --deep --strict "$APP" </dev/null
ditto -c -k --keepParent "$APP" "$WORK/installer.zip"
limit 1320 xcrun notarytool submit "$WORK/installer.zip" --keychain-profile "$PROFILE" --wait --timeout 20m --output-format json </dev/null > "$WORK/notary.json"
if ! grep -Eq '"status"[[:space:]]*:[[:space:]]*"Accepted"' "$WORK/notary.json"; then
  remember_failure
  printf 'Apple did not approve the installer app. No app was added to the kit.\n' >&2
  exit 3
fi
limit 300 xcrun stapler staple "$APP" </dev/null
limit 120 xcrun stapler validate "$APP" </dev/null
limit 120 spctl -a -vv --type execute "$APP" </dev/null
# Keep a copy for the next kits. A cache problem never costs this kit its app.
{ mkdir -p "$CACHE_ROOT" && rm -rf "$CACHE_ROOT/$KEY.tmp.$$" && mkdir "$CACHE_ROOT/$KEY.tmp.$$" \
  && /usr/bin/ditto "$APP" "$CACHE_ROOT/$KEY.tmp.$$/$NAME.app" </dev/null \
  && rm -rf "$CACHE_ROOT/$KEY" && mv "$CACHE_ROOT/$KEY.tmp.$$" "$CACHE_ROOT/$KEY"; } >/dev/null 2>&1 || rm -rf "$CACHE_ROOT/$KEY.tmp.$$" || true
if ! mv "$APP" "$KIT/$NAME.app"; then
  rm -rf "$KIT/$NAME.app"
  printf 'The installer app could not be moved into the kit. No app was added.\n' >&2
  exit 3
fi
trap - ERR
rm -f "$FAILED" || true
printf 'Signed installer app added to the kit.\n'
