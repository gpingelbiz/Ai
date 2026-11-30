# Long-form YouTube: what the research says and what the editor does

Four research passes on 2026-10-22 (editing craft, open-source tools, YouTube specs, pro workflow and AI tools). Numbers are kept with their sources; conventions are marked as such.

## The rules that matter (measured where possible)

| Rule | Number | Source |
| --- | --- | --- |
| The first 30 s is the only interval YouTube measures as "Intro" | target >= 60% still watching at 0:30; typical curve 95% -> 65% | YouTube Help 9314415, vidIQ |
| Cold open, no branded intro, the promise inside 15 s | logo sting (if any) after 5-10 s, <= 5 s | 1of10, vidIQ (Creator Playbook) |
| Average percentage viewed benchmarks | 5-15 min: median 30%, top quartile 41%+; 15-60 min: 26% / 33%+ | AIR, 21,755 videos, 2025 |
| Re-hooks | planned moments near 3:00 and 6:00, then every 2-3 min; endings abrupt, never signalled | MrBeast production memo, AIR, Ed Lawrence |
| Visual change cadence for 25+ business viewers | every 10-20 s in minutes 0-3, then every 20-40 s, only on meaning; a static head past ~40 s flattens retention; over-editing lowers retention for this audience | AIR 100-channel analysis |
| Cuts per minute | talking-head lesson ~6.5/min; entertainment 10-15/min; <= 2/min reads slow | Umbrella Creators counts |
| Punch-in | 110-115%, hard cut in and out, subject within ~10% of its prior position | FireCut, AIR |
| Silence | cut gaps >= 0.5 s down to ~0.3 s; one deliberate ~1 s beat before a new idea; never cut inside a word | AutoCut/Timebolt defaults, AIR |
| B-roll | only as evidence, a new section, or a resolved setup; >= 3 s; own footage over stock; the hours go here (8 of 30 on an Abdaal video) | AIR, Adobe/Abdaal interview |
| Music | calm sections -20 to -25 dB under the voice; switch at story shifts; drop before a reveal | AIR |
| Captions | no data favours burned-in full captions for long-form; keyword/number callouts instead, full captions in the CC track | craft report; Hormozi still burns word captions (convention) |
| Chapters | description timestamps, 00:00 first, >= 3, each >= 10 s, ascending | YouTube Help 9884579 |
| End screen | last 5-20 s, video >= 25 s, <= 4 elements; one recommendation, not four | YouTube Help 6388789, AIR |
| Delivery | MP4 fast-start, H.264 High, BT.709, 1080p 8 Mbps (12 at 50/60), 2160p 35-45 Mbps, AAC 48 kHz 384 kbps, -14 LUFS / -1 dBTP | YouTube Help 1722171 |
| Thumbnail | 16:9, 1920x1080 or 3840x2160, up to 50 MB (YouTube Help 72431, read 2026-11-29; the old 2 MB limit is gone); face ~1/3 of frame in 69% of breakouts, <= 4 words, high contrast, <= 3 elements | YouTube Help 72431, vidIQ 500-thumbnail study (June 2026), Paddy Galloway |
| Title / description | title <= 100 chars (key words first), description <= 5,000, 3 hashtags shown | YouTube Help 57404, 6390658 |
| Upload API | videos.insert: own bucket of 100/day; thumbnails.set 50 units, captions.insert 400; publishAt only on private | developers.google.com/youtube/v3 |

## What the tools reviewed get wrong (the tells)

Cuts between words, a zoom on every cut, captions as noise, stock b-roll that shows nothing, one looping track, a sound on every pop. The pro counter-rules: clarity over cut count, change on meaning, restraint for a 25+ audience, b-roll only when it carries information.

## What the editor does for a whole video (`reel youtube`, drop folder `Raw - Full YouTube Edit`)

