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
# REEL_INSTALLER_CACHE keeps each notarized app by what goes into it (the AppleScript, the entitlements, the Info.plist
# values, the signing flags, the signing identity and the app name), so Apple checks one version once instead of once
# per kit, and editing this script's other lines never costs a new Apple check (default
# ~/Library/Caches/com.pingel.reel-installer). A reused copy is checked again before it goes into a kit.
#
# Apple is asked in two steps, so a slow Apple never holds a build. A new app is sent without waiting; the send is
# remembered in <cache>/<key>.pending/pending.json (that folder is also the lock against two runs sending the same
# app). Every run first asks Apple about a remembered send: approved means the app is stapled, cached and shipped in
# that same run; still working means exit 3 and the kit ships the Terminal steps; a send older than 48 hours is
# dropped and sent again. When Apple cannot be asked (a locked Mac), stapling a copy is tried, because it needs no
# Keychain: an approved app can still be promoted. A failed or rejected send is left alone for 6 hours, and Apple's
# log for a rejection is kept in <cache>/<key>.failed.log.json.
#
# Exit 0: the app was added, or there is no Developer ID or the profile is off (the kit ships the Terminal steps).
# A notarized app is cached once it is approved, so later kits (the nightly build, while the Mac is locked) reuse it
# without the signing key or the notary sign-in, which macOS hides from background jobs on a locked Mac.
# Exit 1 or 2: the arguments or the kit are wrong. Exit 3: the notary sign-in could not be read, Apple is still
# working on the app (waiting) or another run is sending it, or a build, signing, notarizing or checking step failed
# or timed out. No app was added, and the kit still works with its Terminal steps.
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
APP="$WORK/$NAME.app"
OWN_PENDING=0
cleanup() {
  rm -rf "$WORK"
  if [ "$OWN_PENDING" = 1 ] && [ ! -f "${PENDING:-}/pending.json" ]; then rm -rf "${PENDING:-}"; fi
}
trap cleanup EXIT

# Everything that goes into the app is fixed here, before the cache key, so the key changes exactly when the app does.
BUNDLE_ID='com.pingel.reel-installer'
EVENTS_TEXT='Opens Terminal to install Reels in your account.'
DOWNLOADS_TEXT='Finds your Reels kit folder so you do not have to choose it.'
DESKTOP_TEXT='Finds your Reels kit folder so you do not have to choose it.'
DOCUMENTS_TEXT='Finds your Reels kit folder so you do not have to choose it.'
CODESIGN_FLAGS='--force --options runtime --timestamp'

