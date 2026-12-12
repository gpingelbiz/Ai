---
name: reel-editor
description: Edit a raw talking-head video into a finished reel on the local machine: Whisper transcript, silence and bad-take removal, Pingel Brand captions (3 words per line, Anton, gold keywords), 3-second hook title, magic zooms, HyperFrames render. Use when Greg drops a video and says edit it, caption it, clean it up, add zooms, or "magic" it.
---

# Reel Editor (self-hosted)

Run everything with the `reel` CLI in this folder (`node bin/reel.mjs` if it is not linked). No hosted service, no credits.

## Bold look

For Greg's vertical reels, `reel edit "<video>" --preset pingel-bold` selects the quiet/punch look beside glow. `reel restyle "<job>" --look bold` writes a separate `<job>-bold` job, keeps cuts and music, and replaces old glow direction. Default restyle remains glow. Direction is reused from `bold-picks.json`; `--repick` replaces it. `--no-render` builds without rendered face measurements, so check placement on the first real render.

Claude chooses inclusive word ranges for the argument, headline, punch spans, emphasis and optional overlays in one call. Code rebuilds every caption from `plan.words`; never add screen copy or numbers. `plan.bold.schemaVersion: 1` holds the headline, groups, argument, measured face/caption zones, accepted overlays and frame-based landing events. All timing and typography settings live under the personal preset's `bold` block. Overlay modules register in `src/bold-overlays.mjs`; they must honor its grounding, placement and seek-safe timeline contract. No client jobs, generated Greg images or compulsory graphics. Glow stays Greg's default.

### Proof folder

For bold only, read [the proof folder guide](docs/bold-proof.md) before adding screenshots. `bold.proof.manifest` defaults to `~/Reels/brand-assets/proof/manifest.json`; only approved local entries and approved `glossary.json` terms may be offered in the one planning call. `proof` selects an entry ID and claim word range; `define` selects a spoken term plus Greg's explanation range or an approved glossary term. Never write a definition or reconstruct proof. Code applies the existing evidence redaction patterns and manual masks, rejects clipped or sub-32 px source text, and stages only cleaned crops. Missing selected sources log once and omit the overlay. Cards hold 3.5 to 6 seconds with an eight-frame slide or cut. `math` selects two complete spoken number ranges and an operation; code computes exact simple results, cuts each line on its number, and places the panel beside the face above captions. Each kind has a hard cap of one through 30 seconds, two longer. Captions always remain. Existing `--repick` refreshes selections; there are no new CLI flags.

For real conversations, optional `speakers: [{from,to,speaker:"other",reason}]` marks other dialogue. Existing face turns override these marks when `bold.talk.gregPerson` explicitly identifies Greg's person index from left to right (default `null`, uncertain words stay Greg). Other captions use lighter gold, Greg uses bone, and groups never cross voices. An optional `topic` overlay chooses 4 to 7 transcript words and holds after the opening headline, only when the top safe area fits. `plan.bold.talk` records resolved ranges and their source.

Rare tools stay off by default: `bold.sticker.enabled` and `bold.payoff.enabled`. A sticker chooses a catalog `asset` ID and `purpose` (`prop` or `reaction`) in the existing call. Greg's preset owns `sticker.photosDir` and `iconsDir`; missing folders or unclear photos skip them. The native still-person helper cuts out real Greg photos, with job-local checks/cutout caching and selected PNGs in `project/assets/bold-extras/`. Never stage these for clients. Code enforces 220 to 320 px, 0.9 to 1.5 seconds, 6-frame entrance, 4-frame exit, ten-second spacing, two stickers and one reaction per reel. A `payoff` (`stack` or `burst`) requires a surviving punch `role:"payoff"`; one deterministic gold-coin decoration lasts about one second below captions. Captions remain visible. Only accepted stickers/payoffs get event-clock card/slam sounds. No emoji fonts or generated Greg images. No new CLI flags.

## Standard run

1. Confirm the input is a local file path. Drive or Dropbox links must be downloaded first.
2. Transcribe first so you can write the hook from the words:
   ```bash
   reel transcribe "<video>" -o videos/<name>/words.json
   ```
   Read `words.json`. Write a hook title: 4 to 8 words, Greg's voice (direct, no hype, no emojis), a claim or a contrast that makes the viewer stay. Open on the coach's situation and the sales system under the offer, never with AI. Never use a framework name (Ghost P&L, Five Rooms, The Swap, Closer Line, Wrong Scoreboard, Defend/Decide, A.C.R.A.): say the idea in plain words (Brand Guide v11, ~/automation/brand/brand-guide-v11.md).