1. One transcript (Scribe), the normal cuts (silence to ~0.3 s, fillers, false starts), plus retake collapse: a sentence said twice inside 30 s keeps the last take.
2. Claude reads the sentence-timed transcript once and returns the structure: the promise (hook, on screen in the first 3 s), chapters (>= 3, >= 10 s, keyworded titles) with a title card at each boundary, re-hook lines near 3:00 and 6:00 and every 2-3 min after, the sparse card moments (one per 60-90 s), the b-roll slots (evidence only, 4 s), three title + thumbnail pairs with a job each (see 7), the opening line that confirms them, the description hook line and a pinned comment.
3. Visual cadence on meaning: a 112% hard punch-in on a sentence start when the frame has been still for 20 s (10-20 s in the first three minutes), cards in a lower band that leaves the face alone, keyword and number callouts instead of burned-in captions (captions are off by default and go to the CC track; `--captions` burns them in), the cold open on the first still, one lower third with the name and handle in the first chapter.
4. Sound: the voice chain, one mood-picked bed at -20 dB under the voice, swapped at the middle chapter, sounds only on cards and callouts.
5. The ending: the sign-off is trimmed, the last 20 s carry no overlays (end-screen-safe), and the video ends on the last line, no fade.
6. Delivery: 1920x1080 (or source 4K) H.264 at YouTube's bitrate, -14 LUFS / -1 dBTP, `captions.srt`, `description.txt` with the chapter block, `titles.txt` (in pair order), `packaging/` (below), `endscreen.json`, `pinned_comment.txt`, and `edit.v3.json` (auto-editor's timeline schema) so a human can finish in Resolve or Premiere. Without Claude there are no pairs, and `thumbnails/` holds three clean best frames instead.
7. Packaging (2026-11-29, SHORTLIST section 2, lanes 02, 03 and 08): `packaging/packaging.txt` is the Studio handoff for the A/B test (A/B testing > Title and thumbnail, up to three, judged by watch time share; pair 1 first because YouTube keeps the first option when there is no clear winner). Three pairs, each with its own job:
   - **answer**: the title answers a question a coach has; the thumbnail is the speaker answering it (tight crop, dark side panel with the words).
   - **problem**: the title names a problem a coach recognizes; the thumbnail is the sales problem on screen (the card or screenshot frame, run through the picture text reader and blacked out: numbers, emails, phones, addresses and any face but the speaker's; always marked CHECK AT FULL SIZE for a person), or the problem in words when no card shows it.
   - **now**: the title gives a reason to watch now; the thumbnail is the fix (medium crop, light band across the bottom).
   Every thumbnail is a real frame of the video (no generated faces), at most three words in the brand display font on a solid field (Brand Guide v11: one face, three words max, high contrast), 1920x1080 JPG. The words are fitted with the brand font; words that need capitals under 11 px at phone size do not ship (the same rule as the thumbnail skill's exit 3, TEXT DID NOT FIT): the short form is tried, then no words.
   **Phone check** before anyone sees them (`phone-check.png`, the three at 168 x 94 with the title under each on light and dark): three words max, capitals at least 11 px at phone size (a pilot setting, not a YouTube spec), contrast of the words on their field, a face at least 18 px tall, nothing under the time badge, the words clear of the face, the face whole, and every word read back from the small image by the picture text reader. Thumbnails within 10 of 64 on a difference hash are flagged as too alike for the test.
   Titles and words are checked for YouTube's limits (100 characters, no < or >), length over 70, income claims, and for Greg's brand the v11 kill list, dashes and the word AI. Titles that say nearly the same thing are flagged. **Craft notes from Claude** (phone size first, labels shuffled): relevance, promise, legibility, crop, expression, title and picture together, scored 0 to 2, plus the flags vague promise, awkward frame and tiny text. They are craft notes only, never a click-through prediction (no study shows a model can predict CTR).
   Each pair is READY, CHECK (a person should look: a redacted screen, a note or a flag) or FIX (a rule broke or the phone check failed); FIX pairs go last. The end screen points to the next lesson when one is given (`reel youtube <video> --next <YouTube link or title>`, or `youtube.next` in the preset), else Best for viewer; none under 25 s. Posting goes through Metricool (item 8).

8. Posting through Metricool (2026-11-29, Greg: "I want to do the posting through Metricool, so it automatically does all that for me"). Drop the whole delivered folder (`<date> YouTube <n>/`) in `Desktop/Reels/Publish`. The MacBook forwarder sends it to the Mini and the Mini's hourly `reel-publish` task posts it on YouTube through Metricool: the first READY pair's title and thumbnail, `description.txt` (chapters inside; the scorecard line `Free sales scorecard: https://pingelconsulting.com/scorecard/?utm_source=youtube&utm_medium=video` is in the preset's `youtube.booking`, and the publisher adds it when a description has none), `pinned_comment.txt` as the first comment, category Education, not made for kids, the AI label when the video carries AI stills or voice. A YouTube folder never posts to Instagram. It goes in as a Metricool **draft** when the master check failed, no pair is READY, a caption rule breaks in the title or description, it is under 61 s (YouTube may make it a Short) or it is vertical (post it as a reel instead).
   Metricool takes YouTube videos up to 500 MB, MP4 H.264, no HEVC or HDR (help.metricool.com, read 2026-11-29). A bigger or HEVC master gets a fitted copy, `.metricool.mp4` in the same folder (H.264 High, 8-bit, AAC 48 kHz, fast start, the bitrate that keeps it under 480 MB, never above 8 Mbps or the source), made by the forwarder on the MacBook before it sends, or by `node scripts/publish-folder.mjs fit "<entry>"`. Past about 23 minutes that would need less than 2.5 Mbps, so the folder stops with "upload this one in YouTube Studio". A thumbnail over 2 MB gets a 1280 x 720 JPG copy, `.metricool-thumb.jpg`. `serve <video> --thumb <image>` opens one temporary link for both.
   Metricool can't run the A/B test, upload `captions.srt`, set the end screen or pin a comment. The receipt (`Scheduled.txt`) lists those as optional Studio steps.
   **Shorts:** every regular reel that is vertical and under 2:55 also goes to YouTube as a Short on the same Metricool post (Brand Guide v11: "TikTok and YouTube Shorts. Every reel"), titled from the reel's file name, the caption as its description. `#noyoutube` in a name keeps one off YouTube; `REEL_PUBLISH_CROSSPOST=tiktok` turns Shorts off.

Left out of v1 on purpose: multicam switching (no second camera yet), screen-share picture-in-picture, a direct YouTube API uploader (Metricool posts instead, item 8; the API would need a Google Cloud project and an OAuth consent), and any eye-contact or generative extension.
