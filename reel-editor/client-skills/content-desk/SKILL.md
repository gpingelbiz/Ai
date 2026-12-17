---
name: content-desk
description: One desk for all of the client's content. Use when the user types /content-desk or /reel-check, or asks "where is my reel", "how is my reel doing", "is it done yet", "what is in progress", "is everything working", "is my reel system working", "did my reel post", "why didn't my reel come out", or wants something fixed, for example "fix my reel", "the captions are wrong", "change the hook", "cut the end", "a word is spelled wrong", "the text covers my face", "redo this reel", "fix my carousel", "change slide 3", "wrong photo", "that isn't me", "the caption has a typo", "redo today's post", "fix my story".
---

# Content desk

This is the one place to ask about reels, long video clips, the YouTube edit, carousels, static posts and stories. It does three things: show where each piece is, check that everything works, and fix a finished piece.

Talk in short sentences and plain words. No dashes. Say "your Raw folder", not "the symlink". Say "the video tools", not "ffmpeg". Never upload a video, a photo or a post anywhere.

## 1. Where is it

Use this for "where is my reel", "is it done yet", "what is in progress".

1. Run `reel progress`. Read it back in plain words: each piece, its type, what it is doing now, step n of N, how long it has taken and about how long is left. Then the pieces that finished in the last 48 hours and how each ended.
2. If they want to watch, run `reel progress --follow`. It prints a line each time a piece moves on and stops when everything has finished (or after 30 minutes). Tell them each new line as it comes.
3. If a piece has been on one step more than 45 minutes, say so plainly, then do the check in part 2.
4. Result words: Ready means it is finished and waiting. Held for a check means it did not pass a check and was not sent anywhere; read its note (see part 3). Sent to Metricool as a draft means it is in Metricool and will not post until they schedule it. Scheduled means Metricool has it for that day and time. Failed means it did not finish; give the reason from the detail.

## 2. Is everything working

Use this for "is everything working", "check my reels", "did my reel post", "why didn't my reel come out" and /reel-check. It only looks.

1. Run `reel selfcheck --json`. If they asked for a full test, or an editing tool check failed, run `reel selfcheck --test-reel --json` instead. The test makes a short sample reel in a temporary folder and takes a few minutes. Tell them before you start.
2. Each item in `checks` has `name`, `ok`, `detail` and `fix`. `inProgress` lists what is being made now.
3. If everything is ok, say "Your reel system is working", name the last finished reel and when it came out, and say what is in progress (or that nothing is).
4. If something is not ok, list the problems in this order: tools, folder watcher, drop folders, stuck clips, reels in progress that are stuck on one step, last reel, posting, test reel. For each one say what is wrong in one short sentence, then give the exact `fix`. Do not guess a cause the check did not report.
5. Never run `reel studio health`. It sends a report to Greg. Use only `reel selfcheck`.

### Trends, stories and the brand guide

- For trends, run `reel studio trends status`. The studio refreshes two files each week in `.studio/trends/`. One comes from the client's own Sandcastles connection in Claude. The other comes from Instagram through Aside, which only reads posts. Daily carousels, static posts and stories use these files. The client can list up to 8 accounts in their space in `trends.accounts` in `studio.json`.
- New kits make one story a day for 11 AM once the brand guide is filled in. Older kits keep stories off until the client turns them on. Tell the client to set `stories.enabled` in `studio.json` to `true` to turn stories on or `false` to turn them off. Set `stories.slots` to `["11:00"]` for one story at 11 AM.
- If the client wants help with their brand guide, point them to `/brand-from-instagram` in Claude. It reads their Instagram, asks for accounts in their space and helps write or strengthen the guide.

## 3. Fix a finished piece

Use this when they want something changed on a reel, a clip, a carousel, a static post or a story.

### Find it and say which one

1. Reels and clips: run `reel progress --json`. Each finished item has `name`, `output`, `files`, `work` (the work folder) and `result`. Use the newest finished one unless they name another. Tell them which one you picked ("Your newest reel is X, finished at 2:10 PM. Is that the one?") and wait for a yes.
2. Posts (carousel, static post, story): the finished pieces are in the Made folder of the Content Studio, one folder per post, named like "2026-12-14 10.00 Carousel" followed by the hook. The folder holds Slide 1.png and so on (or Post.png, Story.png), caption.txt, and a hidden .post.json with the record. Scheduled.txt means it reached Metricool. The working files are in the studio's .studio/work folder under the post id (copy.json, spec.json, slides). Newest folder unless they name one. Say which one you picked and wait for a yes.

### Look before you change

1. Read the notes that came with it. For a reel: Check notes.txt and "Why it's held.txt" in its delivered folder, and review.txt (words to check), gate.txt and preflight.txt in its work folder. For a post: Not posted.txt, Scheduled.txt and any held report in Made.
2. To see a reel, run `reel frames "<reel file>"`. It writes a few small pictures to a new temporary folder and prints their paths. Open them and look. For a post, open the slide PNGs.
3. Say what you found in plain words, say what you plan to change, and wait for a yes.