# The app finds its kit folder when it opens. A downloaded app runs from a hidden copy that macOS makes (App
# Translocation), so its own folder is not the kit folder: it reads the real folder from the mount table, then tries
# Spotlight, then looks in Downloads, Desktop and Documents, and only then asks. The AppleScript is written to a file
# with a quoted heredoc (no expansion), after two property lines that carry the app name and the studio flag.
{
  printf 'property appName : "%s"\n' "$NAME"
  printf 'property studioFlag : "%s"\n' "$STUDIO"
  cat <<'APPLESCRIPT'

-- A kit folder is the folder that holds the Install file, release.json, Brand and this kit's .command file.
on kitOK(p)
  set kitCommand to p & "/" & appName & ".command"
  try
    do shell script "/bin/test -f " & quoted form of (p & "/install.sh") & " && /bin/test -f " & quoted form of (p & "/release.json") & " && /bin/test -d " & quoted form of (p & "/Brand") & " && /bin/test -f " & quoted form of kitCommand
    return true
  on error
    return false
  end try
end kitOK

on textBefore(s, n)
  if n < 1 then return ""
  if n >= (length of s) then return s
  return text 1 thru n of s
end textBefore

on textAfter(s, n)
  if n >= (length of s) then return ""
  if n < 0 then return s
  return text (n + 1) thru -1 of s
end textAfter

on dropSlash(p)
  if p is not "/" and p ends with "/" then return my textBefore(p, (length of p) - 1)
  return p
end dropSlash

-- The app's real place, from the mount table. mePath is the path of the running (translocated) app and mountText is
-- the output of mount. Pure text work, nothing runs here. Gives "" when nothing matches.
on translocatedOriginal(mePath, mountText)
  set marker to "/AppTranslocation/"
  considering case
    set markAt to offset of marker in mePath
  end considering
  if markAt < 1 then return ""
  set afterMarker to my textAfter(mePath, markAt - 1 + (length of marker))
  set slashAt to offset of "/" in afterMarker
  if slashAt < 1 then
    set uuid to afterMarker
  else
    set uuid to my textBefore(afterMarker, slashAt - 1)
  end if
  set r to my textBefore(mePath, markAt - 1 + (length of marker) + (length of uuid))
  set tailPath to my textAfter(mePath, length of r)
  set variants to {r}
  if r starts with "/private/" then
    set end of variants to my textAfter(r, 8)
  else
    set end of variants to "/private" & r
  end if
  repeat with ln in (paragraphs of mountText)
    set ln to ln as text
    repeat with v in variants
      set v to v as text
      considering case
        set hitAt to offset of (" on " & v) in ln
      end considering
      if hitAt > 0 then
        set source to my textBefore(ln, hitAt - 1)
        set tail to my textAfter(ln, hitAt - 1 + 4)
        set parenAt to offset of " (" in tail
        if parenAt > 0 then set tail to my textBefore(tail, parenAt - 1)
        set mountRel to my textAfter(tail, length of v)
        if mountRel is "" or tailPath starts with mountRel then
          set remainder to my textAfter(tailPath, length of mountRel)
          set original to my dropSlash(source)
          if not (original ends with ("/" & appName & ".app")) then set original to my dropSlash(original & remainder)
          return original
        end if
      end if
    end repeat
  end repeat
  return ""
end translocatedOriginal

-- Only the shape is checked here: a real app path with the right name that is not itself a translocation.
on plausibleOriginal(p)
  if p does not start with "/" then return false
  if p contains "/AppTranslocation/" then return false
  return p ends with ("/" & appName & ".app")
end plausibleOriginal

on insertAt(items_, pos, x)
  set out to {}
  set n to count of items_
  repeat with i from 1 to n + 1
    if i is pos then set end of out to x
    if i <= n then set end of out to item i of items_
  end repeat
  return out
end insertAt

-- Kit folders for a list of app paths (one per line), skipping translocation copies, newest first.
on keepKits(appPaths)
  set found to {}
  set stamps to {}
  repeat with ap in (paragraphs of appPaths)
    set ap to my dropSlash(ap as text)
    if ap is not "" and ap does not contain "/AppTranslocation/" and ap ends with ("/" & appName & ".app") then
      set k to do shell script "/usr/bin/dirname " & quoted form of ap
      if k is not in found and my kitOK(k) then
        set m to 0
        try
          set m to (do shell script "/usr/bin/stat -f %m " & quoted form of k) as integer
        end try
        set pos to (count of found) + 1
        repeat while pos > 1 and (item (pos - 1) of stamps) < m
          set pos to pos - 1
        end repeat
        set found to my insertAt(found, pos, k)
        set stamps to my insertAt(stamps, pos, m)
      end if
    end if
  end repeat
  return found
end keepKits

-- The first of these folders (in order) that holds a kit gives the answer; the rest are not searched.
on scanFolders(folderList)
  repeat with f in folderList
    set f to f as text
    set hits to ""
    try
      set hits to do shell script "/usr/bin/find " & quoted form of f & " -maxdepth 3 -type d -name " & quoted form of (appName & ".app") & " -prune 2>/dev/null || true"
    end try
    set kits to my keepKits(hits)
    if (count of kits) > 0 then return kits
  end repeat
  return {}
end scanFolders

on run
  set mePath to POSIX path of (path to me)
  set here to do shell script "/usr/bin/dirname " & quoted form of mePath
  set kitPath to ""
  if mePath does not contain "/AppTranslocation/" then
    if my kitOK(here) then set kitPath to here
  else
    try
      set original to my translocatedOriginal(mePath, do shell script "/sbin/mount")
      if my plausibleOriginal(original) then set kitPath to do shell script "/usr/bin/dirname " & quoted form of original
    end try
  end if
  if kitPath is "" then
    set kits to {}
    try
      set query to "kMDItemFSName == \"" & appName & ".app\""
      set kits to my keepKits(do shell script "/usr/bin/mdfind " & quoted form of query & " 2>/dev/null || true")
    end try
    if (count of kits) is 0 then
      set places to {}
      repeat with place in {"downloads", "desktop", "documents"}
        try
          if place is "downloads" then set end of places to POSIX path of (path to downloads folder)
          if place is "desktop" then set end of places to POSIX path of (path to desktop folder)
          if place is "documents" then set end of places to POSIX path of (path to documents folder)
        end try
      end repeat
      set kits to my scanFolders(places)
    end if
    if (count of kits) is 1 then
      set kitPath to item 1 of kits
    else if (count of kits) > 1 then
      set newest to item 1 of kits
      set newestName to do shell script "/usr/bin/basename " & quoted form of newest
      try
        set answer to button returned of (display dialog "More than one Reels kit folder was found. The newest is " & quote & newestName & quote & ". Install from it?" buttons {"Choose another folder", "Install"} default button "Install")
      on error number -128
        return
      end try
      if answer is "Install" then set kitPath to newest
    end if
  end if
  repeat while kitPath is ""
    try
      set picked to my dropSlash(POSIX path of (choose folder with prompt "Choose the folder you unzipped. It is named like " & quote & "Your Brand Reels and Posts Kit" & quote & " and is usually in Downloads." default location (path to downloads folder)))
    on error number errNum
      if errNum is not -128 then
        try
          display dialog "The folder window could not open. Use the Terminal steps on the install page, or ask Greg." buttons {"OK"} default button "OK"
        end try
      end if
      return
    end try
    if my kitOK(picked) then
      set kitPath to picked
    else
      try
        display dialog "That folder does not hold the Reels kit. Choose the folder you unzipped, the one with the Install file in it." buttons {"Cancel", "Choose again"} default button "Choose again" cancel button "Cancel"
      on error number -128
        return
      end try
    end if
  end repeat
  set installCommand to "bash " & quoted form of (kitPath & "/install.sh") & " --brand " & quoted form of (kitPath & "/Brand") & studioFlag & " --release " & quoted form of (kitPath & "/release.json")
  tell application "Terminal"
    activate
    do script installCommand
  end tell
end run
APPLESCRIPT
} > "$WORK/installer.applescript"
# Hardened apps need permission to send the install command to Terminal.
cat > "$WORK/entitlements.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>com.apple.security.automation.apple-events</key><true/></dict></plist>
PLIST

