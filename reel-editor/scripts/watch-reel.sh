#!/bin/bash
# One drop-folder job: wait for the file to finish copying, make what its folder asks for, deliver it.
# Usage: watch-reel.sh /path/to/clip.mov [reel|broll|carousel|long|youtube|vsl|runway|own-broll]
#   vsl       calm 16:9 sales video; optional VSL Builder script cards and chapters -> "<date> VSL <n>/"
#   reel      the edited reel, classic look (Anton pop captions, no cards)        -> "<date> Reel <n>/"
#   broll     the full look: graphic cards, reveal captions, the configured b-roll engine -> "<date> Reel <n> with B-roll/"
#   own-broll import an own clip into the library; leave the original and a result note in its drop folder
#   carousel  an IG carousel from the video     -> "<date> Carousel <n>/"
#   long      a long recording (a podcast, a live, a training) cut into several reels with the full look but the
#             outlined pop captions, the crop following whoever is talking, split screen when two people trade
#             lines -> "<date> Clips <n>/"
#   runway    the full look with Runway video clips as the b-roll (RUNWAY_API_KEY; ~30 credits a clip, usage in
#             the reel folder's "runway usage.txt" and `reel usage`) -> "<date> Reel <n> with Runway/"
#   youtube   the whole long video for YouTube: chapters with title cards, re-hooks, sparse cards and b-roll,
#             112% punch-ins, a clean last 20 s, and the package (description, titles, srt, thumbnails) -> "<date> YouTube <n>/"
# watch-folder.sh picks the mode from the drop folder (Raw - Reel, Raw - Reel with B-roll, Raw - Carousel).
# Hook from the filename: "clip__You don't have a sales problem.mov" -> --hook "You don't have a sales problem"
# Tags in the filename: "#nocta" skips the CTA, "#nozoom" skips zooms, "#landscape" renders 16:9,
# "#low" drops the hook to chest height (wide shots where the default sits on your head),
# "#top" lifts it above the head (close-up selfies where your face fills the middle). "#fast" adds the measured
# short-form pacing (presets/pace-fast.json). "#hookreel" keeps the hook up the whole reel (one-liners, podcast titles).
# "#premise" enables the transcript-grounded persistent premise strip.
# "#credit" shows the creator name and credential exactly as supplied by the active brand identity.
# Music: the editor picks a track from REEL_WATCH_MUSIC (default ~/Reels/music; Desktop/Reels/Music is a shortcut) by
# the mood of what is said, at REEL_WATCH_MUSIC_VOLUME (default 0.10) under the voice. "#music:calm" asks for the track
# whose name contains "calm"; "#nomusic" skips it. Nothing happens when the folder is empty. music.txt names the track.
# A finished reel folder holds the reel and caption.txt (Greg 2026-10-29: "all i want is the video and the
# captions"): the post caption written from what the reel says, ready to paste into Instagram (write-caption.mjs,
# needs the Claude Code CLI; REEL_WATCH_CAPTION=0 turns it off), plus the hidden .reel.json / .reel-features.json the
# Publish folder and the analytics read. The master-check result travels with the video. Other items (cover, B-roll stills, music.txt,
# the words to check, the preflight note and hook options) stay in the work folder ~/Reels/videos/<name>.
# B-roll and carousels need the Codex CLI signed in.
# Prints one JSON line on success: {"ok":true,"input":...,"output":...,"name":...}
set -euo pipefail

[ ! -f "$HOME/.reel/env.sh" ] || . "$HOME/.reel/env.sh"
# A hosted client job overrides the shared environment after it is loaded.
[ -z "${REEL_WATCH_CLIENT_ENV:-}" ] || { set -a; . "$REEL_WATCH_CLIENT_ENV"; set +a; }

FILE="${1:-}"
MODE="${2:-reel}"
HERE="$(cd "$(dirname "$0")" && pwd)"
[ -n "$FILE" ] && { [ -f "$FILE" ] || { [ "$MODE" = stitch ] && [ -d "$FILE" ]; }; } || { echo '{"ok":false,"error":"no such file"}'; exit 1; }
case "$MODE" in reel|broll|carousel|long|youtube|vsl|runway|own-broll|stitch) ;; *) echo '{"ok":false,"error":"mode must be reel, broll, carousel, long, youtube, vsl, runway or own-broll"}'; exit 1;; esac
# Environment: n8n and launchd start with a bare PATH, so set everything the pipeline needs here.
[ -f "$HOME/.reel/env.sh" ] || export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
# Pull REEL_/ELEVENLABS_/PRODUCER_ exports from ~/.zshrc, but let values already set (n8n, launchd, a test) win.
if [ ! -f "$HOME/.reel/env.sh" ] && [ -f "$HOME/.zshrc" ]; then
  while IFS= read -r line; do
    var="${line#export }"; var="${var%%=*}"
    [ "$var" != "PATH" ] && [ -n "${!var+x}" ] && continue
    # A command substitution or a zsh-only expansion would abort the job under set -e; plain values (with or
    # without a trailing comment) are read as they are.
    case "$line" in
      *'$('*|*'`'*|*'${('*) ;;
      *) eval "$line" || true;;
    esac
  done < <(grep -E '^export (REEL_|ELEVENLABS_|RUNWAY_|PEXELS_|PIXABAY_|PRODUCER_|PATH=)' "$HOME/.zshrc" 2>/dev/null || true)
fi
export PRODUCER_BROWSER_GPU_MODE="${PRODUCER_BROWSER_GPU_MODE:-hardware}"
# `reel` is not always on this PATH. Once ~/.reel/env.sh exists the PATH is left as launchd gave it, and on the Mac
# Mini that leaves out the folder `reel` is linked in: every drop there would have stopped at "reel: command not
# found" (found 2026-12-01; its last drop was Oct 22). The editor beside this script is the one to run then.
if ! command -v reel >/dev/null 2>&1 && [ -f "$HERE/../bin/reel.mjs" ]; then
  reel() { node "$HERE/../bin/reel.mjs" "$@"; }
fi

REELS="${REEL_WATCH_ROOT:-$HOME/Reels}"
DONE="${REEL_WATCH_DONE:-$REELS/done}"
CTA="${REEL_WATCH_CTA-}"
MUSIC_DIR="${REEL_WATCH_MUSIC:-$REELS/music}"
MUSIC_VOLUME="${REEL_WATCH_MUSIC_VOLUME:-}"
EXTRA_ARGS="${REEL_WATCH_ARGS:-}"
mkdir -p "$DONE" "$REELS/videos"