3. Edit and render:
   ```bash
   reel edit "<video>" --out videos/<name> --hook "<your hook>"
   ```
   `words.json` from step 2 is reused automatically.
   Transcription is ElevenLabs Scribe (key in ~/.zshrc) with a Whisper second opinion. If the summary says `review: N spots to check`, read `videos/<name>/review.txt` and tell Greg each spot; fix the caption in `plan.json` when it is clearly wrong.
4. Read the summary lines: cuts removed, caption count, zooms. Then look at the render (`videos/<name>/renders/<name>.mp4`). Extract 3 or 4 frames with ffmpeg and check: hook readable, captions not covering the face, keyword highlights on the right words.
5. If something is off, edit `videos/<name>/plan.json` (caption text, `key` flags, hook text, zoom list) and run `reel build videos/<name>`. Do not hand-edit `project/index.html`; it is regenerated.

## Flags you will actually use

- `--silence slow|medium|fast` (default fast), `--no-bad-takes`, `--no-fillers`, `--no-cuts`
- `--cta "DM me"` for the call-to-action pop-up in the last 3 seconds, only on Offer, Sales or System reels, never on Story reels, never two asks on one reel. GHOST, SCALE, LEAKS and FREEDOM are retired (Brand Guide v11). `--cta-last`, `--cta-at`, `--cta-style pill|box|text`.
- Hook style is `headline` by default: words rise on a soft dark glow, one gold phrase, a gold rule under it. The gold phrase is picked automatically; mark it by hand with asterisks (`--hook "The *10 minutes* after a bad number"`). `--title-style gold|outline|box` are the older looks.
- The hook places itself: Apple Vision finds the face in the hook's frames and the hook goes above the head, or between the chin and the captions, shrinking the text if it must. Check the `hook placement:` summary line. `--hook-position` overrides it.
- With no `--hook`, the opening sentence is the hook and the caption lines that repeat it are hidden while it shows. A written hook is still better.
- `--hook-position 0.40` when the opening shot is wide and the default hook (22% from the top) would sit on the head
- Gold keywords are picked automatically when a line has no dictionary term; check them in the frames and fix `key` flags in `plan.json` if one is off. `--no-auto-keywords` turns this off.
- `--no-zooms`, `--no-hook`, `--words-per-line 4`, `--active-word`
- `--music <file>` (`--music-volume 0.12`), `--sfx` (ElevenLabs whoosh/pop, needs `ELEVENLABS_API_KEY`)
- `--voiceover script.txt --voice <id> [--replace-audio]` for narrated or faceless cuts
- `--canvas landscape` for YouTube, `--quality delivery` for the final export
- `--preset clean` for plain subtitles with none of the brand styling

## Post copy

After the render, write the caption, hashtags and hook options from Sandcastles:

```bash
node scripts/write-caption.mjs videos/<name> "<where the reel is>/caption.txt"   # the post caption only; hook ideas go to videos/<name>/post notes.txt
```

It runs Claude Code headless with only the Sandcastles hook and format lookups allowed, in the voice from `voice/greg.md`. No CTA unless `REEL_WATCH_CTA` is set. The drop folder does this on its own after every reel.

## Look

`--broll-engine runway` / preset `pingel-runway` / drop folder `Raw - Reel with Runway B-roll` make the b-roll as Runway video clips (src/runway.mjs, src/broll-runway.mjs; usage ledger in src/usage.mjs, `reel usage`). `reel youtube <recording>` and the `Raw - Full YouTube Edit` drop folder edit a whole long video for YouTube (presets/youtube.json, src/chapters.mjs, src/youtube.mjs; spec in docs/long-form-youtube.md). `reel clips <recording>` and the `Raw - Clips from Long Video` drop folder cut a long recording into reels with the full look but the outlined pop captions (the reveal style was unreadable over a printed shirt, 2026-11-09), the crop following whoever is talking and a split screen when two people trade lines (`src/speakers.mjs`). The drop folders split the looks: `Raw - Reel` is the classic look (`--no-graphics --caption-style pop --no-slams --no-annotate`), `Raw - Reel with B-roll` is the full look (cards with count-up stats, compare / bars / message / post cards and list icons, graded b-roll with an optional `--broll-cut flash|blur`, camera punch-ins with a jump-cut cadence between them, a cold open on the first still, climax-word slams, hand-drawn markers on the gold words, and CC0 sounds on the edits; `--no-cadence`, `--no-cold-open`, `--no-sounds` turn each off). By hand, the brand preset cuts in graphic cards (`--graphics`: stats, checklists, highlighted quotes, headlines, step diagrams, written by headless Claude from the transcript) and uses word-by-word reveal captions (`--caption-style reveal`). Read `graphics.json` after an edit and check every card says only what Greg said (numbers with their qualifiers). `--no-graphics` / `--caption-style pop` give the earlier look.