CACHE_ROOT="${REEL_INSTALLER_CACHE:-$HOME/Library/Caches/com.pingel.reel-installer}"
# The key is what goes into the app. The script's other lines (comments, messages, cache handling) are not in it.
KEY="$({
  printf 'reel-installer-key 2\n'
  cat "$WORK/installer.applescript" "$WORK/entitlements.plist"
  printf '%s\n' "CFBundleIdentifier=$BUNDLE_ID" "NSAppleEventsUsageDescription=$EVENTS_TEXT" \
    "NSDownloadsFolderUsageDescription=$DOWNLOADS_TEXT" "NSDesktopFolderUsageDescription=$DESKTOP_TEXT" \
    "NSDocumentsFolderUsageDescription=$DOCUMENTS_TEXT" "$CODESIGN_FLAGS" "$IDENTITY" "$NAME"
} | shasum -a 256 | cut -d ' ' -f 1)"
CACHED="$CACHE_ROOT/$KEY/$NAME.app"
# A send to Apple is remembered in a sibling folder, not inside $KEY: the reuse path ships from $KEY/$NAME.app and a
# promotion replaces the whole $KEY folder. Creating this folder is the lock. The EXIT trap removes it only when this
# run created it and has not written pending.json yet, so a remembered send is never lost to a crash.
PENDING="$CACHE_ROOT/$KEY.pending"
FAILED="$CACHE_ROOT/$KEY.failed"
FAILED_LOG="$CACHE_ROOT/$KEY.failed.log.json"

# A notarized copy of this same app (same script, identity and name) is reused once it passes every check again.
# Returns 1 when there is no usable copy. Called as `ship_cached || true`: set -e is off inside anything called from
# an `||` list, so every step here sits in an explicit test.
ship_cached() {
  [ -d "$CACHED" ] || return 1
  rm -rf "$APP" || true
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
  return 1
}

remember_failure() { mkdir -p "$CACHE_ROOT" 2>/dev/null && : > "$FAILED" 2>/dev/null || true; }