# Wait until the file is finished: size stable, untouched for 5 s, and readable by ffprobe twice (phone exports and
# Drive sync write in chunks, and a stalled copy can pass a size check while the file is still truncated).
# REEL_WATCH_FAST=1 skips the wait (tests).
filesize() { if stat -c %s "$1" >/dev/null 2>&1; then stat -c %s "$1"; else stat -f %z "$1"; fi; }
filemtime() { if stat -c %Y "$1" >/dev/null 2>&1; then stat -c %Y "$1"; else stat -f %m "$1"; fi; }
probe_ok() { ffprobe -v error -show_entries format=duration -of csv=p=0 "$1" 2>/dev/null | grep -Eq '^[0-9.]+$'; }
wait_image() {
  [ "${REEL_WATCH_FAST:-0}" = 1 ] && return 0
  local image="$1" last=-1 good=0 size age
  for _ in $(seq 1 150); do
    size=$(filesize "$image"); age=$(( $(date +%s) - $(filemtime "$image") ))
    if [ "$size" = "$last" ] && [ "$size" -gt 0 ] && [ "$age" -ge 5 ]; then good=$((good + 1)); else good=0; fi
    [ "$good" -ge 2 ] && return 0
    last=$size
    sleep 2
  done
  return 1
}
if [ "$MODE" != stitch ] && [ "${REEL_WATCH_FAST:-0}" != 1 ] && [ "${REEL_WATCH_READY:-}" != "$(filesize "$FILE")-$(filemtime "$FILE")" ]; then
  last=-1; lastmtime=-1; good=0
  for _ in $(seq 1 150); do
    size=$(filesize "$FILE")
    mtime=$(filemtime "$FILE")
    age=$(( $(date +%s) - mtime ))
    if [ "$mtime" = "$lastmtime" ] && [ "$size" = "$last" ] && [ "$size" -gt 0 ] && [ "$age" -ge 5 ] && probe_ok "$FILE"; then good=$((good + 1)); else good=0; fi
    [ "$good" -ge 2 ] && break
    last=$size; lastmtime=$mtime
    sleep 2
  done
  if [ "$good" -lt 2 ]; then
    printf 'Still copying %s. Editing will start when copying finishes.\n' "$(basename "$FILE")"
    exit 75
  fi
fi

# Check the work volume before any edit or paid request. A pause stays unmarked for a later scan.
note_target="$FILE - why it failed.txt"
[ "$MODE" != stitch ] || note_target="$FILE/why it failed.txt"
free_kb=$(LC_ALL=C df -Pk "$REELS" 2>/dev/null | awk 'NR == 2 { print $4 }') || free_kb=""
case "$free_kb" in
  ''|*[!0-9]*)
    printf 'Editing is paused because free space could not be checked. Your original is safe. Check storage in System Settings.\n' > "$note_target"
    exit 75;;
esac
if [ "$free_kb" -lt 7812500 ]; then
  printf 'Editing is paused because this Mac is nearly full. Your original is safe.\n' > "$note_target"
  exit 75
fi

# Own footage is imported in place; the command leaves its result note beside the original.
if [ "$MODE" = own-broll ]; then
  rm -f "$FILE.result.txt"
  if reel broll-add "$FILE" --note >> "$REELS/watch.log" 2>&1; then exit 0; fi
  # A startup failure may happen before broll-add can write its own explanation.
  [ -s "$FILE.result.txt" ] || printf 'Rejected: the clip could not be checked. See ~/Reels/watch.log, then rename it to try again.\n' > "$FILE.result.txt"
  exit 1
fi

# Mac notification (shows on the Mini; harmless when there is no GUI session).
notify() { local t m; t=$(printf '%s%s' "${REEL_CLIENT:+$REEL_CLIENT: }" "$1" | tr '"' "'"); m=$(printf '%s' "$2" | tr '"' "'"); osascript -e "display notification \"$m\" with title \"$t\"" >/dev/null 2>&1 || true; }

# Auto post (client kits only): the finished reel moves into the studio's Publish folder by itself when the studio's
# autoPost setting says so. Greg's own Macs never set REEL_CLIENT_MODE, so they never get here. Never fails the job.
AUTOPOST_DEST=""
autopost() { # delivered folder; sets AUTOPOST_DEST to where it went (the Publish folder) when it moved
  AUTOPOST_DEST=""
  [ "${REEL_CLIENT_MODE:-0}" = 1 ] || return 0
  case "$MODE" in reel|broll|runway|stitch|long) ;; *) return 0;; esac
  local out
  out="$(node "${REEL_AUTOPOST_SCRIPT:-$HERE/autopost.mjs}" --folder "$1" --raw "$FILE" --mode "$MODE" 2>>"$log")" || out=""
  [ -z "$out" ] || echo "$(date '+%F %T') autopost $out" >> "$log"
  AUTOPOST_DEST="$(printf '%s' "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const m=JSON.parse(s).moved||[];if(m.length)process.stdout.write(process.argv[1]==="long"?require("path").dirname(m[0].dest):m[0].dest)}catch(e){}})' "$MODE" 2>/dev/null)" || AUTOPOST_DEST=""
}

# Publish metadata next to a delivered reel (read by the Publish folder, src/publish-folder.mjs): whether the reel
# has AI B-roll or an AI voice (Instagram's AI label, src/ai-label.mjs), the preflight result and anything obvious the
# reviewer saw.
reel_meta() { # $1 work dir, $2 output json
  node -e 'const fs=require("fs"),p=require("path"),w=process.argv[1];const r=(f)=>{try{return JSON.parse(fs.readFileSync(p.join(w,f),"utf8"))}catch(e){return null}};const plan=r("plan.json")||{},pf=r("preflight.json")||{},wt=r("watch.json")||{},tc=r("textcheck.json"),gt=r("gate.json");const hi=(wt.issues||[]).find((i)=>i.severity==="high"),coverMs=Math.round(plan.cover&&Number.isFinite(plan.cover.frameTimeMs)?plan.cover.frameTimeMs:((plan.style&&plan.style.cover&&Number.isFinite(plan.style.cover.at)?plan.style.cover.at:.05)*1000));import(process.argv[3]).catch(()=>({aiLabel:(x)=>!!(x.broll&&x.broll.length)||!!x.aiVoice,brollCredits:()=>({lines:[],missing:0})})).then(({aiLabel,brollCredits})=>{const {lines,missing}=brollCredits(plan.broll||[]);return fs.writeFileSync(process.argv[2],JSON.stringify({isAiGenerated:aiLabel(plan),preflight:pf.status||null,textcheck:tc?{verdict:tc.verdict,notes:tc.notes||[]}:null,gate:gt?{verdict:gt.verdict,fixes:gt.fixes||[]}:null,obvious:hi?hi.note:null,coverMs,credits:lines,creditsMissing:missing}));})' "$1" "$2" "$HERE/../src/ai-label.mjs" 2>/dev/null || true
}

