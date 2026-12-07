---
name: content-test
description: Turn a coach's raw clips into a ready-to-review content test (5 finished reels in their own branding, covers, a captions doc, and a "How the content system works" explainer) and put it in a Google Drive folder. Use when someone says "/content-test", "content test for @handle", "make reels from this Drive folder for <coach>", "run the content system test", or gives an Instagram handle plus a folder of clips. In a coach's own kit it runs on their own clips with their installed brand.
---

# Content test

One command turns a folder of raw clips into a finished content test. The code lives in the reel editor (`reel content-test`); this skill does the parts that need a person or a browser: the brand pull, the review, and the upload.

Two modes:
- **Prospect** (the operator runs it for a coach they want to win): needs the coach's Instagram handle and a link to their clips.
- **Mine** (a coach runs it on their own clips): uses the brand already installed in their kit. Never scrape Instagram in this mode.

Settings live in `~/.reel/content-test.json` (or `$REEL_CONTENT_TEST_CONFIG`): `browser`, `asideAccount`, `driveParent`, `folderTitle` (default `{name}: Content System Test`), `byline` (default empty), `outputRoot`, `hookPosition` (0.05), `broll` (false), `count` (5). Read it first. Use `reel` if it is on PATH, else `node <reel-editor>/bin/reel.mjs`.

## Hard rules

- The deliverable carries the coach's brand only. No operator name, logo or byline unless the settings `byline` says so.
- Hooks and captions use only what the clip says. A story the speaker tells about himself stays first person. No invented numbers, results, names or quotes. No dashes. Never "Yo".
- Nothing is shared or sent to the coach. The Drive folder stays private; the operator shares it.
- Browser work only through `aside repl`, one step per call, fresh `snapshot()` each call, check who is signed in first, return the tab to its original URL. Never `aside exec` or a bare `aside "<prompt>"`. If settings have no `browser`, skip every browser step.

## Steps

1. **Run folder.** `<outputRoot or the clients desktop folder>/<Name>/Content Test <YYYY-MM-DD>/`.
2. **Brand (prospect mode only).** If the coach already has a client profile (`~/Reels/clients/<slug>/brand.json` and `client.env`), use it. Otherwise load the `aside-browser` skill, open their Instagram, and read the profile, bio and the last 12 post captions and covers. Fill `kit/brand-template.json` fields only from what you saw (colors, fonts by look, audience, terms they repeat, sign-off, how their captions open). Write `brand.json`, a short `voice.md` (how their captions read) and `recent-posts.txt` (one line per recent topic) in the run folder. Then make the profile with `node <reel-editor>/scripts/client.mjs add` using `--no-agent` so no watcher or poster starts.
3. **Clips.** List the clip folder with the Google Drive connector. Write `sources.txt` in the run folder, one `Name <driveFileId>` line per video (or `Name <local path>` for local clips).
4. **Start.** `reel content-test new "<run>" --name "<Full Name>" --brand <brand.json> --client-env <client.env>` (or `--mine`), then `reel content-test run "<run>"`. Clips marked "needs browser download" mean the folder is not public: download them with the browser into `_source/` and rerun.
5. **Review.** The run stops at `REVIEW.html`. Read every pick: hook true to the clip, first person kept, caption in their voice, every red problem fixed. Edit `picks.json` or `captions/*.txt` directly. Show the operator the page unless they said to run straight through (`--straight`).
6. **Render.** `reel content-test run "<run>" --from render`. Any reel marked HELD by the master gate gets looked at (frame grab of the first 3 seconds) before it ships. Never deliver a HELD reel without saying so.
7. **Upload (needs `browser` and `driveParent`).** Create the Drive folder (title from `folderTitle`) with the Drive connector. Upload the two HTML docs (they become Google Docs) and the covers with the connector. Videos and anything over 10 MB go through the browser: `reel content-test serve "<run>"` in the background, then per file one `aside repl --account <asideAccount>` call on the already open Drive tab: fetch `http://127.0.0.1:8765/<file>` into a Buffer, click New then File upload, `waitForEvent("filechooser")`, `setFiles([{name, mimeType, buffer}])`, wait for the upload. Then stop the server and send the tab back.
8. **Verify.** List the Drive folder again, save it as JSON, run `reel content-test verify-upload "<run>" --listing <file>`. It must exit 0. Check the folder's permissions show only the owner.
9. **Report.** Give the operator the folder link, the 5 titles and hooks, any HELD or flagged item, and that the folder is not shared yet. Without a browser, give the local `deliver/` path and say to drag it into Drive.