notary_status() { sed -n 's/.*"status"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1 || true; }

waiting_line() {
  printf 'Waiting for Apple to notarize the installer app (submission %s, sent %s min ago). No app was added; the kit ships the Terminal steps.%s\n' "$1" "$2" "$3" >&2
}

# Staple a copy of the remembered app, check it, put it in the cache and ship it. Exit 3 for every problem.
# $1 submission id, $2 "approved" (Apple said Accepted) or "probe" (Apple could not be asked; stapling decides).
# Returns 1 only for a probe whose staple failed, so the caller can report that it is still waiting.
promote_pending() {
  local id="$1" mode="$2" copy="$WORK/pending-app"
  rm -rf "$copy" || return 1
  mkdir -p "$copy" || return 1
  if ! /usr/bin/ditto "$PENDING/$NAME.app" "$copy/$NAME.app" </dev/null; then
    printf 'The remembered installer app could not be read. No app was added; the kit ships the Terminal steps.\n' >&2
    exit 3
  fi
  if ! limit 300 xcrun stapler staple "$copy/$NAME.app" </dev/null >/dev/null 2>&1; then
    if [ "$mode" = probe ]; then return 1; fi
    printf 'Apple approved the installer app but stapling it failed (submission %s). No app was added; the next run tries again.\n' "$id" >&2
    exit 3
  fi
  if ! limit 120 xcrun stapler validate "$copy/$NAME.app" </dev/null || ! limit 120 spctl -a -vv --type execute "$copy/$NAME.app" </dev/null; then
    remember_failure
    rm -rf "$PENDING" || true
    printf 'The approved installer app failed its checks. No app was added to the kit.\n' >&2
    exit 3
  fi
  if ! { mkdir -p "$CACHE_ROOT" && rm -rf "$CACHE_ROOT/$KEY.tmp.$$" && mkdir "$CACHE_ROOT/$KEY.tmp.$$" \
    && /usr/bin/ditto "$copy/$NAME.app" "$CACHE_ROOT/$KEY.tmp.$$/$NAME.app" </dev/null \
    && rm -rf "$CACHE_ROOT/$KEY" && mv "$CACHE_ROOT/$KEY.tmp.$$" "$CACHE_ROOT/$KEY"; } >/dev/null 2>&1; then
    rm -rf "$CACHE_ROOT/$KEY.tmp.$$" || true
    printf 'The approved installer app could not be saved to the cache. No app was added; the next run tries again.\n' >&2
    exit 3
  fi
  rm -rf "$PENDING" || true
  rm -f "$FAILED" "$FAILED_LOG" || true
  printf 'Apple approved the installer app (submission %s).\n' "$id"
  ship_cached || true
  printf 'The approved installer app could not be checked again. No app was added; the kit ships the Terminal steps.\n' >&2
  exit 3
}

# Ask Apple about a remembered send. Returns 0 when nothing is pending (or the send was dropped) so the caller goes on;
# every other outcome ends the script here (shipped = exit 0, waiting or failed = exit 3).
check_pending() {
  [ -d "$PENDING" ] || return 0
  if [ ! -f "$PENDING/pending.json" ]; then
    if [ -n "$(find "$PENDING" -maxdepth 0 -mmin -120 2>/dev/null || true)" ]; then
      printf 'Another run is sending this installer app to Apple right now. No app was added; the kit ships the Terminal steps.\n' >&2
      exit 3
    fi
    rm -rf "$PENDING" || true
    return 0
  fi
  local id submitted now age out rc=0 status
  id="$(sed -n 's/.*"id"[[:space:]]*:[[:space:]]*"\([0-9a-fA-F-]\{36\}\)".*/\1/p' "$PENDING/pending.json" | head -n 1 || true)"
  submitted="$(sed -n 's/.*"submitted"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$PENDING/pending.json" | head -n 1 || true)"
  if [ -z "$id" ] || [ -z "$submitted" ] || [ ! -d "$PENDING/$NAME.app" ]; then
    rm -rf "$PENDING" || true
    return 0
  fi
  now="$(date +%s)" || return 1
  age=$((now - submitted))
  if [ "$age" -gt 172800 ]; then
    printf 'Apple has not answered for 48 hours (submission %s). Sending the installer app again.\n' "$id" >&2
    rm -rf "$PENDING" || true
    return 0
  fi
  out="$(limit 120 xcrun notarytool info "$id" --keychain-profile "$PROFILE" --output-format json </dev/null 2>/dev/null)" || rc=$?
  if [ "$rc" != 0 ]; then
    promote_pending "$id" probe || true
    waiting_line "$id" "$((age / 60))" ' (could not reach Apple: locked Mac or network)'
    exit 3
  fi
  status="$(printf '%s\n' "$out" | notary_status)"
  case "$status" in
    Accepted) promote_pending "$id" approved ;;
    Invalid|Rejected)
      limit 120 xcrun notarytool log "$id" --keychain-profile "$PROFILE" "$FAILED_LOG" </dev/null >/dev/null 2>&1 || true
      remember_failure
      rm -rf "$PENDING" || true
      printf 'Apple did not approve the installer app (submission %s). No app was added to the kit.\n' "$id" >&2
      exit 3
      ;;
    *)
      waiting_line "$id" "$((age / 60))" ''
      exit 3
      ;;
  esac
}