# Create and print a brand-new "<today> <kind> <n><suffix>" folder under $1 ("2026-10-21 Reel 3",
# "2026-10-21 Reel 4 with B-roll", "2026-10-21 Carousel 1"), keeping today's count per kind in $2.
# The master gate's verdict for a work folder (gate.json from gate.mjs): held, and the fixes it made.
gate_held() { [ -s "$1/gate.json" ] && node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit(j.verdict==="hold"?0:1)' "$1/gate.json" 2>/dev/null; }
gate_fixed() { [ -s "$1/gate.json" ] && node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(!(j.fixes||[]).length)process.exit(1);process.stdout.write(j.fixes.join("; "))' "$1/gate.json" 2>/dev/null; }

# The video name and its sidecars must agree before the file appears in the delivery folder.
deliver_master() { # work dir, delivery dir, optional "Clip N" sidecar prefix
  local stem=""
  [ -s "$1/master-check.json" ] || return 0
  [ -z "${3:-}" ] || stem="$3 - "
  cp -f "$1/master-check.json" "$2/${stem}master-check.json"
  node -e '
    const fs = require("node:fs");
    const result = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    if (result.status !== "fail") process.exit(0);
    const failures = (result.rules || []).filter((rule) => !rule.ok && rule.severity === "block");
    fs.writeFileSync(process.argv[2], ["Master check FAILED", "", ...failures.map((rule) => rule.detail || rule.id), ""].join("\n"));
    process.stdout.write("CHECK FAILED - ");
  ' "$1/master-check.json" "$2/${stem}Check notes.txt"
}

# Background jobs cannot list Desktop folders (macOS privacy), so this never globs $1: it starts one past the
# count it saved, and `mkdir` (no -p) fails on a folder that already exists, so it moves on to the next number.
# Nothing can ever land in, or overwrite, an existing folder.
create_reel_folder() {
  local day n count tries kind suffix
  kind="${3:-Reel}"; suffix="${4:-}"
  day="$(date +%F)"; count="$2/$(printf '%s' "$kind" | tr 'A-Z' 'a-z')-count-$day"; n=1; tries=0
  if [ -f "$count" ]; then n=$(( $(cat "$count" 2>/dev/null || echo 0) + 1 )); fi
  until mkdir "$1/$day $kind $n$suffix" 2>/dev/null; do
    n=$((n + 1)); tries=$((tries + 1))
    [ "$tries" -lt 500 ] || return 1
  done
  echo "$n" > "$count"
  printf '%s/%s %s %d%s' "$1" "$day" "$kind" "$n" "$suffix"
}

base=$(basename "$FILE")
stem="${base%.*}"
[ "$MODE" != stitch ] || stem="$base"
hook=""
case "$stem" in *__*) hook="${stem#*__}"; stem="${stem%%__*}";; esac
hook=$(printf '%s' "$hook" | sed -E 's/ *#[a-z]+(:[A-Za-z0-9_-]+)?//g; s/^ +| +$//g')
flags=()
[ -n "$hook" ] && flags+=(--hook "$hook")
case "$base" in *"#nocta"*) flags+=(--no-cta) ;; *) [ -n "$CTA" ] && flags+=(--cta "$CTA");; esac
case "$base" in *"#nozoom"*) flags+=(--no-zooms);; esac
# "#hookreel": the hook stays up the whole reel (one-line reels, podcast and stage clips with a title strip).
case "$base" in *"#hookreel"*) flags+=(--hook-seconds reel);; esac
case "$base" in *"#credit"*) flags+=(--credit-self);; esac
case "$base" in *"#landscape"*) flags+=(--canvas landscape);; esac
# "#aivoice": the voice is a clone (reel proof). Publish labels the post AI-made; nothing to denoise or re-take.
case "$base" in *"#aivoice"*) flags+=(--ai-voice --no-studio --no-bad-takes);; esac
# "#proof": reel proof layout (the supplied texts are the only cards, whole above the captions while read).
# reel proof writes the texts, quotes and wall to ~/Reels/proof/<clip>/proof.json: the reel is drawn in the receipts
# look from it (no photo on screen). Without it the older proof layout stays.
case "$base" in *"#proof"*)
  flags+=(--proof-reel)
  proof_data="${REEL_PROOF_HOME:-$HOME/Reels/proof}/$stem/proof.json"
  [ -f "$proof_data" ] && flags+=(--proof-data "$proof_data");;
esac
case "$base" in *"#low"*) flags+=(--hook-position 0.40);; esac
case "$base" in *"#top"*) flags+=(--hook-position 0.08);; esac
case "$base" in *"#fast"*) flags+=(--pace fast);; esac
case "$base" in *"#premise"*) flags+=(--premise-mode auto);; esac
case "$base" in *"#look:"*) lk="${base#*#look:}"; lk="${lk%%[ .#]*}"; flags+=(--look "$lk");; esac
# "#v2": Greg's test look from the Oct 28 design teardown (presets/pingel-v2.json). Never on a client's reel (their
# brand kit wins) or in the Runway folder, which has its own preset.
case "$base" in *"#v2"*) [ "$MODE" = runway ] || [ "${REEL_CLIENT_MODE:-0}" = 1 ] || [ -n "${REEL_CLIENT:-}" ] || flags+=(--preset pingel-v2);; esac
# Music: the editor picks from the music folder by the mood of what is said; "#music:<name>" asks for a track
# whose file name contains <name>; "#nomusic" skips it. Carousels never get music.
if [ "$MODE" != carousel ] && [ "$MODE" != vsl ] && [ -d "$MUSIC_DIR" ]; then
  case "$base" in
    *"#nomusic"*) ;;
    *)
      flags+=(--music-dir "$MUSIC_DIR")
      case "$base" in *"#music:"*) want="${base#*#music:}"; want="${want%%[ .#]*}"; flags+=(--music-want "$want");; esac
      [ -n "$MUSIC_VOLUME" ] && flags+=(--music-volume "$MUSIC_VOLUME")
      ;;
  esac
