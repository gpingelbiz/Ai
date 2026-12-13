import { parseArgs } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { runEdit, buildProject, renderProject, batchEdit, checkProject } from "./pipeline.mjs";
import { transcribe, applyCorrections } from "./transcribe.mjs";
import { listPresets, loadPreset, loadDictionary } from "./presets.mjs";
import { hyperframesBin } from "./render.mjs";
import { doctor, releaseOnly } from "./doctor.mjs";
import { makeCarousel } from "./carousel.mjs";
import { makeClips } from "./clips.mjs";
import { makeCover } from "./cover.mjs";
import { readJSON } from "./util.mjs";
import { renderHookVariants } from "./pipeline.mjs";
import { writeJSON, log } from "./util.mjs";
import { resolveBrandTokens, tokensCSS, validateBrand } from "./brandtokens.mjs";
import { runProof } from "./proof.mjs";
import { speak } from "./voice.mjs";
import { makeProofFirst } from "./opener-variant.mjs";

const USAGE = `reel: self-hosted reel editor (HyperFrames + Whisper + ElevenLabs)

Usage
  reel speaker <folder> [--version full] [--plan <file>] [--plan-only] [--render-only] [--draft]
                                    client speaker reel from multiple recordings; never publishes
  reel speaker init <folder> [--add-new]  discover footage/proof; append new files without changing existing entries
  reel speaker index <folder>      probe and cache source transcripts; reel speaker --help for details
  reel speaker candidates|reactions <folder> [--source id]   find real passages and reaction suggestions
  reel speaker plan <folder> --version full|short|teaser [--replan]   create an editable starter
  reel speaker draft <folder> --version v [--captions]       render and print the review page
  reel speaker comments <folder> --version v <file>          record one combined revision response
  reel speaker approve <folder> --version v --by "Client name"   record explicit client approval
  reel speaker deliver <folder> --version v                  copy the approved files
  reel speaker status <folder>                              show progress and next step
  reel aside [status|--rule-only|--no-open]   add the Aside browser so Claude can open your key pages; run again any time
  reel key paste <elevenlabs|runway|pixabay|pexels>   save the key you just copied, checked first, never shown
  reel key status                  which keys are saved (never their values)
  reel content-test --help                                 prepare and verify a branded reel delivery
  reel stitch <folder|clips...> [--order file] [--preset ...] [--use L3=2] [--drop L5] [edit options]
                                    ordered clips into one reel, with an order sheet and scene joins; a line said
                                    in more than one clip keeps its best take (stitch.takes.enabled; Takes.txt in
                                    the folder, or --use/--drop for just this run, picks another)
  reel edit <video> [options]       transcribe -> cut silence/bad takes -> captions, hook, zooms -> render
  reel edit <video> --proof-first <file> [--opener-seconds 2] [options]
                                    render the edit and a matched proof-first variant, then print both paths
  reel variant <workdir> --proof-first <file> [--opener-seconds 2]
                                    make the variant from a finished job and print both render paths
  reel proof [cards...] [--from <cards folder>] [--count 3] [--photo <file>|--photos <folder>] [--voice el:<id>|vs:Greg]
             [--script <script.json>] [--name <stem>] [--drop <raw folder>] [--no-drop] [--dry-run]
             [--specs <lib-specs.json>] [--no-specs] [--list <coach-cards.json>] [--no-voice-check]
                                    narrated proof reel for coaches, no filming: cards come from the coach list
                                    (~/Reels/proof/coach-cards.json, each with the build or fix behind it; --from
                                    <folder> picks from a folder instead); your cloned voice reads real client texts, drawn
                                    full screen in the receipts look (texts from the card library's specs, names covered,
                                    no dates); dropped in Raw - Reel for the normal edit, gate and delivery (AI-labelled)
  reel say "<text>" -o <file> [--voice el:<id>|vs:Greg]   one line in your cloned voice (REEL_PROOF_VOICE: ElevenLabs el:<voice id>, or VoiceStudio vs:<name>)
  reel ending <workdir> [--json]    check the opening and ending without rendering
  reel check <workdir> [--fix]     check an existing render and print the master report
  reel build <workdir> [--no-render] rebuild the HyperFrames project from an edited plan.json (then render)
  reel restyle <workdir> [--icons <dir>] [--out <dir>] [--repick] [--no-render]  the finished reel again in the glow look, in <workdir>-glow
  reel restyle <workdir> --look bold [--repick] [--no-render]  Greg's bold look, in <workdir>-bold
  reel render <workdir> [-o out.mp4] render the project in <workdir> again
  reel transcribe <video> [-o words.json] [--engine auto|faster-whisper|whisper-cpp|elevenlabs|hyperframes] [--model large-v3-turbo]
  reel batch <folder> [options]     edit every video in a folder that has no render yet
  reel youtube <long video> [edit options] [--next <YouTube link or title>]  the whole video for YouTube: cuts,
                                    chapters with title cards, re-hooks, sparse cards and b-roll, 112% punch-ins,
                                    end-screen-safe ending, and the package (description with chapters, three title +
                                    thumbnail pairs for Studio's A/B test checked at phone size, captions.srt,
                                    endscreen.json pointing to --next, edit.v3.json). Upload in Studio. Captions off by
                                    default (--captions burns them in)
  reel broll-fill [--subjects <file>] [--max-new 20] [--dry-run]  fill the free stock library
  reel broll-generate --prompts <file> [--generate-only] [--dry-run]  generate local library candidates
  reel broll-generate --admit <batch folder>  inspect an existing batch for the local library
  reel broll-add <file|folder>... [--shows <subject>] [--action <action>] [--scene <scene>] [--dry-run]
                                    bank your own footage (keeps an original copy; never moves your file)
  reel broll-shotlist [--missing]   filmable starter actions; --missing skips approved own actions
  reel usage                        what the paid generations (Runway b-roll) cost this month and last, and the balance
  reel clips <long video> [--count N|auto] [--plan-only] [--replan] [--no-layout] [--only 6,9] [edit options]
                                    one long recording into several reels: Claude picks 30-90 s windows with a
                                    hook and a score, each is cut out and edited (clips.json lists them);
                                    --only edits just those clips again and leaves the rest as they are
  reel hooks <workdir> "hook A" "hook B"  the first 4 s rendered once per hook, into <workdir>/hooks/
  reel review <workdir> --from 12 --to 20 [--quality draft|looks]
                                    render just that stretch of a built edit (seconds or m:ss) into <workdir>/review/
  reel cover <workdir>              the cover image again (cover.png: a hook-window frame with the hook at chest height)
  reel carousel <workdir> [--out <dir>] [--slides 6] [--images 2] [--force]
                                    IG carousel from a finished reel: Codex writes the slides and draws the images
                                    (reusing the reel's b-roll), the editor sets the words; 1080x1350 PNGs
                                    --families / --no-families allows or forbids semantic slide families
  reel slides <spec.json> [--brand brands/x.json] [--out <dir>]
                                    render the content-engine slide JSON; prints one PNG path per line
  reel slides --sample [--out <dir>] render every kind for Greg and the calm fixture for visual review
  reel photo-finish <files...> --out-dir <dir> [--grade none|muted-editorial|bw|warm]
                                    [--intensity 0..1] [--grain 0..0.03] [--json]
                                    finish one carousel with one shared target luma; unavailable Swift copies through
  reel photo-score <files...> [--json]
                                    Apple Vision aesthetics, utility, face count, sharpness and luma for photo picking
  reel preflight <spec.json> [--dir <png dir>] [--brand <brand.json|preset>] [--history <file.json>] [--json]
                                    fail-closed rendered-slide checks; exits 0 only when the verdict is schedule
  reel grid-check --new <png> --recent <png>... [--json]
  reel policy <caption file|text>... [--slides] [--json]  check copy against Greg's rule book (policy/content-policy.json)
                                    check the real Instagram 3:4 crop and reject a fourth near-identical grid tile
  reel textcheck <workdir|render.mp4> [--json]
                                    blocking Vision check for clipped, face-covered or flashed reel text
  reel gate <workdir> [--no-fix] [--json]
                                    checks on-screen text overlaps, the
                                    Instagram safe zone, doubled caption words, a spoken ask cut from the ending.
                                    Fixes what it can (moves captions, drops a card), re-renders, holds the rest
  reel photos | daily | studio ...  the Content Studio (a client's folder that makes and schedules their posts):
                                    reel studio help for the commands
  reel publish routine --profile greg --print
                                    print the publish prompt for Greg's Mini; writes nothing
  reel brand [preset|brand.json] [--css] [--check]
                                    resolved brand tokens as JSON, reusable CSS, or validation problems
  reel presets                      list presets
  reel doctor                       check ffmpeg, whisper, hyperframes, chrome, keys
  reel selfcheck [--test-reel] [--json]
                                    read only checklist: tools, folder watcher, drop folders, last reel, posting; never posts
  reel frames <video> [--at 1,4,9]  a few small still frames of a video in a new temporary folder (read only; for looking)
  reel progress [--json] [--follow] where each reel is now (stage, step, time left) and what finished in the last 48 hours;
                                    --follow prints a line on each change until they finish (30 minutes at most)
  reel checkin [show|on|off]        client kits: the check-in to Greg (what it sends, turn it off or on)

Options (edit / batch)
  --out <dir>              work dir (default videos/<name>)
  --preset <name|path>     default: $REEL_PRESET (set by install.sh), else pingel-brand
  --scenes <file>          scene boundaries for a stitched master (30 fps JSON)
  --transcript <file>      skip ASR and use this words json / srt
  --engine <e>             auto (default: ElevenLabs Scribe when ELEVENLABS_API_KEY is set, else Whisper) | faster-whisper | elevenlabs | hyperframes
                           | whisper-cpp (Greg's Macs: pinned whisper.cpp 1.9.6 on Metal, word timing mode; falls back to faster-whisper)
  --model <m>              whisper model: large-v3-turbo (default), small (fast, mis-hears more), large-v3
  --end-at <seconds>      trim at a finished timeline time using saved cuts.json
  --end-after "<phrase>"  trim after the last matching spoken phrase
  --no-verify              skip the second-opinion transcript and review.txt
  --language <code>        default en
  --hook "<text>"          hook title for the first 3s (default: the opening phrase)   --no-hook
  --premise "<text>"       persistent premise after the hook (truth-checked against the transcript)
                           --no-premise turns preset/automatic premise planning off; #premise enables auto in a dropped file
  --evidence <file>[@s][|label]
                           real supplied screenshot, DM, email or receipt; repeat for more than one
  --evidence-layout <s>    auto (default) | card | focus | over          --no-evidence disables supplied evidence
  --redact "word,word"    additionally cover supplied private words; repeatable
  --no-redact              render the supplied image without automatic privacy bars (prints a warning)
  --title-style <s>        headline (brand default: words rise on a soft scrim, one gold phrase, gold rule) |
                           gold | outline (Bone text, black outline) | box (Bone on Obsidian backing)
                           Mark the gold phrase by hand with asterisks: --hook "The *10 minutes* after a bad number"
  --hook-position <0-1>    hook height from the top (default 0.22); 0.40 clears the head on wide shots
  --hook-seconds <n|reel>  how long the hook stays up (default 3); reel = the whole reel (one-liners, podcast titles)
  --credit "Name | Credential | Organisation [| Source | verified]"
                           credential lower third from supplied facts; repeat once per person
  --credit-at <seconds>    when that person is on screen; repeat in the same order. Needed when two or more people
                           are on camera (names are never guessed); a one-person clip uses their first long turn.
                           --credit-self uses the brand identity (#credit in a file name)
  --caption-position <0-1> caption height from the top; by default they sit just under the chin (0.56-0.76)
  --no-auto-keywords       gold only on dictionary terms, numbers and power words (no automatic picks)
  --cta "<text>"           pop-up call to action supplied for this reel (brand accent pill at chest level)
  --cta-last <s>           show the CTA for the last N seconds (default 3)   --cta-at <s> --cta-duration <s>
  --cta-style <s>          pill (default) | box | text          --cta-position <0-1>  default 0.62
  --no-cta                 no call to action, not even one picked from the preset's cta.keywords (#nocta)
  --no-auto-hook           without --hook, keep the clip's first phrase as the hook (by default a complete opening
                           sentence is used, or Claude writes one the way reel clips does)
  --silence <pace>         off | slow | medium | fast | tight (preset default)
  --no-bad-takes           keep restarted phrases          --no-fillers    keep um/uh
  --no-cuts                keep every frame                --no-zooms      no magic zooms
  --no-captions            no captions                     --active-word   karaoke pop on the spoken word
  --words-per-line <n>     captions words per line (preset default 3)
  --no-layout              keep a wide two-person shot as shot (no speaker follow / split screen)
  --canvas <c>             auto (default) | portrait | landscape | square | source
  --music <file>           music bed, normalized and trimmed to length   --music-volume <0-1>  default 0.10
  --music-dir <folder>     pick the bed from a folder of "<Mood> - Title - Artist.mp3" files by the mood of what
                           is said (Claude, headless); "Signature ..." tracks come back more often
  --music-want <text>      with --music-dir: the track whose file name contains this    --no-duck  flat level
  --no-clean-audio         skip noise reduction + loudness normalization
  --no-room-tone           fade jump cuts to silence instead of laying a quiet room bed underneath them
  --sfx                    ElevenLabs whoosh on zoom-ins and pop on the hook (needs ELEVENLABS_API_KEY)
  --voiceover <script.txt> narration track: --voice <ElevenLabs id>, --voice el:<id> (your ElevenLabs clone, Eleven
                           v4) or --voice vs:Greg (VoiceStudio, cosyvoice engine; vs:Greg@voxcpm2 picks the other)   --replace-audio (mute footage)
  --ai-voice               the voice track is a clone: Publish marks the post AI-made (#aivoice in a dropped file)
  --proof-reel             reel proof layout: the supplied texts are the only cards, shown whole above the captions
  --proof-data <json>      reel proof's proof.json (texts, quotes, wall): the reel is drawn in the receipts look
                           while their quote is read; no pro cards, slams or markers; hook up top (#proof)
  --quality <q>            draft | looks (default) | delivery        --fps <n>  default 30
  --check                  run the HyperFrames lint/layout check before rendering (off by default; slow)
  --broll                  Codex b-roll: 1-3 generated stills cut in after the hook, slow push-in, voice and captions
                           keep going (needs the Codex CLI signed in). --no-broll turns a preset's b-roll off,
                           --new-broll draws fresh stills instead of reusing the saved ones
  --motion-graphics        with --broll and library or stock on: a line that names something concrete and has no real
                           clip gets a short animated graphic written by Codex (off by default)
  --graphics              designed cards cut in to show what you say: a number, a checklist, a highlighted
                           quote, the key line, a step diagram. Claude writes them from the transcript, the
                           editor sets them in the brand colors (needs the Claude Code CLI). --no-graphics off,
                           --new-graphics replans them. With cards on, --broll adds at most 2 photos in the gaps
  --script <path>          use a VSL script's approved SCREEN lines instead of automatic cards; replan each edit
  --persistent-graphics    allow one spoken 3-7 item checklist to stay beside the head   --no-persistent-graphics off
  --ladder                 allow a persistent ladder of spoken numeric levels            --no-ladder off
  --premise-icons          allow validated Lucide section icons in the premise strip      --no-premise-icons off
  --time-labels            show exact spoken story times after the hook                    --no-time-labels off
  --caption-style <s>      pop (Anton, black outline) | reveal (heavy Inter, each word lights up as it is said)
  --slams                  climax words: a gold word slams in big in the top third for a second as it is said
                           (at most 5, 8 s apart, never under a card). --no-slams off
  --annotate               a hand-drawn marker underlines (circles a number) the gold word in each caption line
                           as it is spoken. --no-annotate off
  --zoom-style <s>         camera (creator punch-in: push, slight tilt, edge defocus) | snap (hard cut-in zoom)
  --broll-cut <s>          hard (default) | flash | blur | whip (a horizontal slide with directional blur)
  --broll-engine <e>       codex (stills drawn by Codex) | runway (generated video clips via the Runway API; needs
                           RUNWAY_API_KEY, about 30 credits = $0.30 per 5-second clip; every clip goes in the usage ledger)
  --no-broll-life          a look that brings its drawn stills to life on Runway (brollLife in the preset, about 36
                           credits a still) keeps them as stills for this edit; --broll-engine codex does the same
  --no-cadence             no cut cadence (the frame otherwise cuts between two framings every 2.5-4.5 s)
  --cold-open              with b-roll: frame 0 shows a still under the hook for 0.6 s, then flashes to you. --no-cold-open off
  --sounds                 small CC0 sounds on the edits: card lands, word slam, camera move, flash, marker. --no-sounds off
  --no-studio              skip studio sound (DeepFilterNet denoise + phrase leveler + de-click; on when the
                           deep-filter binary is installed, see scripts/install-deepfilter.sh)
  --no-fix-words           skip the caption word fix (Claude corrects mis-heard brand terms and names from the
                           dictionary, text only; the words are then re-timed against the audio)
  --align                  always re-time every word with ElevenLabs forced alignment (default: only after a fix,
                           or when the transcript came from faster-whisper). --no-align never
  --no-preflight           skip the preflight check on the finished file (loudness, dead or static open, silence,
                           captions over the face, Instagram safe zones); the report is preflight.txt either way
  --behind                 the hook sits behind you: Apple Vision cuts you out so the text runs behind your head
                           and shoulders. --no-behind off (on in the pingel-brand and pingel-runway presets)
  --cover-style <s>        frame (scored rendered frame) | archetypes (five brand-token cover families) |
                           designed (compatibility alias for archetypes)
  --no-review              skip the render reviewer (Claude looks at frames of the finished reel and notes what
                           looks wrong, with times, in preflight.txt; it never changes the reel)
  --look <id>              the look for this reel (cards, hook, gold-word marker, slams, b-roll grade and cut, camera move):
                           receipts | phone | fieldnotes | gregcard | briefing | press | shopfloor | blueprint |
                           casefile | redline | glass;
                           auto (default) lets Claude pick it from the topic, never the same as the last reel.
                           #look:receipts in a dropped file name does the same
  --no-signature           hide this brand's edge rule, corner mark or title plate for this reel. --signature on
  --no-house-looks         let auto use the full look catalog for this reel. --house-looks restores the brand set;
                           an explicit --look always wins either way
  --pace fast              the measured short-form pacing on top of the look: shots of 1.1-1.4 s (never over 2.8),
                           the first cut by 1 s, no dead air over 0.2 s, 1-2 word captions that hard-swap two
                           frames early (presets/pace-fast.json). #fast in a dropped file name does the same
  --no-render              stop after writing the project  --force    redo the transcript
  --title <name>           output name
  --dictionary <file>      terms / corrections / power words json (default: dictionary.json)

Environment
  ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID, REEL_PYTHON (python with faster-whisper),
  REEL_BROWSER_PATH (Chrome/Chromium binary for rendering), REEL_SFX_CACHE, REEL_DEBUG=1
`;