check_pending
ship_cached || true

# After a failure or timeout, Apple is left alone for 6 hours: one slow night costs one wait, not one per kit.
if [ -n "$(find "$FAILED" -mmin -360 2>/dev/null || true)" ]; then
  printf 'Apple failed for this installer app in the last 6 hours. No app was added; the kit ships the Terminal steps.\n' >&2
  exit 3
fi
# A new app needs the saved notary sign-in, read only now: a cached app above needs neither it nor the signing key.
# While the Mac is locked (the nightly build) macOS hides both, so that is exit 3 (Terminal steps, reported), never a
# silent skip. Never open a credential prompt or save credentials here.
if ! limit 120 xcrun notarytool history --keychain-profile "$PROFILE" --output-format json </dev/null >/dev/null 2>&1; then
  printf 'The notary sign-in "%s" could not be read (macOS hides it while the Mac is locked). No app was added; the kit ships the Terminal steps.\n' "$PROFILE" >&2
  exit 3
fi
# Taking the pending folder is the lock: a second run that gets here while this one builds stops with exit 3.
if ! mkdir -p "$CACHE_ROOT" 2>/dev/null; then
  printf 'The installer cache folder could not be made. No app was added; the kit ships the Terminal steps.\n' >&2
  exit 3
fi
if ! mkdir "$PENDING" 2>/dev/null; then
  printf 'Another run is sending this installer app to Apple right now. No app was added; the kit ships the Terminal steps.\n' >&2
  exit 3
fi
OWN_PENDING=1

# From here every failed step means no app (exit 3). An ERR trap, not `step || exit 3`: bash turns `set -e` off
# inside anything called that way.
trap 'remember_failure; printf "The installer app could not be signed and notarized. No app was added to the kit.\n" >&2; exit 3' ERR
limit 120 osacompile -o "$APP" "$WORK/installer.applescript" </dev/null
plutil -replace CFBundleIdentifier -string "$BUNDLE_ID" "$APP/Contents/Info.plist"
plutil -replace NSAppleEventsUsageDescription -string "$EVENTS_TEXT" "$APP/Contents/Info.plist"
plutil -replace NSDownloadsFolderUsageDescription -string "$DOWNLOADS_TEXT" "$APP/Contents/Info.plist"
plutil -replace NSDesktopFolderUsageDescription -string "$DESKTOP_TEXT" "$APP/Contents/Info.plist"
plutil -replace NSDocumentsFolderUsageDescription -string "$DOCUMENTS_TEXT" "$APP/Contents/Info.plist"
# $CODESIGN_FLAGS is split into words on purpose.
# shellcheck disable=SC2086
limit 120 codesign $CODESIGN_FLAGS --entitlements "$WORK/entitlements.plist" --sign "$IDENTITY" "$APP" </dev/null
limit 120 codesign --verify --deep --strict "$APP" </dev/null
ditto -c -k --keepParent "$APP" "$WORK/installer.zip"
# Send without waiting: Apple's answer comes on a later run (or the quick check below).
limit 600 xcrun notarytool submit "$WORK/installer.zip" --keychain-profile "$PROFILE" --output-format json </dev/null > "$WORK/notary.json"
ID="$(sed -n 's/.*"id"[[:space:]]*:[[:space:]]*"\([0-9a-fA-F]\{8\}-[0-9a-fA-F]\{4\}-[0-9a-fA-F]\{4\}-[0-9a-fA-F]\{4\}-[0-9a-fA-F]\{12\}\)".*/\1/p' "$WORK/notary.json" | head -n 1 || true)"
if [ -z "$ID" ]; then
  remember_failure
  printf 'Apple gave no submission number for the installer app. No app was added to the kit.\n' >&2
  exit 3
fi
# Remember the send (the signed app and its submission number) so the next run, or the quick check below, can ask Apple.
/usr/bin/ditto "$APP" "$PENDING/$NAME.app" </dev/null
printf '{"id":"%s","submitted":%s}\n' "$ID" "$(date +%s)" > "$PENDING/pending.json.tmp"
mv "$PENDING/pending.json.tmp" "$PENDING/pending.json"
# The send is safe now: a problem from here is exit 3 without marking a failure, and the pending folder stays.
trap 'printf "The installer app could not be checked with Apple. No app was added to the kit.\n" >&2; exit 3' ERR
# One quick question right away, so a fast Apple still ships in this same run.
check_pending
waiting_line "$ID" 0 ''
exit 3