fi
# A chosen brand caption style wins over the drop folder's default.
brand_captions=""
if [ -n "${REEL_PRESET:-}" ]; then
  brand_captions=$(node --input-type=module -e '
    import fs from "node:fs";
    import path from "node:path";
    const file = fs.existsSync(process.argv[1]) ? process.argv[1] : path.join(process.argv[2], "..", "presets", `${process.argv[1]}.json`);
    try {
      const p = JSON.parse(fs.readFileSync(file, "utf8"));
      if (p.brand || /^brand-/.test(p.name || "")) {
        const look = p.brand?.compat?.reel?.look;
        const style = look ? look.captions : p.captions?.style;
        if (style) process.stdout.write(style);
      }
    } catch {}
  ' "$REEL_PRESET" "$HERE" 2>/dev/null || true)
fi
case "$MODE" in
  stitch)
    flags+=(--no-deliver)
    case "$base" in *"#broll"*) flags+=(--broll-engine "${REEL_BROLL_ENGINE:-codex}" --broll --graphics);; esac;;
  broll) flags+=(--broll-engine "${REEL_BROLL_ENGINE:-codex}" --broll --graphics)
    [ -n "$brand_captions" ] || flags+=(--caption-style reveal);;
  # Clips from a long recording get the outlined captions: the reveal style (no outline, dimmed upcoming words) was
  # unreadable over a printed hoodie (IMG_4766, 2026-11-09), and no caption height cleared the print inside the safe
  # zone. Greg 2026-11-09: "Yes, make it default". The glow look still replaces this on Greg's own vertical clips.
  long) flags+=(--broll --graphics)
    [ -n "$brand_captions" ] || flags+=(--caption-style pop);;
  runway)
    if [ "${REEL_CLIENT_MODE:-0}" = 1 ] || [ -n "${REEL_CLIENT:-}" ]; then
      flags+=(--broll-engine runway)
    else
      case "${REEL_PRESET:-pingel-brand}" in pingel-*) flags+=(--preset pingel-runway);; *) flags+=(--broll-engine runway);; esac
    fi
    flags+=(--broll --graphics)
    [ -n "$brand_captions" ] || flags+=(--caption-style reveal);;
  vsl)
    hook=""
    flags=(--preset vsl --canvas landscape)
    vsl_script=$(node --input-type=module -e '
      import { pathToFileURL } from "node:url";
      import path from "node:path";
      const { findVslScript } = await import(pathToFileURL(path.resolve(process.argv[2], "../src/vsl-script.mjs")));
      const script = findVslScript(process.argv[1], process.env);
      if (script) process.stdout.write(script);
    ' "$base" "$HERE")
    [ -z "$vsl_script" ] || flags+=(--script "$vsl_script");;
  reel) flags+=(--no-graphics)
    [ -n "$brand_captions" ] || flags+=(--caption-style pop)
    flags+=(--no-slams --no-annotate --no-behind);;
esac
# Greg 2026-11-20 "make sure we're building all new reels the new way": with REEL_PRESET=pingel-pro, his own reel,
# B-roll and long-video clips get the pro look (its own captions, cards and music), never a client's job.
if [ "${REEL_PRESET:-}" = pingel-pro ] && [ "${REEL_CLIENT_MODE:-0}" != 1 ] && [ -z "${REEL_CLIENT:-}" ]; then
  case "$MODE" in
    reel|broll|long)
      kept=(); skip=0
      for f in ${flags[@]+"${flags[@]}"}; do
        if [ "$skip" = 1 ]; then skip=0; continue; fi
        case "$f" in
          --caption-style|--broll-engine|--preset) skip=1;;
          --broll|--no-graphics|--graphics|--no-slams|--no-annotate|--no-behind) ;;
          *) kept+=("$f");;
        esac
      done
      flags=(${kept[@]+"${kept[@]}"} --preset pingel-pro --graphics)
      # Greg 11-23 "do every third one for new reels too": every third pro drop gets Runway B-roll (a miss falls back
      # to Codex stills in the editor); the others keep Codex stills. Counter: ~/Reels/.pro-broll-rotation
      ROT="${REEL_PRO_ROTATION_FILE:-$HOME/Reels/.pro-broll-rotation}"
      n=$(( $(cat "$ROT" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$ROT" 2>/dev/null || true
      [ $((n % 3)) -eq 0 ] && flags+=(--broll-engine runway);;
  esac
fi
# A carousel needs the transcript and plan, not a render.
[ "$MODE" = carousel ] && flags+=(--no-render)
name=$(echo "$stem" | sed -E 's/#[a-z]+(:[A-Za-z0-9_-]+)?//g; s/[^A-Za-z0-9]+/-/g; s/^-+|-+$//g' | tr 'A-Z' 'a-z')
[ -n "$name" ] || name="reel"
# Each mode has its own work folder, so the same clip can go through two drop folders.
case "$MODE" in broll) name="$name-broll";; carousel) name="$name-carousel";; long) name="$name-clips";; youtube) name="$name-youtube";; vsl) name="$name-vsl";; stitch) name="$name-stitch";; runway) name="$name-runway";; esac

work="$REELS/videos/$name"
log="$REELS/watch.log"
# Progress (src/progress.mjs): a small file per job so the client can ask `reel progress`. Every call is best effort and
# can never fail or slow a job. The edit reads REEL_PROGRESS_JOB and marks its own stages; the long video and YouTube
# routes make many edits inside one stage, so they mark only start and finish.
prog() { node "$HERE/../bin/reel.mjs" progress "$@" >/dev/null 2>&1 || true; }
PROG_JOB="$name-$(date +%s)"
PROG_EST="$(node "$HERE/../bin/reel.mjs" progress start "$PROG_JOB" --name "$base" --route "$MODE" 2>/dev/null)" || PROG_EST=""
case "$PROG_EST" in ''|*[!0-9]*) PROG_EST=""; PROG_OPEN="";; *) PROG_OPEN=1;; esac
export REEL_PROGRESS_JOB="$PROG_JOB"
case "$MODE" in long|youtube) export REEL_PROGRESS_STEPS=0;; esac
prog_finish() { PROG_OPEN=""; prog finish "$PROG_JOB" --work "$work" "$@"; } # result, detail, output
prog_exit() {
  local rc=$?
  if [ -n "${PROG_OPEN:-}" ]; then
    case "$rc" in
      75) prog drop "$PROG_JOB";;
      76) prog_finish --result held --detail "Held for a check. Read the note in the folder of clips.";;
      0) prog_finish --result ready;;
      *) prog_finish --result failed --detail "It stopped before it finished. Details are in ~/Reels/watch.log.";;
    esac
  fi
}
trap prog_exit EXIT
EDIT_CMD=edit
if [ "$MODE" = stitch ]; then
  EDIT_CMD=stitch
  if [ -n "${REEL_WATCH_STITCH_READY:-}" ]; then
    mkdir -p "$work/stitch"
    node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));fs.writeFileSync(process.argv[2],JSON.stringify(j.clips.map(c=>c.file)))' "$REEL_WATCH_STITCH_READY" "$work/stitch/input-order.json"
    flags+=(--order "$work/stitch/input-order.json")
  fi