Every reel also goes through four quality stages (README "Studio sound, the caption word fix, preflight and text behind you"): studio sound (`src/studio.mjs`: DeepFilterNet3 denoise via the `deep-filter` binary from `scripts/install-deepfilter.sh`, then de-click, de-ess, phrase leveler, -16 LUFS; `--no-studio`; the log line says whether the binary ran), the caption word fix (`src/correct.mjs`: headless Claude corrects only mis-heard dictionary `terms` / `phrases` / `names`, numbers and homophones, text only, refused when it would change over 8% of the words; `--no-fix-words`) followed by ElevenLabs forced alignment when the text changed or the words came from faster-whisper (`src/align.mjs`; `--align` / `--no-align`), the preflight on the finished file (`src/preflight.mjs`: loudness, true peak, black or static open, silence, length, captions over the chin, hook over the face, Instagram safe strip; `preflight.txt` next to `plan.json`, copied to the reel folder as `check this reel.txt` only when something is flagged; `--no-preflight`; never blocks delivery unless `preflight.strict`), and the hook behind the speaker (`src/behind.mjs` + `scripts/matte.swift`: Apple Vision person cutout as a VP9-alpha clip layered over the hook in a wrap that mirrors the footage moves; on in `pingel-brand` and `pingel-runway`, off in the classic `Raw - Reel` folder; `--behind` / `--no-behind`). `--pace fast` (or `#fast` in a dropped file name) adds the measured short-form pacing (`presets/pace-fast.json`). `reel clips` picks moments with labelled clean edges (`src/moments.mjs`; `clips-picker.json` has the raw picks, `--picker legacy` the old picker). Every render is also watched by Claude from frames (`src/watch.mjs`, `--no-review`), and its findings land in `preflight.txt` with times; verify each on the real frame before acting, it never changes the reel. `npm run test:golden` checks six fixed frames after any change to the composer. When a reel looks or sounds off, read the `[reel]` lines for `studio sound:`, `caption fix:`, `word timing:`, `hook behind you:`, `watched:` and `preflight:` first.

Runway and Codex b-roll share literal-subject picks, ranked word timing, safety rules and daylight framing (`src/broll-runway.mjs`). Weapon lines stay on the speaker. The Codex folder uses `pingel-brand`: `broll.animate: false`, `stock: ["pexels", "pixabay"]`, `library: true`. Try the approved library first, filmed stock second, and draw a Codex still only as the final fallback. This route never calls Runway for animation or sound. The Runway folder uses `pingel-runway`: `library: true`, `stock: []`, `animate: true`. Try the library before buying a generation; retain the existing Runway models, prompts, checks, sound, journal and caps. Clients default to library/stock off unless their brand explicitly opts in.

### Free stock and clip reuse

