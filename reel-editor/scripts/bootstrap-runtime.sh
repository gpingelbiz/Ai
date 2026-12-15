#!/bin/bash
# This first step uses only tools shipped with macOS; Node is not installed yet.
set -euo pipefail

MANIFEST="${1:?Pass the kit release.json}"
ROOT="$HOME/.local/share/reel-editor"
mkdir -p "$ROOT/tmp" "$ROOT/runtime" "$HOME/.reel"
umask 077
LOG="$HOME/.reel/install.log"
fail() { echo "$* See ~/.reel/install.log, then run this installer again." >&2; exit 1; }
field() { plutil -extract "$1" raw -o - "$MANIFEST"; }
ID="$(field runtime.id)"
case "$ID" in ''|*[!a-zA-Z0-9._-]*|.|..) fail "The tools list is not valid." ;; esac
RT="$ROOT/runtime/$ID"
WORK="$(mktemp -d "$ROOT/tmp/tools.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
plutil -extract runtime json -o "$WORK/runtime.json" "$MANIFEST"
# The tools this folder holds, for comparing: HyperFrames ships inside the editor (its node_modules, which
# runtime.mjs checks against runtime.json), not here, so a new HyperFrames pin with the same tools must not make a
# finished tools folder look unfinished (2026-11-29: 0.9.104 kept rt-2026.11.23-1 and every reinstall stopped).
# XML output sorts the keys, so the order a file was written in does not matter.
tools_of() { cp "$1" "$2" && { plutil -remove hyperframes "$2" >/dev/null 2>&1 || true; } && plutil -convert xml1 "$2"; }

# Check the actual installed bytes before running the downloaded Node on a resume.
if [ -f "$RT/.tools-complete" ] && [ -f "$RT/.runtime.json" ] && tools_of "$WORK/runtime.json" "$WORK/want.plist" &&
   tools_of "$RT/.runtime.json" "$WORK/have.plist" && cmp -s "$WORK/want.plist" "$WORK/have.plist"; then
  for BIN in node npm npx; do
    [ "$(readlink "$RT/bin/$BIN")" = "../node/bin/$BIN" ] || fail "The installed tools links have changed. Ask for help repairing the tools."
  done
  if (cd "$RT" && shasum -a 256 -c .tools-files.sha256) >> "$LOG" 2>&1; then
    exit 0
  fi
  fail "The installed tools have changed. Keep your reels; ask for help repairing the tools."
fi
[ ! -e "$RT" ] || fail "An unfinished tools folder needs checking: $RT"
# A stalled connection used to hang here forever (2026-12-14: a client sat 10+ minutes on fast internet while
# the same downloads took 8 s elsewhere). Under 1 KB/s for STALL seconds counts as a timeout, which --retry retries.
STALL="${REEL_DOWNLOAD_STALL_SECONDS:-30}"
case "$STALL" in ''|*[!0-9]*) STALL=30 ;; esac
mkdir -p "$WORK/runtime/bin"
STEP=0
for NAME in node ffmpeg ffprobe uv yt-dlp cloudflared; do
  STEP=$((STEP + 1))
  URL="$(field "runtime.tools.$NAME.url")"
  SHA="$(field "runtime.tools.$NAME.sha256")"
  KIND="$(field "runtime.tools.$NAME.kind")"
  case "$SHA" in *[!a-fA-F0-9]*|'') fail "The tools checksum is missing." ;; esac
  [ "${#SHA}" = 64 ] || fail "The tools checksum is not valid."
  echo "    $STEP of 6: $NAME"
  if ! curl --fail --location --connect-timeout 20 --speed-limit 1024 --speed-time "$STALL" \
       --retry 3 --retry-delay 1 --output "$WORK/download" "$URL" >> "$LOG" 2>&1; then
    fail "The tools download stopped."
  fi
  ACTUAL="$(shasum -a 256 "$WORK/download")"; ACTUAL="${ACTUAL%% *}"
  [ "$ACTUAL" = "$SHA" ] || fail "The tools download did not match its checksum. Nothing was installed."
  mkdir -p "$WORK/unpack"
  case "$KIND" in
    tar.gz)
      tar -tzf "$WORK/download" > "$WORK/entries"
      if grep -E '(^/|(^|/)\.\.(/|$))' "$WORK/entries" >> "$LOG"; then fail "The tools archive has an unsafe path."; fi
      STRIP="$(field "runtime.tools.$NAME.strip")"
      case "$STRIP" in 0|1) ;; *) fail "The tools archive format is not supported." ;; esac
      tar -xzf "$WORK/download" --strip-components "$STRIP" -C "$WORK/unpack" >> "$LOG" 2>&1
      if [ "$NAME" = node ]; then
        mv "$WORK/unpack" "$WORK/runtime/node"
        for BIN in node npm npx; do ln -s "../node/bin/$BIN" "$WORK/runtime/bin/$BIN"; done
      else
        # uv and cloudflared each unpack to one program named like the tool.
        cp "$WORK/unpack/$NAME" "$WORK/runtime/bin/$NAME"
      fi
      ;;
    zip)
      unzip -Z1 "$WORK/download" > "$WORK/entries"
      if grep -E '(^/|(^|/)\.\.(/|$))' "$WORK/entries" >> "$LOG"; then fail "The tools archive has an unsafe path."; fi
      unzip -q "$WORK/download" -d "$WORK/unpack" >> "$LOG" 2>&1
      BIN="$(field "runtime.tools.$NAME.bin")"
      [ "$BIN" = "$NAME" ] || fail "The tools filename is not valid."
      cp "$WORK/unpack/$BIN" "$WORK/runtime/bin/$BIN"
      ;;
    file) cp "$WORK/download" "$WORK/runtime/bin/$NAME" ;;
    *) fail "The tools archive format is not supported." ;;
  esac
  chmod +x "$WORK/runtime/bin/$NAME"
  rm -rf "$WORK/unpack" "$WORK/download"
done
cp "$WORK/runtime.json" "$WORK/runtime/.runtime.json"
(cd "$WORK/runtime" && find bin node -type f -exec shasum -a 256 '{}' \; > .tools-files.sha256)
touch "$WORK/runtime/.tools-complete"
mv "$WORK/runtime" "$RT"
