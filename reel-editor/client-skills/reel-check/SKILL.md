---
name: reel-check
description: Check that the Reel Editor system on this Mac is working. Use when the user types /reel-check, or asks "is my reel system working", "check my reels", "did my reel post", "why didn't my reel come out", or says a reel is stuck, missing or not posting.
---

# Reel check

This skill tests the client's reel system and explains the result in plain words. It only looks. It never edits files or settings and never posts anything.

## Steps

1. Run `reel selfcheck --json` in the terminal.
2. If the user asked for a full test, or any editing tool check failed, run `reel selfcheck --test-reel --json` instead. The test makes a short sample reel in a temporary folder. It takes a few minutes. Tell the user that before you start.
3. Read the JSON. Each item in `checks` has `name`, `ok`, `detail` and `fix`.
4. If everything is ok, say "Your reel system is working" and name the last finished reel and when it came out.
5. If something is not ok, list each problem in this order: tools, folder watcher, drop folders, stuck clips, last reel, posting, test reel. For each one say what is wrong in one short sentence, then give the exact fix from the `fix` field.

## How to talk

- Short sentences. Plain words. No jargon. No dashes.
- Say "your Raw folder", not "the symlink". Say "the video tools", not "ffmpeg", unless the user asks.
- Do not guess a cause that the check did not report.

## Rules

- Never edit a file, change a setting, run the installer, or post anything for the user.
- Never run `reel studio health`. It sends a report to Greg. Use only `reel selfcheck`.
- If the user asks you to fix something, give them the fix step and let them do it.
- If a problem has no fix listed, or the fix did not work, tell them to message Greg. Do not give a phone number.
- If `reel` is not found, tell them to open a new Terminal window. If it is still missing, tell them to message Greg.