const PROOF_OPTIONS = {
  from: { type: "string" }, count: { type: "string" }, photo: { type: "string" }, photos: { type: "string" },
  voice: { type: "string" }, script: { type: "string" }, name: { type: "string" }, drop: { type: "string" },
  "no-drop": { type: "boolean" }, "dry-run": { type: "boolean" }, close: { type: "string" }, label: { type: "string" },
  specs: { type: "string" }, "no-specs": { type: "boolean" }, list: { type: "string" }, "no-voice-check": { type: "boolean" },
  help: { type: "boolean", short: "h" },
};
const SAY_OPTIONS = { voice: { type: "string" }, output: { type: "string", short: "o" }, help: { type: "boolean", short: "h" } };
const OPENER_OPTIONS = { "proof-first": { type: "string" }, "opener-seconds": { type: "string" } };

const EDIT_OPTIONS = {
  out: { type: "string" },
  preset: { type: "string" }, // no default here: loadPreset falls back to REEL_PRESET, then pingel-brand
  transcript: { type: "string" },
  scenes: { type: "string" },
  script: { type: "string" },
  engine: { type: "string" },
  "no-verify": { type: "boolean" },
  "no-layout": { type: "boolean" },
  model: { type: "string" },
  language: { type: "string" },
  hook: { type: "string" },
  "no-hook": { type: "boolean" },
  premise: { type: "string" },
  "premise-mode": { type: "string" },
  "no-premise": { type: "boolean" },
  evidence: { type: "string", multiple: true },
  "evidence-layout": { type: "string" },
  "no-evidence": { type: "boolean" },
  redact: { type: "string", multiple: true },
  "no-redact": { type: "boolean" },
  "title-style": { type: "string" },
  "hook-position": { type: "string" },
  "hook-seconds": { type: "string" },
  credit: { type: "string", multiple: true },
  "credit-at": { type: "string", multiple: true },
  "credit-self": { type: "boolean" },
  "caption-position": { type: "string" },
  "no-auto-keywords": { type: "boolean" },
  cta: { type: "string" },
  "no-cta": { type: "boolean" },
  "no-auto-hook": { type: "boolean" },
  "cta-last": { type: "string" },
  "cta-at": { type: "string" },
  "cta-duration": { type: "string" },
  "cta-style": { type: "string" },
  "cta-position": { type: "string" },
  "end-at": { type: "string" },
  "end-after": { type: "string" },
  silence: { type: "string" },
  "no-bad-takes": { type: "boolean" },
  "no-fillers": { type: "boolean" },
  "no-cuts": { type: "boolean" },
  "no-zooms": { type: "boolean" },
  "no-captions": { type: "boolean" },
  captions: { type: "boolean" },
  "active-word": { type: "boolean" },
  "words-per-line": { type: "string" },
  canvas: { type: "string" },
  music: { type: "string" },
  "music-dir": { type: "string" },
  "music-want": { type: "string" },
  "no-duck": { type: "boolean" },
  "music-volume": { type: "string" },
  "no-clean-audio": { type: "boolean" },
  sfx: { type: "boolean" },
  voiceover: { type: "string" },
  voice: { type: "string" },
  "replace-audio": { type: "boolean" },
  "ai-voice": { type: "boolean" },
  "proof-reel": { type: "boolean" },
  "proof-data": { type: "string" },
  "room-tone": { type: "boolean" },
  "no-room-tone": { type: "boolean" },
  quality: { type: "string" },
  fps: { type: "string" },
  broll: { type: "boolean" },
  "no-broll": { type: "boolean" },
  "new-broll": { type: "boolean" },
  "motion-graphics": { type: "boolean" },
  graphics: { type: "boolean" },
  "no-graphics": { type: "boolean" },
  "new-graphics": { type: "boolean" },
  repick: { type: "boolean" },
  "persistent-graphics": { type: "boolean" },
  "no-persistent-graphics": { type: "boolean" },
  ladder: { type: "boolean" },
  "no-ladder": { type: "boolean" },
  "premise-icons": { type: "boolean" },
  "no-premise-icons": { type: "boolean" },
  "time-labels": { type: "boolean" },
  "no-time-labels": { type: "boolean" },
  "caption-style": { type: "string" },
  slams: { type: "boolean" },
  "no-slams": { type: "boolean" },
  annotate: { type: "boolean" },
  "no-annotate": { type: "boolean" },
  "zoom-style": { type: "string" },
  "broll-cut": { type: "string" },
  "broll-engine": { type: "string" },
  "no-broll-life": { type: "boolean" },
  "no-cadence": { type: "boolean" },
  "cold-open": { type: "boolean" },
  "no-cold-open": { type: "boolean" },
  sounds: { type: "boolean" },
  "no-sounds": { type: "boolean" },
  studio: { type: "boolean" },
  "no-studio": { type: "boolean" },
  "fix-words": { type: "boolean" },
  "no-fix-words": { type: "boolean" },
  align: { type: "boolean" },
  "no-align": { type: "boolean" },
  "no-preflight": { type: "boolean" },
  behind: { type: "boolean" },
  pace: { type: "string" },
  look: { type: "string" },
  signature: { type: "boolean" },
  "no-signature": { type: "boolean" },
  "house-looks": { type: "boolean" },
  "no-house-looks": { type: "boolean" },
  "no-review": { type: "boolean" },
  "no-behind": { type: "boolean" },
  "cover-style": { type: "string" },
  "no-render": { type: "boolean" },
  "no-check": { type: "boolean" },
  check: { type: "boolean" },
  force: { type: "boolean" },
  title: { type: "string" },
  dictionary: { type: "string" },
  output: { type: "string", short: "o" },
  help: { type: "boolean", short: "h" },
};