fi
pair_key=$(printf '%s' "$stem" | sed -E 's/ *#[a-z]+(:[A-Za-z0-9_-]+)?//g; s/^ +| +$//g')
shopt -s nullglob nocaseglob
for image in "$(dirname "$FILE")/$pair_key proof"*.{png,jpg,jpeg,heic} "$(dirname "$FILE")/$pair_key receipt"*.{png,jpg,jpeg,heic}; do
  if ! wait_image "$image"; then
    echo "$(date '+%F %T') evidence skipped $(basename "$image"): file size never became stable" >> "$log"
    continue
  fi
  supplied="$image"
  if [[ "$image" =~ \.[Hh][Ee][Ii][Cc]$ ]]; then
    mkdir -p "$work/evidence-input"
    supplied="$work/evidence-input/$(basename "${image%.*}").png"
    if ! sips -s format png "$image" --out "$supplied" >/dev/null 2>&1; then
      echo "$(date '+%F %T') evidence skipped $(basename "$image"): HEIC conversion failed" >> "$log"
      continue
    fi
  fi
  # "<clip> proof 1 - Sales coaching.png": the words after " - " are the label shown on the card.
  ev_stem="$(basename "${image%.*}")"
  ev_spec="$supplied"
  case "$ev_stem" in *" - "*) ev_spec="$supplied|${ev_stem#* - }";; esac
  [ "$MODE" = vsl ] || flags+=(--evidence "$ev_spec")
done
# Housekeeping: keep the log under 5 MB and drop work folders (intermediates, not the delivered reels) older than
# REEL_WATCH_PRUNE_DAYS (default 30; 0 turns it off).
if [ -f "$log" ] && [ "$(filesize "$log")" -gt 5000000 ]; then tail -c 1000000 "$log" > "$log.tmp" && mv -f "$log.tmp" "$log"; fi
# A kit install never deletes on its own: a 30-day-old work folder can hold a paid Runway journal or an unposted
# reel. Its health check warns about space instead and `reel studio storage --yes` removes only safe folders.
if [ "${REEL_CLIENT_MODE:-}" = 1 ]; then prune=0; else prune="${REEL_WATCH_PRUNE_DAYS:-30}"; fi
if [ "$prune" -gt 0 ] 2>/dev/null; then
  find "$REELS/videos" -mindepth 1 -maxdepth 1 -type d -not -name ".*" -mtime +"$prune" -exec rm -rf {} + 2>/dev/null || true
fi
echo "$(date '+%F %T') start $base ($MODE) -> $work ${flags[*]:-}" >> "$log"
# The start notice is for client kits only; Greg's own Macs keep the notifications they had.
if [ -n "$PROG_EST" ] && [ "${REEL_PROGRESS_NOTIFY:-1}" != 0 ] && [ "${REEL_CLIENT_MODE:-0}" = 1 ]; then
  notify "Started: $base" "About $PROG_EST minute$([ "$PROG_EST" = 1 ] || echo s)."
fi
case "$MODE" in long) prog mark "$PROG_JOB" "Finding and cutting your clips";; youtube) prog mark "$PROG_JOB" "Making your YouTube edit";; esac
cd "$REELS"
# YouTube: the whole video. Its own preset (16:9, no burned-in captions, chapters), then the package next to it.
if [ "$MODE" = youtube ]; then
  ytflags=()
  [ -n "$hook" ] && ytflags+=(--hook "$hook")
  case "$base" in *"#captions"*) ytflags+=(--captions);; esac
  [ -d "$MUSIC_DIR" ] && case "$base" in *"#nomusic"*) ;; *) ytflags+=(--music-dir "$MUSIC_DIR");; esac
  # shellcheck disable=SC2086
  if ! reel youtube "$FILE" --out "$work" --title "$name" ${ytflags[@]+"${ytflags[@]}"} $EXTRA_ARGS >> "$log" 2>&1; then
    echo "$(date '+%F %T') FAIL  $base youtube (see above)" >> "$log"
    notify "YouTube edit failed" "$base. Rename it to retry; details in ~/Reels/watch.log"
    prog_finish --result failed --detail "The YouTube edit did not finish. Rename the clip to try again."
    printf '{"ok":false,"input":"%s","name":"%s","log":"%s"}\n' "$FILE" "$name" "$log"
    exit 1
  fi
  mkdir -p "$DONE"
  folder="$(create_reel_folder "$DONE" "$REELS/videos" YouTube)"
  label="$(basename "$folder")"
  # The master check notes, like every other delivery (the youtube branch skipped them until 2026-11-29).
  failed_prefix="$(deliver_master "$work" "$folder")"
  used_hook=$(node -e 'try{const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write((p.hook&&p.hook.text)||"")}catch(e){}' "$work/plan.json" 2>/dev/null || true)
  pretty=$(printf '%s' "$used_hook" | sed -E 's/\*//g; s/[?!]+ */ - /g; s#[/:"*<>|\\]##g; s/ +/ /g; s/^ +| +$//g; s/ -$//; s/\.+$//')
  cp "$work/renders/$name.mp4" "$folder/${failed_prefix}${pretty:-$name}.mp4"
  for f in description.txt titles.txt captions.srt pinned_comment.txt endscreen.json edit.v3.json youtube.txt; do [ -f "$work/youtube/$f" ] && cp -f "$work/youtube/$f" "$folder/$f"; done
  # The three title + thumbnail pairs (checked at phone size) and their Studio handoff; plain frames only when there
  # were no titles to pair.
  for t in "$work"/youtube/packaging/packaging.txt "$work"/youtube/packaging/phone-check.png "$work"/youtube/packaging/Pair*.jpg; do [ -f "$t" ] && cp -f "$t" "$folder/$(basename "$t")"; done
  for t in "$work"/youtube/thumbnails/Thumbnail*.png; do [ -f "$t" ] && cp -f "$t" "$folder/$(basename "$t")"; done
  [ -s "$work/review.txt" ] && cp -f "$work/review.txt" "$folder/check these words.txt"
  [ -s "$work/music.txt" ] && cp -f "$work/music.txt" "$folder/music.txt"
  echo "$(date '+%F %T') done  $folder" >> "$log"
  notify "$label ready" "${pretty:-$name}"
  prog_finish --result ready --output "$folder" --detail "In $label."
  printf '{"ok":true,"input":"%s","output":"%s","name":"%s","hook":"%s"}\n' "$FILE" "$folder" "$name" "$used_hook"
  exit 0