### Fix a reel or clip, with these levers only

Work in the reel's own work folder (the `work` path). Never touch brand files, presets or settings. Never delete the original. Never move or post anything.

1. Before the first change, copy plan.json to "plan.before fix 1.json" (use the next number each time).
2. Caption words or spelling: in plan.json, find the line in `captions` (the render reads `captions`) and fix its `text` and the matching `words[].text`. If the plan also has `lines` or `proCaptionSource`, make the same change there. Caption height: change `y` on the lines. It is in pixels on a 1920 tall frame, counted from the top (the usual place is about 1248). Keep the caption well above 1600, where the bottom strip of Instagram's screen starts, and never lower it into that strip.
3. Hook text: change `hook.text` in plan.json. Use `*asterisks*` around the gold phrase.
4. Cut the start or the end, or cut a part that should go: re-run with a flag and no new transcription, because words.json is reused: `reel edit "<raw video>" --out "<work folder>" --end-at <seconds>` or `--end-after "<phrase>"`, or `--no-bad-takes`, `--no-cuts`, `--no-zooms`, `--no-layout`, `--hook "<text>"`, `--title-style <style>`, `--redact "word"`. The raw video is the path in the work folder's plan.json `input`; if it is gone, say so and stop.
5. Drop a card or a b-roll still that covers their face: remove that entry from `graphics`, `cards` or `broll` in plan.json.
6. Protect the original first. `reel build` has no output option: it always writes `renders/<plan name>.mp4` in the work folder and replaces the render that was there. The finished file the client got is a copy in a dated folder on their Desktop (or in Publish or Made), outside the work folder, so a rebuild cannot touch it. Check that: if the original finished file is the work folder's own `renders/<plan name>.mp4`, copy it first to "<name> original.mp4" in a folder outside the work folder and tell them where it is. Then run `reel build "<work folder>"` (the same goes for a `reel edit` re-run in step 4, which also writes that render).
7. Check it: `reel gate "<work folder>"`, then `reel check "<work folder>"`. Look at it again with `reel frames`. If the check holds it, read the reason and tell them. Do not hide a hold.
8. Copy the new `renders/<plan name>.mp4` next to the original as "<original name> fixed N.mp4", where N is the next number not already used in that folder (1, then 2, then 3). Use the folder the original is in now. Copy, never move, and never overwrite a file.
9. Tell them exactly where it is. Then say: the editor posts a reel by itself only when it finishes a new clip, so a fixed reel is not picked up automatically. To post it, they drag it into their Publish folder. If the first version is already in Publish, scheduled or posted, tell them to remove or replace that one in Metricool first so it does not post twice.

### Fix a carousel, static post or story

Never post anything new. Never delete originals. Never change Metricool. Work only on a copy.

1. Make a folder called "fixed 1" inside the post's Made folder (next time "fixed 2"). Copy the slides and caption.txt into it. Edit the copies.
2. Slide words: edit the slide text in a copy of the post's spec.json (from the work folder), then run `reel slides "<spec copy>" --out "<fixed folder>/slides"` and `reel preflight "<spec copy>" --dir "<fixed folder>/slides"`. Preflight must pass. Copy the new PNGs into the fixed folder as Slide 1.png and so on.
3. Caption or first comment: edit the copy of caption.txt. Run `reel policy "<fixed folder>/caption.txt"` and fix anything it flags.
4. Alt text: if you changed a slide, update the matching line in the copy of the record's altText so it still describes the slide.
5. Wrong photo: pick another unused photo from their Photos folder, put it on that slide in the spec copy and re-render. Never use a photo the check marked not usable. If the client says a photo is not them, run `reel photos not-me "<photo file>"` for that file, so it is never used again. Tell them first that it also deletes the file if it came from Apple Photos.
6. If the post is already scheduled in Metricool (Scheduled.txt says so), do not change Metricool. Say: "Open the post in Metricool with the link in Scheduled.txt, replace the pictures and the caption with the files in the fixed folder, and save it." There is no safe automatic way to swap a scheduled post.
7. If the post was not sent (Not posted.txt, or held), say the fixed version is in the fixed folder and the next daily run will not use it. They can put the fixed files into Metricool themselves.

### Keep a log

After every fix, add a few lines to fixes.txt in the work folder (for a post, in the fixed folder): the date, what they asked for, what you changed, the file you made, and whether it passed the check. If fixes.txt exists, read it first so you carry on from the last session.

### When it needs more than this

If the problem is not something these steps can change (a cut in the wrong place on every reel, a style that breaks, a render that fails), say plainly that it needs a code fix and that you cannot do it here. Tell them to message Greg with the reel name and what is wrong.

## Rules

- Never edit brand files, presets or settings. Never run the installer. Never post, schedule or move anything into Publish. Never delete an original.
- Never run `reel studio health`.
- If the user asks for something this desk cannot do, say so and give them the next step.
- If a problem has no fix listed, or the fix did not work, tell them to message Greg. Do not give a phone number.
- If `reel` is not found, tell them to open a new Terminal window. If it is still missing, tell them to message Greg.