Read `PEXELS_API_KEY` / `PIXABAY_API_KEY` from the environment or `.env.local`; missing keys skip the provider with one warning per reel. Never log keys. The watcher imports both prefixes from `~/.zshrc`. Follow [Pexels video API docs](https://www.pexels.com/api/documentation/) and [Pixabay video API docs](https://pixabay.com/api/docs/). Search `stockQuery` (2–4 plain subject/action words), then `shows` alone, Pexels portrait first then any. Cache responses 24 hours under `<REEL_CACHE or ~/.cache/reel-editor>/broll-stock`; `broll.stockMaxSearches` defaults to 6 requests total per reel. Persist rate-limit headers and provider cooldowns; never immediately retry a 429 or bulk-download footage.

Inspect a single numbered thumbnail sheet blind before naming the required subject. Claude may choose `none`. Reject human faces, text, logos, watermarks, uncertain identity and unsafe readings with the spoken context. Download only the chosen candidate; centre-crop to 720x1280, 30 fps, no audio. Full-source and exact-trim motion/event checks must pass, including a complete event before the cut. A landscape subject outside the centre crop is rejected. Allow one different candidate after failure, then draw the Codex still. Keep selection evidence in `broll/stock-*`.

`REEL_BROLL_LIBRARY` defaults to `<REEL_CACHE or ~/.cache/reel-editor>/broll-library`. Both enabled folders save accepted moving clips with subject/action, provenance, approval and use history. Recheck every library clip against the new words and trim. Exclude the previous ten distinct reel work folders and any clip already used in this reel. Retain original stock licence details or Runway task IDs in the library, each shot's `licence` in `broll/broll.json`, and `broll credits.txt` in the work folder. Captions and delivery contents stay as they are.

For comparisons use `scripts/runway-bakeoff.mjs --picks picks.json --out <dir> --stage stills --images gen4_image,nano_banana_2.1 --max-credits 260`, then `--stage videos --still gen4_image --videos gen4_turbo,kling3.0_standard,grok_imagine_1_5_lite --seconds 3 --last-frame --sfx --max-credits 260` with the same picks and output folder. No pipeline is run. Model-named assets, still comparison sheets, four-time frame sheets, `usage.json` and the shared ledger capture the comparison; the cap includes prior purchases in that output folder.

## Test look: pingel-v2

`--preset pingel-v2` (or `#v2` in a dropped file name; never on a client's reel or in the Runway folder) is the test look from the Oct 28 design teardown of 36 top niche reels (`~/Reels/research/design-teardown/DESIGN_SPEC.md`): sentence-case Inter captions at 65% that show the whole phrase and swap (`captions.dimFuture: false`, `animation: cut`), gold only on dictionary terms, a smaller hook (85 px, up to 12 words) in front of the speaker, base framing on (face 20% tall, centred 38% down), no cadence jump cuts, no cold open, less b-roll. Same brand colours. Judge it against the default look on at least 10 reels (3-second view rate, average watch). The hook in front of the speaker is measured in the page and moved up (then shrunk) so it never reaches the head.

## Add-ons: cutouts, b-roll layouts, motion, icon pops

On in `pingel-brand`, so `pingel-v2`, `pingel-runway` and client brand kits (which build on it) get them too, drawn in their own colours; a calm brand (`look.pace: "calm"`) keeps plain slams, no icons and no bumps (`CALM` in `src/brandkit.mjs`). Off in `_defaults`. Each logs one `[reel]` line saying what it placed or why it skipped.
- Pop-out slam (`slams.popout`, `src/cutouts.mjs`): the reel's strongest slam word gets a Vision cutout of its window; the room behind Greg dims and blurs with an accent glow, Greg gets a thin outline, and the word sits behind his head. `scripts/matte.swift --grid` writes an occupancy grid so the word is placed where the head covers at most `maxCovered` (6%) of it, else above the head. `max: 1` per reel.
- B-roll layouts (`broll.layout`, `src/layouts.mjs`): `full` (the old cutaway), `window` (picture in picture beside the head, or above it when the head is centred), `split` (b-roll top half, Greg bottom half), `cutout` (Greg cut out over the b-roll), `mix` (window, cutout, split in turn; what does not fit becomes the cutout), `full-split` (short full-screen cutaways, and with two or more the one with the most room is held `broll.hold` seconds, default 5, as a split; a split that does not fit becomes a normal full cutaway). Greg's preset uses `full-split` since 2026-10-29: a study of 107 top reels found full-screen cutaways first, held splits second and b-roll behind the speaker never (`~/Reels/research/2026-10-29-broll-layouts`). His cold open (a still behind him for the first 0.6 s) is off for the same reason; `--cold-open` turns it on for one reel.
- Motion (`motion.impact`, `motion.drift`, `src/motion.mjs`): a 2+4-frame bump on the footage when a card or slam lands, and a slow 3% push on stretches of 6 s or more with no punch-in or cut. `--broll-cut whip` (not on by default; each card look picks its own cut) slides into and out of b-roll with a horizontal blur and a whoosh.
- Icon pops (`icons`, `src/icons.mjs`, Lucide icons in `assets/icons`, ISC): a gold disc with an icon beside the head on the word Greg says (money, calls, texts, minutes, booked, closer, jail, family, Zoom and more in `ICON_MAP`), at most 4 per reel, 6 s apart, never on a card, slam, cutaway or the hook.

For sound synchronization, `src/event-clock.mjs` aligns measured SFX peaks to declared visual landings at the plan's fps. New looks can call `eventClock({ landAt, sfx: "slam.wav", fps }).start`. Typing uses the `attack` anchor. `node scripts/sync-check.mjs <render.mp4> <plan.json> [--boxes boxes.json]` checks audio against its source waveform and reports frame-difference visual candidates without a browser; boxes map cue IDs to `{x,y,w,h}`. Treat uncertain measurements as inspection points. Existing saved audio tracks keep their saved times until regenerated.

## Ear check

On in Greg's own looks (`pingel-brand` and what builds on it), off everywhere else including client brands. Hears a short window around every cut edge and every stretched word, moves an edge outward or cuts out a collapsed retake when it safely can, and flags the rest for a second, isolated hearing after the render; a confirmed leftover repeat holds and re-edits once with it cut, a confirmed missing number, negation or early word holds outright, anything else is a note under `master-check.txt`'s `ear-check` warning. `REEL_EAR_CHECK=0` turns it off for one edit; the reel then comes out exactly as it would with the preset switch off. `earcheck.json` in the work folder has the detail; `node scripts/ear-scan.mjs <workdir> [video]` re-runs the after-render pass by hand. Method credit (ground-truth a cut with a short, isolated re-transcription): `louisedesadeleer/cut-video` (MIT).

## Card looks

Cards take a per-reel look picked by Claude from the topic (`src/looks.mjs`: receipts, phone, fieldnotes, gregcard, briefing, press, shopfloor, blueprint, casefile, redline, glass), never one of the last three; `--look <id>` / `#look:<id>` sets it. `node scripts/looks-preview.mjs --footage <video>` shows them all. The look also sets the hook treatment, the gold-word marker, the slam style, the b-roll grade and cut, and the camera move (`THEMES` / `applyTheme`; glass keeps the preset's own); captions never change, and `--zoom-style` / `--broll-cut` win. `node scripts/themes-preview.mjs --footage <video> --still <broll.png>` shows every look's whole theme.

Brand looks (`src/brandlooks.mjs`, from the women-coach reel research in Julee Gracey's notes): `atelier` (cream editorial card, hairline frame, serif in sentence case, italic keyword on an accent band), `note` (Instagram-style white line boxes that pop on, the keyword in an accent box) and `serifonlife` (the serif straight on the video). Calm motion, hard cuts, the accent only as a fill or a line, the brand's own fonts ("Look Serif" / "Look Sans", plus `fonts/DisplayItalic.ttf`, which `client.mjs` and `brand-kit.mjs` fetch). They are opt-in: a brand file's `looks.only` lists the looks its reels may use, and Greg's presets never get them. `looks-preview.mjs --preset <theirs> --cards <their five cards.json>` shows only the looks a preset can use. A preset on the brand looks also gets the quiet house pieces: the phone look's labels in ink with serif headings, and the name tag as a serif credit. `look.captions: "quiet"` gives their captions the body font at 600, no outline, the keyword in an accent box. `#hookreel` in a file name (or `--hook-seconds reel`) keeps the hook up for the whole reel: one-liners, and the title strip on podcast and stage clips.

## VSL sales videos

Drop a recording into `~/Desktop/Reels/Raw - VSL Editor` (shortcut to `~/Reels/raw-vsl`). Each client's `~/Desktop/Reels/Clients/<Name>/Raw - VSL Editor` points to that client's `raw-vsl`. Re-run the installer to add Greg's shortcut and watcher path; re-run `node scripts/client.mjs add their-brand.json` for an existing client's shortcut and launchd path. The scanner also creates `raw-vsl` in existing client roots.

VSL always uses `--preset vsl --canvas landscape`: clean sentence-case lower-band captions, gentle silence cuts with at least 0.35 s of breath between phrases, false-start/retake removal, closing words preserved (`cuts.signOff: false`), and a 2 s final hold from the source when available. Leave at least 2 s of footage after the final word when recording. Client colors and fonts come from the active client `REEL_PRESET`; hooks, music, zooms, reel CTAs and the Instagram hook/post-copy pass are off. Short-form filename tags are ignored in this folder.

Name the recording with its VSL Builder project id, for example `2026-sample-offer.mov` or `take-1 #vsl-2026-sample-offer.mov`. Lookup searches `${REEL_VSL_PROJECTS:-~/Clients}/*/vsl/projects/<project-id>/04-script/`, uses the newest `final_script` line in `approvals.jsonl`, and otherwise selects the highest `script.vNNN.md`. Duplicate project ids across clients are treated as ambiguous. Without a match, the edit has no cards and the delivered folder includes `No script found.txt` with naming instructions.

Finished videos land in a new `<date> VSL <n>/` under the usual delivery root (Desktop/Reels after install, or the client's Desktop root). Script sections supply `chapters.txt` beside the video, in `mm:ss S1 Title` format, from the planner's `vsl-sections.json` on the finished timeline. Work files stay in `~/Reels/videos/<name>-vsl/` (or the client's `videos/`). `REEL_WATCH_RAW_VSL` overrides Greg's input folder. Originals stay in the drop folder; rename to retry.

By hand: `reel edit recording.mov --preset vsl --canvas landscape [--script script.md]`. Script parsing, alignment and SCREEN cards are supplied by the VSL script planner; `graphics.scriptOnly` prevents automatic card planning, and cards leave the first 2 s and last 2.5 s clear.

## Stitch clips

On Greg's editing Mac, drop one reel's clips into a subfolder of `~/Reels/raw-stitch` using `Raw - Stitch Clips` on the Desktop. Hosted clients have the same shortcut in their own Desktop folder. Loose clips make one reel and move into `Used/<reel name>` after delivery. Client kits do not install this folder.

Order is remembered across drops. Clips arriving together use filming time, then file birth time. If every filename starts with a number, numbers win: `1.mov`, `2.mov`, `10.mov`. To fix the order, number every clip. Adding, removing or numbering clips makes a new edit with cached analysis.

After all clips settle and 90 seconds pass without arrivals, `Order - check this.jpg` and `Order.txt` show their order, kept duration, first kept words, place letters and warnings. Rendering follows immediately. The sheet also lands in the finished `<date> Stitch <n>` Desktop folder. Held reels get `why it's held.txt` beside the clips.

```bash
reel stitch ./lesson --preset pingel-brand
reel stitch first.mov next.mov --preset /path/to/client/preset.json
reel stitch ./lesson --order ./order.json --no-render
```

Explicit CLI clips keep argument order. `--order` is a JSON array of every clip path, relative to that file. Edit flags carry through at 30 fps. `--no-deliver` keeps output in the work folder; `--no-render` writes the master and project only. Watched folder tags include `#nomusic` and `#broll`.

`REEL_WATCH_RAW_STITCH` changes Greg's input folder; `REEL_STITCH_QUIET` changes the 90 second wait. Reinstall the main watcher and rerun `scripts/client.mjs add` for existing hosted clients to add their shortcut and minute scan. Work and JSON stages live in `<work>/stitch/`. Captions are transcribed from the master. A manual edit can pass `--scenes <scenes.json>`.

**Best take of every line** (`stitch.takes.enabled`, on by default, off in `CLIENT_BASE`). A line said more than once, in different clips (the retake cutter still owns a repeat inside one clip), keeps only its best take: the most complete, fluent and in-character one, with the later recording winning a close tie or an outright number/negation change. Lines play in the order they first appeared, however many clips they borrow from; a run picked from the same clip stays one continuous cut. `Order.txt` lists every line said more than once under "Lines said more than once", with every take's clip and time. To use another take, drop a `Takes.txt` in the reel's folder: `L3=2` plays line 3's take from clip 2, `L3=all` keeps every take of that line, `L5=drop` leaves a line out, and a file holding just `all` turns picking off for that drop (today's full timeline). `--use L3=2` and `--drop L5` do the same for one run without writing the file. The method is rewritten in JavaScript from the best-take picker in `yerinsabraham/video-edit-skill` (Apache-2.0); see `src/VIDEO-EDIT-SKILL-LICENSE.md`.

## Clients

`node scripts/client.mjs add their-brand.json` sets up a client edited on this Mac: drop folders in `~/Desktop/Reels/Clients/<Name>/`, finished reels there too, everything in the client's brand (`src/clients.mjs`, `client.env` per client, scanned by the same `watch-folder.sh` under one lock). The Greg card look, Greg's Sandcastles watchlist and his CTA never reach a client. `client.mjs list` shows them.

## Content Studio (clients only)

A client's one folder (`~/Content Studio`) that makes their statics, carousels and reels and schedules them into THEIR Metricool every day, with no review: README "Content Studio". Never for Greg: his content engine and reel folders stay as they are. Build the kit with `node scripts/brand-kit.mjs <their-brand.json> --studio <their-brand-guide.md>`; their Mac runs `Install Content Studio.command` (photo folder, their Claude login, their Metricool brand via the Metricool connector on their claude.ai, image route: temporary link, Google Drive or Dropbox, posting times, launchd jobs). Commands: `reel daily` (fill open slots: job from their guide's pillar mix, copy in their voice, unused photos, `reel slides` in their brand, Made/ copy, schedule; `--dry-run`, `--no-publish`, `--day`, `--only`), `reel photos` (pool, skips, contact sheet, ledger), `reel studio status|reels|agents|init`. The sample client is `examples/content-studio` (fictional; copy it before running). Their voice, mix and never-do rules come from their own guide in `brand/`, never from `voice/greg.md` or Greg's brand guide.

## Brand kits

`node scripts/brand-kit.mjs <brand.json>` builds `dist/<Name> Reel Editor Kit.zip` with their look, fonts, words and voice built in (template `kit/brand-template.json`; fill it from their Brand & Messaging Guide). Never hand anyone a kit in Greg's look, and never edit someone else's footage in pingel-brand: client work uses the client's kit.

Per-brand options in the brand file's `look` (left out = Greg's behaviour): `hookCase` / `captionCase` `upper | sentence`, `hookSeconds` (seconds, or `"reel"` for one-line reels), `pace` `fast | calm` (calm: gentler silence cuts, a punch-in at most every 16 s, no jump cuts, no cold open) `coldOpen`, and `captionShadow` `soft | strong` (quiet and serif captions only: `strong` is a darker, tighter shadow for thin light type over light clothes or hair). A brand display font also replaces DM Serif Display in the briefing look and the serif hook. A client's Runway reel gets the pingel-runway timing (2.4-second shots, 3-second gaps) under their own look. After changing a client's brand.json, re-run `node scripts/client.mjs add <brand.json> --no-agent` so their preset updates without restarting their watcher.

The shared schema is in `docs/brand-tokens.md`; Greg's v2 source is `brands/pingel.json`. Inspect what any renderer receives with `reel brand [preset-or-brand.json]`, emit its CSS variables with `--css`, or list validation problems with `--check`. Old `kit/brand-template.json` files are upgraded in memory, so existing client kits keep working.

## Proof reels (cloned voice, no filming)

`reel proof [--count 3]` (README "Proof reels") is for coaches only (Greg 2026-11-25): it picks unused cards from `~/Reels/proof/coach-cards.json`, each with the build or fix behind it (add a text there only with its sourced note, never a sales rep's text, never one that shows a client's offer keywords), writes a script whose quotes are word for word from the cards, speaks it in Greg's VoiceStudio clone over a real photo of him and drops it in Raw - Reel with the cards paired, tagged `#aivoice` (Publish labels it AI-made). Read `~/Reels/proof/<name>/script.json` before calling it done; `--dry-run` writes only the script, `--script` reuses an edited one. Never pick family photos or photos with other people for `REEL_PROOF_PHOTOS`, never let a setup add a result the card does not show, never a client name. MacBook only (VoiceStudio). With the card library's specs it draws the receipts look (texts full screen, gold marker in time with the voice, no photo on screen, no dates); check `proof.json` the same way. Never let the hook add a detail the texts do not show either ("at night", "unprompted").

## Publish
**Auto post (client kits).** In a client kit, the setup page has an Auto post choice with three labels: "Off. You drag each finished reel into Publish." / "Drafts. Each finished reel goes to Metricool as a draft for you to look at." / "On. Each finished reel posts on its own." New kits start on Drafts; after about two weeks the client (or Greg) switches to On. Dragging into Publish is the Off choice, or a manual option on any choice. A `#hold` tag in the raw clip's file name keeps that one reel out of Auto post. A reel that fails a check still goes to Metricool as a draft, with the reason. Greg's own Macs are unchanged.

`Desktop/Reels/Publish` -> `~/Reels/publish`: whatever Greg drops there posts to Instagram through Metricool, one reel a day at the best time, via the scheduled task `reel-publish` (hourly :45) and `scripts/publish-folder.mjs` (scan, slot, serve/stop a Cloudflare quick-tunnel link, done/fail). The caption posts exactly as written in caption.txt. A reel with a failed preflight, a text check hold or no caption becomes a Metricool draft; a broken caption rule posts with a warning in Scheduled.txt; a failed master check is not posted. Never schedule from anywhere else, never edit the caption, never use the review tool.

## Cover

`reel cover <workdir>` builds the brand-token cover archetypes from Vision-scored real frames and exports reel, 3:4 grid, 4:5 feed, square, and landscape PNGs. `covers/manifest.json` records the chosen frame time and `grid-preview.png` shows it at phone-tile size beside recent covers. Proof/reaction is eligible only when the plan already has proof content; every other word comes from the hook or transcript. Tell Greg to upload Cover 1.

## Long recordings and hook tests

`reel clips <long video> --count 5` turns a live or training into scored reels (clips.json); `reel hooks <workdir> "A" "B"` renders the first 4 s per hook for a pick. Landscape sources are reframed to follow the face automatically. `scripts/publish.mjs <workdir> --media-url <link> --reviewer <email>` sends a reel to Metricool for Greg's approval (never auto-posts); reels with AI stills are flagged isAiGenerated.

## Music

Licensed tracks live in `~/Reels/music` (Desktop/Reels/Music). For a chat edit pass one with `--music`; the drop folders pick by mood and note the track in the work folder's `music.txt`. Never add music from anywhere else.

## B-roll and carousel

`--broll` on `reel edit` adds approved library/stock clips after the hook, with Codex stills as fallback in `pingel-brand` (no human faces or readable text); `reel carousel videos/<name> --out "<reel folder>/Carousel"` makes the IG carousel from the finished reel, reusing those stills. Both need the Codex CLI signed in and stop for 20 minutes after a rate limit. Check every still before posting: describe what is in it, and never present an AI image as real footage of Greg, a client or a real event.

`--motion-graphics` (with `--broll` and library or stock on; off in every preset) lets a line that names something concrete and has no real clip get a short animated graphic instead (`src/broll-motion.mjs`): Codex writes the CSS, markup and a `draw(t)` function, the editor builds the page, HyperFrames renders it, and it must pass motion, text reader and Claude checks or the speaker stays on screen. Flat shapes in the brand colours, only words and numbers he said, never faces, a fake screen or a logo. It calls neither Runway nor Higgsfield, does not trigger the AI label and never enters the clip bank. Evidence is in `broll/motion-*` (`graphic.mp4`, `verdict.json`, `timeline-1.png`).

The carousel writer can use checklist, compare, postcard and documentary-story families when the transcript genuinely supplies that structure. `--no-families` keeps the established photo/text composition for a reel; `--families` turns the family choice back on. Untyped saved slides always stay on the established renderer.

For scheduled carousels and statics, `reel slides <spec.json> [--brand brands/x.json] [--out <dir>]` accepts the content engine's existing `out_dir` plus `slides[]` contract and prints one PNG path per line. It supports the legacy photo, photosplit, phototop, splittop, cover, body, cta, static and static-light kinds, plus checklist, compare, postcard, notes, story, evidence, stat, steps, quote, cover-top, cover-doc, cover-card, cover-compare, cover-list, verdict, note and script. `*phrase*` uses the brand accent. `reel slides --sample --out slides-samples` renders every kind for both `brands/pingel.json` and the calm fixture; review those samples on a Mac with Chrome before changing the scheduled content engine over.

## Deliver

Put each finished reel in its own folder under `~/Desktop/Reels`: `<YYYY-MM-DD> Reel <n>`, numbered through the day (the drop folder keeps the count in `~/Reels/videos/reel-count-<date>`; bump it when you add one by hand). Inside: the MP4 named after its hook and `caption.txt` (the post caption from what the reel says, hashtags at the end), nothing else (Greg 2026-10-29); the hidden `.reel.json` / `.reel-features.json` stay for Publish and the analytics. The cover, b-roll stills, music pick, review.txt, preflight.txt and post notes.txt (hook ideas) stay in `~/Reels/videos/<name>`. A b-roll reel's folder is `<YYYY-MM-DD> Reel <n> with B-roll`; a carousel goes in `<YYYY-MM-DD> Carousel <n>` (count in `carousel-count-<date>`). The drop folders do the same: Desktop/Reels has `Raw - Reel`, `Raw - Reel with B-roll` and `Raw - Carousel`, and the folder a clip is dropped into decides which of the three it gets.


Give Greg the render path, the before/after duration, and anything that looked off (a mis-heard word, a caption on the face, a weak auto hook). Offer thumbnail-agent as the optional next step.

## Speaker reels

For client speaker reels use only `reel speaker`, the client's manifest and brand, and the [speaker operator workflow](docs/speaker-reel.md). Run init/index, candidates, plan, then hand-review complete source ranges before `draft <client> --version full`. The Desktop `--version full --draft` form runs the same render/review pipeline. Clean is default; `--captions` opts into burned speech captions. Core stories and real reactions remain intact; music needs a manifest licence. Never apply the daily-reel hook, generated B-roll, Greg preset or Publish instructions to this path.

Use `comments` to record consolidated client notes, edit/increment the plan and rebuild. Only after explicit client approval of that exact reviewed file, `approve <client> --version full --by "Client name"` records it. `deliver <client> --version full` requires cleared permissions and QC, and copies approved bytes to final/. Nothing posts automatically.