const camel = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/-([a-z])/g, (_, c) => c.toUpperCase()), v]));

function parse(args, options = EDIT_OPTIONS) {
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true, strict: true });
  return { opts: camel(values), positionals };
}

function preflightBrand(target) {
  if (!target) return loadPreset("pingel-brand").brand;
  if (!fs.existsSync(target) || !target.endsWith(".json")) return loadPreset(target).brand;
  const raw = readJSON(path.resolve(target));
  const isBrand = raw.schemaVersion === 2 || raw.identity || raw.handle || (raw.colors?.text && raw.look);
  if (!isBrand) return loadPreset(path.resolve(target)).brand;
  const tokens = resolveBrandTokens({ brand: raw });
  if (Array.isArray(raw.neverSay)) tokens.neverSay = raw.neverSay;
  return tokens;
}

function preflightFiles(spec, dir) {
  const root = path.resolve(dir || spec.out_dir || spec.outDir || ".");
  const all = fs.existsSync(root)
    ? fs.readdirSync(root).filter((name) => name.toLowerCase().endsWith(".png")).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    : [];
  return spec.slides.map((_, index) => {
    const names = [`${String(index + 1).padStart(2, "0")}.png`, `${index + 1}.png`];
    const found = names.find((name) => fs.existsSync(path.join(root, name))) || all[index] || names[0];
    return path.join(root, found);
  });
}