fi

# Long form: one recording into several reels. Claude picks the moments and writes each hook, so there is no
# two-pass hook step; each clip lands in "<date> Clips <n>/" as "Clip k - <hook>.mp4" with "Clip k - caption.txt".
# Its cover, music and words to check stay in the clip's own work folder; clips.txt (the moments) in this one.
if [ "$MODE" = long ]; then
  # shellcheck disable=SC2086
  if ! reel clips "$FILE" --out "$work" --title "$name" --count "${REEL_WATCH_CLIPS:-auto}" ${flags[@]+"${flags[@]}"} $EXTRA_ARGS >> "$log" 2>&1; then
    echo "$(date '+%F %T') FAIL  $base clips (see above)" >> "$log"
    notify "Clips failed" "$base. Rename it to retry; details in ~/Reels/watch.log"
    prog_finish --result failed --detail "The clips did not finish. Rename the clip to try again."
    printf '{"ok":false,"input":"%s","name":"%s","log":"%s"}\n' "$FILE" "$name" "$log"
    exit 1
  fi
  mkdir -p "$DONE"
  folder="$(create_reel_folder "$DONE" "$REELS/videos" Clips)"
  label="$(basename "$folder")"
  made=0
  : > "$work/clips.txt"
  while IFS=$'\t' read -r k out hooktxt score range why edges; do
    [ -f "$out" ] || continue
    pretty=$(printf '%s' "$hooktxt" | sed -E 's/\*//g; s/[?!]+ */ - /g; s#[/:"*<>|\\]##g; s/ +/ /g; s/^ +| +$//g; s/ -$//; s/\.+$//')
    reel_meta "$(dirname "$(dirname "$out")")" "$folder/.Clip $k.reel.json"
    cdir="$(dirname "$(dirname "$out")")"
    [ -s "$cdir/analytics-features.json" ] && cp -f "$cdir/analytics-features.json" "$folder/.Clip $k.reel-features.json"
    if gate_held "$cdir"; then
      cp -f "$cdir/gate.txt" "$folder/Clip $k - why it's held.txt"
      echo "$(date '+%F %T') HELD  Clip $k of $base ($(grep -m1 '^- ' "$cdir/gate.txt" | sed 's/^- //'))" >> "$log"
    fi
    printf 'Clip %s  (%s, score %s)\n  %s\n  %s\n  %s\n  work folder: %s\n\n' "$k" "$range" "$score" "$hooktxt" "$why" "${edges:-}" "$cdir" >> "$work/clips.txt"
    if [ "${REEL_WATCH_CAPTION:-1}" != 0 ] && command -v claude >/dev/null 2>&1; then
      node "$HERE/write-caption.mjs" "$cdir" "$folder/Clip $k - caption.txt" >> "$log" 2>&1 || true
    fi
    failed_prefix="$(deliver_master "$cdir" "$folder" "Clip $k")"
    cp "$out" "$folder/${failed_prefix}Clip $k - ${pretty:-clip}.mp4"
    [ -z "$failed_prefix" ] || echo "$(date '+%F %T') MASTER CHECK FAILED  Clip $k of $base" >> "$log"
    made=$((made + 1))
  done < <(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const f=(s)=>Math.floor(s/60)+":"+String(Math.floor(s%60)).padStart(2,"0");(j.clips||[]).forEach((c,i)=>{if(c.output)console.log([i+1,c.output,(c.hook||"").replace(/\t/g," "),c.score,f(c.start)+"-"+f(c.end),(c.why||"").replace(/\t|\n/g," "),c.problems?(c.problems.length?"Edges: "+c.problems.map((p)=>p.message).join("; "):"Edges: clean start and finish"):""].join("\t"))})' "$work/clips.json" 2>/dev/null || true)
  echo "$(date '+%F %T') done  $folder ($made clips)" >> "$log"
  notify "$label ready" "$made clip$([ "$made" = 1 ] || echo s) from $base"
  prog_finish --result ready --output "$folder" --detail "$made clip$([ "$made" = 1 ] || echo s) in $label."
  autopost "$folder"
  [ -z "$AUTOPOST_DEST" ] || folder="$AUTOPOST_DEST"
  printf '{"ok":true,"input":"%s","output":"%s","name":"%s","clips":%s}\n' "$FILE" "$folder" "$name" "$made"
  exit 0
fi

# No written hook in the file name: a first pass (no render) gets the transcript, the cards and the stills, then
# the post copy writes three hooks, strongest first, and the finished reel is edited with that one on screen.
# The opening words are never the hook. Carousels have no on-screen hook.
written_hook=""
# The caption from an earlier drop belongs to that drop.
rm -f "$work/caption.txt" "$work/caption.json"
if [ -z "$hook" ] && [ "$MODE" != vsl ] && [ "$MODE" != carousel ] && [ "${REEL_WATCH_CAPTION:-1}" != 0 ] && command -v claude >/dev/null 2>&1; then
  # shellcheck disable=SC2086
  if reel "$EDIT_CMD" "$FILE" --out "$work" --title "$name" ${flags[@]+"${flags[@]}"} --no-render $EXTRA_ARGS >> "$log" 2>&1 \
     && node "$HERE/write-caption.mjs" "$work" "$work/caption.txt" >> "$log" 2>&1 && [ -s "$work/caption.txt" ]; then
    written_hook=$(node -e 'try{const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(j.bestIsWritten&&j.best)process.stdout.write(j.best)}catch(e){}' "$work/caption.json" 2>/dev/null || true)
    if [ -n "$written_hook" ]; then
      flags+=(--hook "$written_hook")
      hook="$written_hook"
      echo "$(date '+%F %T') hook  $base -> \"$written_hook\" (written, from the post copy)" >> "$log"
    fi
  fi
fi
rm -f "$work/No b-roll this time.txt" "$work/gate.json" "$work/gate.txt"
# Do not deliver timings from an earlier script/edit of this input.
[ "$MODE" != vsl ] || rm -f "$work/vsl-sections.json" "$work/chapters.txt"
run_start=$(( $(wc -l < "$log" 2>/dev/null || echo 0) + 1 ))
# shellcheck disable=SC2086
# ${flags[@]+...}: macOS bash 3.2 treats an empty array as unbound under set -u (a plain drop has no flags).
if reel "$EDIT_CMD" "$FILE" --out "$work" --title "$name" ${flags[@]+"${flags[@]}"} $EXTRA_ARGS >> "$log" 2>&1; then :; else
  edit_status=$?
  if [ "$MODE" = stitch ] && [ "$edit_status" = 75 ]; then exit 75; fi
  if [ "$MODE" = stitch ] && [ -f "$FILE/why it's held.txt" ]; then exit 76; fi
  echo "$(date '+%F %T') FAIL  $base (see above)" >> "$log"
  notify "Reel failed" "$base. Rename it to retry; details in ~/Reels/watch.log"
  prog_finish --result failed --detail "The edit did not finish. Rename the clip to try again."
  printf '{"ok":false,"input":"%s","name":"%s","log":"%s"}\n' "$FILE" "$name" "$log"
  exit 1
fi

prog mark "$PROG_JOB" "Checking it"
if [ "$MODE" = vsl ]; then
  folder="$(create_reel_folder "$DONE" "$REELS/videos" VSL)"
  failed_prefix="$(deliver_master "$work" "$folder")"
  dest="$folder/${failed_prefix}$name.mp4"
  cp "$work/renders/$name.mp4" "$dest"
  if [ -z "$vsl_script" ]; then
    printf '%s\n' 'No VSL script found. The video was edited without script cards.' '' 'Put the VSL project id in the video filename, for example:' '2026-sample-offer.mov or take-1 #vsl-2026-sample-offer.mov' '' 'Scripts are looked up in ${REEL_VSL_PROJECTS:-~/Clients}/*/vsl/projects/<project-id>/04-script/.' 'The newest final_script approval wins, otherwise the highest script.vNNN.md.' 'If the id exists for more than one client, use a unique project id.' > "$folder/No script found.txt"
  elif [ -f "$work/vsl-sections.json" ]; then
    node "$HERE/../src/vsl-chapters.mjs" "$work/vsl-sections.json" "$folder/chapters.txt"
    cp "$folder/chapters.txt" "$work/chapters.txt"
  fi
  echo "$(date '+%F %T') done  $dest" >> "$log"
  notify "$(basename "$folder") ready" "$name"
  prog_finish --result ready --output "$dest" --detail "In $(basename "$folder")."
  printf '{"ok":true,"input":"%s","output":"%s","name":"%s"}\n' "$FILE" "$dest" "$name"
  exit 0
fi

# The post caption, written from what the reel says (write-caption.mjs; hook options and the Sandcastles notes go to
# "$work/post notes.txt"). Written in the first pass when the hook came from it; otherwise written now. Never holds
# up delivery when no caption can be written.
deliver_caption() {
  if [ "${REEL_WATCH_CAPTION:-1}" != 0 ] && command -v claude >/dev/null 2>&1; then
    if [ -n "$written_hook" ] && [ -s "$work/caption.txt" ]; then
      cp -f "$work/caption.txt" "$folder/caption.txt"
    else
      rm -f "$work/caption.txt"
      if node "$HERE/write-caption.mjs" "$work" "$work/caption.txt" >> "$log" 2>&1 && [ -s "$work/caption.txt" ]; then
        cp -f "$work/caption.txt" "$folder/caption.txt"
        notify "$label caption ready" "$title"
      fi
    fi
  fi
}

# Readable name from the hook ("Running late - Stay out of the meeting.mp4"), else the slug.
# The hook asked for; the one on screen when there was none, or when the master gate corrected a hook word.
used_hook="$hook"
if [ -z "$used_hook" ] || grep -q '"hook word ' "$work/gate.json" 2>/dev/null; then
  shown_hook=$(node -e 'try{const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write((p.hook&&p.hook.text)||"")}catch(e){}' "$work/plan.json" 2>/dev/null || true)
  [ -n "$shown_hook" ] && used_hook="$shown_hook"
fi
pretty=$(printf '%s' "$used_hook" | sed -E 's/\*//g; s/[?!]+ */ - /g; s#[/:"*<>|\\]##g; s/ +/ /g; s/^ +| +$//g; s/ -$//; s/\.+$//')
title="${pretty:-$name}"
mkdir -p "$DONE"

if [ "$MODE" = carousel ]; then
  folder="$(create_reel_folder "$DONE" "$REELS/videos" Carousel)"
  label="$(basename "$folder")"
  prog mark "$PROG_JOB" "Making your carousel"
  if ! reel carousel "$work" --out "$folder" --images "${REEL_WATCH_CAROUSEL_IMAGES:-3}" >> "$log" 2>&1; then
    echo "$(date '+%F %T') FAIL  $base carousel (see above)" >> "$log"
    printf 'The carousel could not be made this time (usually Codex was busy or rate-limited).\nRename the clip in Raw - Carousel (any new name) and drop it again in 20 minutes. Details: ~/Reels/watch.log\n' > "$folder/Carousel failed.txt"
    notify "Carousel failed" "$base. Try again in 20 minutes; see the note in $label"
    prog_finish --result failed --detail "The carousel did not finish. Try again in 20 minutes."
    printf '{"ok":false,"input":"%s","name":"%s","log":"%s"}\n' "$FILE" "$name" "$log"
    exit 1
  fi
  dest="$folder"
  echo "$(date '+%F %T') done  $dest" >> "$log"
  notify "$label ready" "$title"
  PROG_RESULT=ready; PROG_DETAIL="In $label."
else
  shots=""
  if [ "$MODE" = broll ] || [ "$MODE" = runway ]; then
    # The stills (or clips) this reel used, from its plan (one path per line).
    shots=$(node -e 'try{const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));for(const b of p.broll||[])if(b.file)console.log(b.file)}catch(e){}' "$work/plan.json" 2>/dev/null || true)
    if [ "$MODE" = runway ]; then folder="$(create_reel_folder "$DONE" "$REELS/videos" Reel " with Runway")"; else folder="$(create_reel_folder "$DONE" "$REELS/videos" Reel " with B-roll")"; fi
  else
    if [ "$MODE" = stitch ]; then folder="$(create_reel_folder "$DONE" "$REELS/videos" Stitch)"; else folder="$(create_reel_folder "$DONE" "$REELS/videos" Reel)"; fi
  fi
  label="$(basename "$folder")"
  deliver_caption
  failed_prefix="$(deliver_master "$work" "$folder")"
  dest="$folder/${failed_prefix}$title.mp4"
  cp "$work/renders/$name.mp4" "$dest"
  if [ "$MODE" = stitch ]; then
    cp "$FILE/Order - check this.jpg" "$folder/Order - check this.jpg"
    cp "$FILE/Order.txt" "$folder/Order.txt"
  fi
  # Hidden, for the Publish folder (AI label, preflight gate, cover frame) and the analytics; Finder never shows them.
  reel_meta "$work" "$folder/.reel.json"
  [ -s "$work/analytics-features.json" ] && cp -f "$work/analytics-features.json" "$folder/.reel-features.json"
  # The stills, cover, music pick, words to check and preflight note all stay in the work folder ($work: broll/,
  # covers/, music.txt, review.txt, preflight.txt). Only the reason a b-roll reel came out without b-roll is new here.
  [ -n "$shots" ] && rm -f "$work/No b-roll this time.txt"
  if [ -z "$shots" ] && [ "$MODE" = runway ]; then
    # Say why from the editor's own lines: a short or wordless clip never asks Runway, so it is not a balance problem.
    if tail -n +"$run_start" "$log" 2>/dev/null | grep -q "b-roll: reel too short"; then
      printf 'No b-roll this time: the reel is under 8 seconds, too short for a Runway clip, so Runway was not asked.\n' > "$work/No b-roll this time.txt"
    elif tail -n +"$run_start" "$log" 2>/dev/null | grep -q "keeping every frame (no talking to cut around)"; then
      printf 'No b-roll this time: the clip is mostly not talking, so it kept every frame; Runway b-roll goes under spoken lines.\n' > "$work/No b-roll this time.txt"
    else
      printf 'No b-roll this time: Runway made nothing for this clip (balance, cap or a failed generation; see ~/Reels/watch.log and run: reel usage).\n' > "$work/No b-roll this time.txt"
    fi
  elif [ -z "$shots" ] && [ "$MODE" = broll ]; then
    # Say why, from the editor's own lines for this run, instead of guessing at Codex.
    if [ -s "$work/No b-roll this time.txt" ]; then
      : # The editor recorded each moment's search and inspection reasons.
    elif tail -n +"$run_start" "$log" 2>/dev/null | grep -q "b-roll: reel too short"; then
      printf 'No b-roll this time: the clip is under 8 seconds, too short for a still.\n' > "$work/No b-roll this time.txt"
    elif tail -n +"$run_start" "$log" 2>/dev/null | grep -q "b-roll: no room after the hook"; then
      printf 'No b-roll this time: no room for a 2-second still between the hook and the end of this clip.\n' > "$work/No b-roll this time.txt"
    elif tail -n +"$run_start" "$log" 2>/dev/null | grep -q "rate-limited"; then
      printf 'No b-roll this time: Codex is rate-limited on the ChatGPT plan, so this reel came out without it.\nRename the clip in Raw - Reel with B-roll (any new name) and drop it again in 20 minutes.\n' > "$work/No b-roll this time.txt"
    else
      printf 'No b-roll this time: Codex gave nothing usable for this clip (see ~/Reels/watch.log).\nRename the clip in Raw - Reel with B-roll (any new name) and drop it again to retry.\n' > "$work/No b-roll this time.txt"
    fi
  fi
  [ -s "$work/No b-roll this time.txt" ] && echo "$(date '+%F %T') note  $(head -1 "$work/No b-roll this time.txt")" >> "$log"
  case "$work" in "$HOME"/*) notes="~${work#"$HOME"}";; *) notes="$work";; esac
  pf_note=""
  if [ -s "$work/preflight.txt" ] && ! head -1 "$work/preflight.txt" | grep -q "Preflight: OK"; then
    pf_note=" Preflight flagged something: $notes/preflight.txt"
  fi
  # The master gate (gate.mjs) fixed what it could before this; a reel it still holds is delivered with the reason
  # beside it and is only ever drafted by Publish (its textcheck.json says hold).
  if [ -n "$failed_prefix" ]; then
    echo "$(date '+%F %T') MASTER CHECK FAILED  $dest" >> "$log"
    notify "$label check failed" "$title. See Check notes.txt."
    PROG_RESULT=held; PROG_DETAIL="It did not pass its check. See Check notes.txt in $label."
  elif gate_held "$work"; then
    cp -f "$work/gate.txt" "$folder/Why it's held.txt"
    echo "$(date '+%F %T') HELD  $dest ($(grep -m1 '^- ' "$work/gate.txt" | sed 's/^- //'))" >> "$log"
    notify "$label HELD, not ready to post" "$title. Why: $(grep -m1 '^- ' "$work/gate.txt" | sed 's/^- //')"
    PROG_RESULT=held; PROG_DETAIL="Held, not ready to post. Why: $(grep -m1 '^- ' "$work/gate.txt" | sed 's/^- //')"
  else
    rm -f "$folder/Why it's held.txt"
    if gate_fixes=$(gate_fixed "$work"); then echo "$(date '+%F %T') gate  $base fixed: $gate_fixes" >> "$log"; fi
    echo "$(date '+%F %T') done  $dest" >> "$log"
    PROG_RESULT=ready; PROG_DETAIL="In $label."
    if [ -s "$work/review.txt" ]; then notify "$label ready: check a few words" "$title. Words to check: $notes/review.txt.$pf_note"; else notify "$label ready" "$title.$pf_note"; fi
  fi
fi

# Proof and receipt images stay in the drop folder next to their source clip.

# A delivered reel (not a carousel) goes on to Publish when Auto post is set up.
if [ "$MODE" != carousel ]; then
  autopost "$folder"
  [ -z "$AUTOPOST_DEST" ] || dest="$AUTOPOST_DEST/$(basename "$dest")"
fi

if [ "$MODE" = carousel ]; then deliver_caption; fi
prog_finish --result "${PROG_RESULT:-ready}" --output "$dest" --detail "${PROG_DETAIL:-}"
printf '{"ok":true,"input":"%s","output":"%s","name":"%s","hook":"%s"}\n' "$FILE" "$dest" "$name" "$hook"