export async function main(argv, deps = {}) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") return console.log(USAGE);
  switch (cmd) {
    case "broll-generate": {
      const { opts } = parse(rest, { prompts: { type: "string" }, admit: { type: "string" }, "generate-only": { type: "boolean" }, "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } });
      const { generateBrollLibrary, BROLL_GENERATE_HELP } = await import("./broll-localgen.mjs");
      if (opts.help) return console.log(BROLL_GENERATE_HELP);
      return generateBrollLibrary({ promptsFile: opts.prompts, admit: opts.admit, generateOnly: opts.generateOnly, dryRun: opts.dryRun });
    }
    case "broll-add": {
      const { opts, positionals } = parse(rest, { shows: { type: "string" }, action: { type: "string" }, scene: { type: "string" }, "dry-run": { type: "boolean" }, note: { type: "boolean" }, help: { type: "boolean", short: "h" } });
      const { addOwnBroll, BROLL_ADD_HELP } = await import("./broll-own.mjs");
      if (opts.help) return console.log(BROLL_ADD_HELP);
      const result = await addOwnBroll({ inputs: positionals, ...opts });
      if (opts.note && result.results.some((r) => r.status === "rejected")) process.exitCode = 1;
      return result;
    }
    case "broll-shotlist": {
      const { opts } = parse(rest, { missing: { type: "boolean" }, client: { type: "boolean" }, html: { type: "string" }, help: { type: "boolean", short: "h" } });
      const { brollShotlist, BROLL_SHOTLIST_HELP } = await import("./broll-own.mjs");
      if (opts.help) return console.log(BROLL_SHOTLIST_HELP);
      return brollShotlist(opts);
    }
    case "broll-fill": {
      const { opts } = parse(rest, { subjects: { type: "string" }, "max-new": { type: "string" }, "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } });
      const { fillBrollLibrary, BROLL_FILL_HELP } = await import("./broll-fill.mjs");
      if (opts.help) return console.log(BROLL_FILL_HELP);
      const settings = loadPreset().broll || {};
      return fillBrollLibrary({ settings: { ...settings, stock: settings.stock?.length ? settings.stock : ["pexels", "pixabay"] }, subjectsFile: opts.subjects, maxNew: opts.maxNew == null ? 20 : Number(opts.maxNew), dryRun: opts.dryRun });
    }
    case "speaker": {
      const { speakerMain } = await import("./speaker.mjs");
      return speakerMain(rest);
    }
    case "content-test": {
      const { contentTestMain } = await import("./content-test/run.mjs");
      return contentTestMain(rest, deps);
    }
    case "stitch": {
      const { opts, positionals } = parse(rest, { ...EDIT_OPTIONS, order: { type: "string" }, "no-deliver": { type: "boolean" }, use: { type: "string", multiple: true }, drop: { type: "string", multiple: true } });
      if (opts.help || !positionals.length) return console.log(USAGE);
      const { runStitch } = await import("./stitch.mjs");
      try {
        const result = await runStitch(positionals, opts);
        if (result.output) console.log(result.delivery || result.output);
      } catch (error) {
        if (!["STITCH_HELD", "STITCH_CHANGED"].includes(error.code)) throw error;
        console.error(error.message); process.exitCode = error.code === "STITCH_CHANGED" ? 75 : 76;
      }
      return;
    }
    case "proof": {
      const { opts, positionals } = parse(rest, PROOF_OPTIONS);
      if (opts.help) return console.log(USAGE);
      const r = await runProof({ ...opts, cards: positionals });
      if (opts.dryRun) return console.log(JSON.stringify(r.script, null, 2));
      console.log(r.dropped || r.footage);
      return;
    }
    case "say": {
      const { opts, positionals } = parse(rest, SAY_OPTIONS);
      if (opts.help || !positionals.length || !opts.output) return console.log(USAGE);
      console.log(await speak({ text: positionals.join(" "), voice: opts.voice || process.env.REEL_PROOF_VOICE || "vs:Greg", out: path.resolve(opts.output) }));
      return;
    }
    case "variant":
    case "edit": {
      const { opts, positionals } = parse(rest, { ...(cmd === "edit" ? EDIT_OPTIONS : { help: EDIT_OPTIONS.help }), ...OPENER_OPTIONS });
      if (opts.help || !positionals[0]) return console.log(USAGE);
      const { proofFirst, openerSeconds, ...editOpts } = opts;
      if (!proofFirst && (cmd === "variant" || openerSeconds !== undefined)) throw new Error("Supply a proof opener with --proof-first <file>.");
      const duration = openerSeconds === undefined ? undefined : Number(openerSeconds);
      if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) throw new Error("Opener seconds must be a positive number.");
      let workDir = path.resolve(positionals[0]);
      if (cmd === "edit") {
        if (proofFirst && editOpts.noRender) throw new Error("--proof-first requires a render. Remove --no-render.");
        const r = await (deps.runEdit || runEdit)(positionals[0], editOpts);
        if (r.output) console.log(r.output);
        if (!proofFirst) return;
        workDir = r.workDir;
      } else {
        const plan = readJSON(path.join(workDir, "plan.json"));
        console.log(plan.masterOutput || path.join(workDir, "renders", `${plan.name}.mp4`));
      }
      const variant = await makeProofFirst(workDir, proofFirst, { duration, deps });
      if (variant.output) console.log(variant.output);
      return;
    }
    case "ending": {
      const { opts, positionals } = parse(rest, { json: { type: "boolean" }, help: { type: "boolean", short: "h" } });
      if (opts.help || !positionals[0]) return console.log(USAGE);
      const wd = path.resolve(positionals[0]);
      const plan = readJSON(path.join(wd, "plan.json"));
      const { openingEndingChecks } = await import("./ending.mjs");
      const { remapWords } = await import("./cuts.mjs");
      const cuts = fs.existsSync(path.join(wd, "cuts.json")) ? readJSON(path.join(wd, "cuts.json")) : null;
      const words = plan.words || (cuts ? remapWords(cuts.words || readJSON(path.join(wd, "words.json")).words, cuts.segments) : []);
      const result = openingEndingChecks(words, plan);
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(`First spoken word: ${result.opening.firstWordStart == null ? "unavailable" : `${result.opening.firstWordStart.toFixed(2)} s`}`);
        console.log(`First caption: ${result.opening.firstCaptionText || "unavailable"}`);
        console.log(result.ending ? `Last point ends at ${result.ending.lastPointEnd.toFixed(2)} s. ${result.ending.reason}.` : "Ending looks clean.");
        for (const item of result.items) console.log(`${item.level}  ${item.message}`);
      }
      return result;
    }
    case "batch": {
      const { opts, positionals } = parse(rest);
      if (opts.help || !positionals[0]) return console.log(USAGE);
      const rs = await batchEdit(positionals[0], opts);
      log(`batch done: ${rs.length} edited`);
      return;
    }
    case "restyle": {
      // A finished reel again in the glow look, in a copy of its job folder: same footage, cuts and audio.
      const { opts, positionals } = parse(rest, { look: { type: "string" }, icons: { type: "string" }, out: { type: "string" }, repick: { type: "boolean" }, "no-render": { type: "boolean" }, help: { type: "boolean", short: "h" } });
      if (opts.help || !positionals[0]) return console.log(USAGE);
      if (opts.look && !["bold", "glow"].includes(opts.look)) throw new Error("restyle look must be glow or bold");
      if (opts.look === "bold") {
        const { boldEnabled, prepareBoldPlan, restyleBold } = await import("./bold.mjs");
        const { carryProjectAudio } = await import("./glow.mjs");
        const src = fs.realpathSync(path.resolve(positionals[0]));
        const original = readJSON(path.join(src, "plan.json"));
        const style = loadPreset("pingel-bold");
        if (!boldEnabled(style, original)) throw new Error("Bold requires a Greg preset, a vertical canvas and a personal job");
        const dest = path.resolve(opts.out || `${src}-bold`);
        if (dest === src || dest.startsWith(src + path.sep) || src.startsWith(dest + path.sep) || (fs.existsSync(dest) && fs.lstatSync(dest).isSymbolicLink())) throw new Error("restyle needs a separate sibling job folder");
        if (fs.existsSync(dest) && (!fs.existsSync(path.join(dest, "plan.json")) || readJSON(path.join(dest, "plan.json")).preset !== "pingel-bold")) throw new Error("restyle destination already exists and is not a bold job");
        const pickFile = path.join(dest, "bold-picks.json");
        const saved = !opts.repick && fs.existsSync(pickFile) ? readJSON(pickFile) : null;
        fs.rmSync(dest, { recursive: true, force: true });
        fs.cpSync(src, dest, { recursive: true, filter: (f) => !/[\\/](renders|project|covers|glow-picks.json|glow-reply.json)$/.test(f) });
        const base = prepareBoldPlan(original, { ...style, render: { ...style.render, ...original.style.render }, audio: { ...style.audio, ...original.style.audio } });
        carryProjectAudio(src, dest, base);
        writeJSON(path.join(dest, "plan.json"), base);
        // Measure a clean baseline in the new look; glow scenes and old zooms cannot bias the face samples.
        const first = await buildProject(dest, { noRender: !!opts.noRender, noPreflight: true, noReview: true, boldMeasure: true });
        const dict = loadDictionary();
        const protectedPhrases = [...(dict.terms || []), ...(dict.names || []), ...(dict.phrases || [])];
        const result = await restyleBold(base, { outDir: dest, protectedPhrases, render: first.output, picks: saved });
        writeJSON(path.join(dest, "plan.json"), result.plan);
        writeJSON(pickFile, result.picks);
        log(`bold look: ${result.plan.bold.groups.length} phrases, ${result.plan.bold.overlays.length} overlays`);
        const final = await buildProject(dest, { noRender: !!opts.noRender });
        if (final.output) console.log(final.output);
        return;
      }
      const { restyleGlow, loadIconLibrary, glowIconDir, carryProjectAudio } = await import("./glow.mjs");
      const src = path.resolve(positionals[0]);
      const plan = readJSON(path.join(src, "plan.json"));
      if (plan.bold || plan.style.bold?.enabled) {
        delete plan.bold;
        plan.style.bold = { ...plan.style.bold, enabled: false };
        plan.style.glow = { ...plan.style.glow, enabled: true };
      }
      plan.style.glow = { ...loadPreset(plan.preset).glow, ...plan.style.glow };
      if (plan.behind?.src && (!plan.behind.file || !fs.existsSync(plan.behind.file))) {
        const file = path.join(src, "project", plan.behind.src);
        if (fs.existsSync(file)) plan.behind.file = file;
      }
      const render = path.join(src, "renders", `${plan.name}.mp4`);
      const dest = path.resolve(opts.out || `${src}-glow`);
      // A restyle run again keeps Claude's picks unless --repick.
      const pickFile = path.join(dest, "glow-picks.json");
      const saved = !opts.repick && fs.existsSync(pickFile) ? readJSON(pickFile) : null;
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(src, dest, { recursive: true, filter: (f) => !/[\\/](renders|project|covers)$/.test(f) });
      carryProjectAudio(src, dest, plan);
      const library = loadIconLibrary(opts.icons || glowIconDir());
      log(`restyle: ${library.length} 3D icons`);
      const { plan: next, picks, reply } = await restyleGlow(plan, { render: fs.existsSync(render) ? render : null, library, picks: saved, outDir: dest });
      writeJSON(path.join(dest, "plan.json"), next);
      writeJSON(path.join(dest, "glow-picks.json"), picks);
      // What Claude asked for against what the checks and pacing kept, so a sparse reel can be traced.
      if (!saved) writeJSON(path.join(dest, "glow-reply.json"), reply);
      const asked = ["features", "icons", "overlays", "scenes"].map((k) => `${(reply?.[k] || []).length}/${(picks[k] || []).length} ${k}`);
      log(`restyle: Claude picked/kept ${asked.join(", ")}; title ${next.hook?.place?.depth && next.behind ? "behind the head (depth)" : "in the usual spot"}`);
      log(`restyle: ${picks.features.length} feature lines, ${next.icons.length} icons, ${next.glowOverlays.length} overlays, ${next.glowScenes.length} scenes (${next.glowScenes.map((sc) => sc.type).join(", ")})`);
      const r = await buildProject(dest, { noRender: !!opts.noRender });
      if (r.output) console.log(r.output);
      return;
    }
    case "check": {
      const { opts, positionals } = parse(rest, { fix: { type: "boolean" }, help: { type: "boolean", short: "h" } });
      if (opts.help || !positionals[0]) return console.log(USAGE);
      const { masterCheckText } = await import("./master-check.mjs");
      const result = await checkProject(positionals[0], { fix: opts.fix });
      process.stdout.write(masterCheckText(result));
      if (result.status === "fail") process.exitCode = 1;
      return;
    }
    case "build": {
      const { opts, positionals } = parse(rest);
      const r = await buildProject(positionals[0] || ".", opts);
      if (r.output) console.log(r.output);
      return;
    }
    case "carousel": {
      const { opts, positionals } = parse(rest, { out: { type: "string" }, slides: { type: "string" }, images: { type: "string" }, families: { type: "boolean" }, "no-families": { type: "boolean" }, force: { type: "boolean" }, help: { type: "boolean", short: "h" } });
      if (opts.help || !positionals[0]) return console.log(USAGE);
      if (opts.noFamilies) opts.families = false;
      const files = await makeCarousel(positionals[0], opts);
      console.log(path.dirname(files[0]));
      return;
    }
    case "slides": {
      const { opts, positionals } = parse(rest, { brand: { type: "string" }, out: { type: "string" }, sample: { type: "boolean" }, help: { type: "boolean", short: "h" } });
      if (opts.help || (!opts.sample && !positionals[0])) return console.log(USAGE);
      const { renderSlides, renderSlideSamples } = await import("./slides.mjs");
      const files = opts.sample
        ? await renderSlideSamples(opts.out || "slides-samples")
        : await renderSlides(readJSON(path.resolve(positionals[0])), { brand: opts.brand, outDir: opts.out });
      files.forEach((file) => console.log(file));
      return;
    }
    case "photo-finish": {
      const { parsePhotoFinishArgs, finishPhotoSet } = await import("./photo-finish.mjs");
      const opts = parsePhotoFinishArgs(rest);
      if (opts.help || !opts.files.length || !opts.outDir) return console.log(USAGE);
      const result = await finishPhotoSet(opts.files.map((file) => path.resolve(file)), {
        outDir: path.resolve(opts.outDir), grade: opts.grade, intensity: opts.intensity, grain: opts.grain,
      });
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else result.outputs.forEach((file) => console.log(file));
      return;
    }
    case "photo-score": {
      const { parsePhotoScoreArgs, photoScoreRows } = await import("./photo-finish.mjs");
      const { detectPhotos } = await import("./photos.mjs");
      const opts = parsePhotoScoreArgs(rest);
      if (opts.help || !opts.files.length) return console.log(USAGE);
      const rows = photoScoreRows(await detectPhotos(opts.files.map((file) => path.resolve(file))));
      if (opts.json) console.log(JSON.stringify(rows, null, 2));
      else for (const row of rows) console.log(`${row.file}\toverall ${row.overall ?? "unavailable"}\tutility ${row.utility}\tfaces ${row.faceCount}\tsharpness ${row.sharpness ?? "unavailable"}\tluma ${row.luma ?? "unavailable"}`);
      return;
    }
    case "preflight": {
      const { opts, positionals } = parse(rest, { dir: { type: "string" }, brand: { type: "string" }, history: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } });
      if (opts.help || !positionals[0]) return console.log(USAGE);
      const specFile = path.resolve(positionals[0]);
      const spec = readJSON(specFile);
      const history = opts.history ? readJSON(path.resolve(opts.history)) : null;
      const { preflightSlides } = await import("./preflight.mjs");
      const result = await preflightSlides({
        spec,
        files: preflightFiles(spec, opts.dir || (!spec.out_dir && !spec.outDir ? path.dirname(specFile) : undefined)),
        brand: preflightBrand(opts.brand),
        history,
        options: { specDir: path.dirname(specFile) },
      });
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else {
        for (const slide of result.slides) for (const item of slide.problems) console.log(`slide ${slide.index}: ${item.code}: ${item.message}`);
        console.log(`verdict: ${result.verdict}`);
      }
      if (result.verdict !== "schedule") process.exitCode = 1;
      return;
    }
    case "policy": {
      const { opts, positionals } = parse(rest, { json: { type: "boolean" }, slides: { type: "boolean" }, help: { type: "boolean", short: "h" } });
      if (opts.help || !positionals.length) return console.log(USAGE);
      const { policyProblems, POLICY_FILE } = await import("./policy.mjs");
      const text = positionals.map((p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : p)).join("\n");
      const problems = policyProblems(text, { slides: !!opts.slides });
      if (opts.json) console.log(JSON.stringify({ policy: POLICY_FILE, ok: !problems.length, problems }, null, 2));
      else console.log(problems.length ? problems.map((p) => `policy: ${p.id}: ${p.reason}`).join("\n") : "policy: ok");
      if (problems.length) process.exitCode = 1;
      return;
    }
    case "grid-check": {
      const { opts, positionals } = parse(rest, { new: { type: "string" }, recent: { type: "string", multiple: true }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } });
      if (opts.help || !opts.new) return console.log(USAGE);
      const { gridCheck } = await import("./grid-check.mjs");
      const result = await gridCheck({ newFile: path.resolve(opts.new), recentFiles: [...(opts.recent || []), ...positionals].map((file) => path.resolve(file)) });
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else {
        for (const check of result.checks) for (const note of check.notes || []) console.log(`${check.code}: ${check.verdict}: ${note}`);
        for (const note of result.notes || []) console.log(`note: ${note}`);
        console.log(`verdict: ${result.verdict}`);
      }
      if (result.verdict !== "schedule") process.exitCode = 1;
      return;
    }
    case "review": {
      const { opts, positionals } = parse(rest, { from: { type: "string" }, to: { type: "string" }, quality: { type: "string" }, help: { type: "boolean", short: "h" } });
      if (opts.help || !positionals[0]) return console.log(USAGE);
      const { renderReview } = await import("./review-range.mjs");
      const r = await renderReview(path.resolve(positionals[0]), { from: opts.from, to: opts.to, quality: opts.quality || "draft" });
      console.log(r.output);
      return;
    }
    case "gate": {
      const { opts, positionals } = parse(rest, { json: { type: "boolean" }, "no-fix": { type: "boolean" }, help: { type: "boolean", short: "h" } });
      if (opts.help || !positionals[0]) return console.log(USAGE);
      const workDir = path.resolve(positionals[0]);
      const { runTextcheck } = await import("./textcheck.mjs");
      const { runGate } = await import("./gate.mjs");
      await runTextcheck(workDir);
      let result = await runGate(workDir, opts.noFix ? { rules: { ...(await import("./gate.mjs")).GATE_RULES, maxRounds: 0 } } : {});
      if (result.verdict === "fix") {
        fs.writeFileSync(path.join(workDir, "plan.json"), JSON.stringify(result.plan, null, 2));
        await buildProject(workDir, { gateRound: 1, gateFixes: result.fixes });
        result = JSON.parse(fs.readFileSync(path.join(workDir, "gate.json"), "utf8"));
      }
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else console.log(fs.readFileSync(path.join(workDir, "gate.txt"), "utf8").trimEnd());
      if (result.verdict !== "ok") process.exitCode = 1;
      return;
    }
    case "textcheck": {
      const { opts, positionals } = parse(rest, { json: { type: "boolean" }, help: { type: "boolean", short: "h" } });
      if (opts.help || !positionals[0]) return console.log(USAGE);
      const { runTextcheck } = await import("./textcheck.mjs");
      const result = await runTextcheck(positionals[0]);
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else {
        result.notes.forEach((note) => console.log(note));
        console.log(`verdict: ${result.verdict}`);
      }
      if (result.verdict !== "schedule") process.exitCode = 1;
      return;
    }
    case "youtube": {
      const { opts, positionals } = parse(rest, { ...EDIT_OPTIONS, next: { type: "string" } });
      if (opts.help || !positionals[0]) return console.log(USAGE);
      const { makeYouTube } = await import("./youtube.mjs");
      const r = await makeYouTube(positionals[0], opts);
      if (r.output) console.log(r.output);
      return;
    }
    case "usage": {
      const { readUsage, usageReport } = await import("./usage.mjs");
      process.stdout.write(usageReport(readUsage()));
      return;
    }
    case "clips": {
      const { opts, positionals } = parse(rest, { ...EDIT_OPTIONS, count: { type: "string" }, "plan-only": { type: "boolean" }, replan: { type: "boolean" }, "auto-hook": { type: "boolean" }, "no-layout": { type: "boolean" }, picker: { type: "string" }, only: { type: "string" } });
      if (opts.help || !positionals[0]) return console.log(USAGE);
      const r = await makeClips(positionals[0], opts);
      for (const c of r.clips) if (c.output) console.log(c.output);
      return;
    }
    case "cover": {
      const { positionals } = parse(rest, { help: { type: "boolean", short: "h" } });
      const wd = path.resolve(positionals[0] || ".");
      const plan = readJSON(path.join(wd, "plan.json"));
      console.log(await makeCover(wd, plan, { handle: plan.style?.carousel?.handle || "" }));
      return;
    }
    case "hooks": {
      const { opts, positionals } = parse(rest, { seconds: { type: "string" }, quality: { type: "string" }, help: { type: "boolean", short: "h" } });
      if (opts.help || positionals.length < 2) return console.log(USAGE);
      const outs = await renderHookVariants(positionals[0], positionals.slice(1), { seconds: parseFloat(opts.seconds || 4), quality: opts.quality || "draft" });
      outs.forEach((o) => console.log(o));
      return;
    }
    case "render": {
      const { opts, positionals } = parse(rest);
      console.log(await renderProject(positionals[0] || ".", opts));
      return;
    }
    case "transcribe": {
      const { opts, positionals } = parse(rest);
      if (!positionals[0]) return console.log(USAGE);
      const input = path.resolve(positionals[0]);
      const out = path.resolve(opts.output || `${path.basename(input, path.extname(input))}.words.json`);
      const preset = loadPreset(opts.preset);
      const dict = loadDictionary(opts.dictionary);
      let words = await transcribe(input, {
        engine: opts.engine || preset.transcribe.engine,
        model: opts.model || preset.transcribe.model,
        language: opts.language || preset.transcribe.language,
        prompt: (dict.terms || []).slice(0, 40).join(", "),
        out,
        hyperframesBin: hyperframesBin(),
      });
      words = applyCorrections(words, dict.corrections);
      // Same shape the pipeline saves, so a later `reel edit --transcript` keeps the engine and the source check.
      let sourceStat = null;
      try { const st = (await import("node:fs")).statSync(input); sourceStat = { size: st.size, mtimeMs: Math.round(st.mtimeMs) }; } catch {}
      let engine = null;
      try { engine = JSON.parse((await import("node:fs")).readFileSync(out, "utf8")).engine || null; } catch {}
      writeJSON(out, { source: input, sourceStat, engine, words });
      log(`${words.length} words → ${out}`);
      return;
    }
    case "presets": {
      for (const p of listPresets()) {
        const x = loadPreset(p);
        console.log(`  ${p.padEnd(14)} captions ${x.captions.enabled ? `${x.captions.wordsPerLine}/line @${x.captions.position}` : "off"}, hook ${x.hook.enabled ? "on" : "off"}, zooms ${x.zooms.enabled ? "on" : "off"}, silence ${x.cuts.silence}, bad takes ${x.cuts.badTakes ? "on" : "off"}`);
      }
      return;
    }
    case "brand": {
      const { opts, positionals } = parse(rest, { css: { type: "boolean" }, check: { type: "boolean" }, help: { type: "boolean", short: "h" } });
      if (opts.help) return console.log(USAGE);
      const target = positionals[0];
      let authored = null;
      let tokens;
      if (target && fs.existsSync(target) && target.endsWith(".json")) {
        const raw = readJSON(path.resolve(target));
        const isBrand = raw.schemaVersion === 2 || raw.identity || raw.handle || (raw.colors?.text && raw.look);
        if (isBrand) { authored = raw; tokens = resolveBrandTokens({ brand: raw }); }
        else tokens = loadPreset(path.resolve(target)).brand;
      } else tokens = loadPreset(target).brand;
      if (opts.check) console.log(JSON.stringify(validateBrand(authored || tokens), null, 2));
      else if (opts.css) console.log(tokensCSS(tokens));
      else console.log(JSON.stringify(tokens, null, 2));
      return;
    }
    case "photos": {
      const { photosCommand } = await import("./studio-cli.mjs");
      return photosCommand(rest);
    }
    case "daily": {
      const { dailyCommand } = await import("./studio-cli.mjs");
      return dailyCommand(rest);
    }
    case "studio": {
      const { studioCommand } = await import("./studio-cli.mjs");
      return studioCommand(rest);
    }
    case "publish": {
      const { publishRoutineCommand } = await import("./studio-routine.mjs");
      return publishRoutineCommand(rest);
    }
    case "doctor":
      if (rest.includes("--release-only")) { if (!releaseOnly()) process.exitCode = 1; return; }
      return doctor();
    case "frames": {
      const { framesCommand } = await import("./frames.mjs");
      const code = await framesCommand(rest);
      if (code) process.exitCode = code;
      return;
    }
    case "progress": {
      const { progressCommand } = await import("./progress.mjs");
      const code = await progressCommand(rest);
      if (code) process.exitCode = code;
      return;
    }
    case "selfcheck": {
      const { selfcheckCommand } = await import("./selfcheck.mjs");
      const code = await selfcheckCommand(rest);
      if (code) process.exitCode = code;
      return;
    }
    case "key": {
      const { keyCommand } = await import("./key-paste.mjs");
      const code = await keyCommand(rest);
      if (code) process.exitCode = code;
      return;
    }
    case "checkin": {
      const { checkinCommand } = await import("./checkin.mjs");
      const code = checkinCommand(rest);
      if (code) process.exitCode = code;
      return;
    }
    default:
      console.log(USAGE);
      throw new Error(`unknown command: ${cmd}`);
  }
}
