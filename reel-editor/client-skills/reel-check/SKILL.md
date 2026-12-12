---
name: reel-check
description: Check that the Reel Editor system on this Mac is working. Use when the user types /reel-check, or asks "is my reel system working", "check my reels", "did my reel post", "why didn't my reel come out", or says a reel is stuck, missing or not posting.
---

# Reel check

This is a short pointer. The checks live in one place, the Content desk skill (`content-desk`), so there is one set of steps.

Follow the "Is everything working" part of the Content desk skill: run `reel selfcheck --json` (or `reel selfcheck --test-reel --json` for a full test), report in plain words, give the exact fix for each problem, and never change anything or post anything. Also say what is in progress right now.

If the Content desk skill is not installed, run `reel selfcheck --json` yourself, read each item's `name`, `ok`, `detail` and `fix`, and tell the user in short plain sentences. If a problem has no fix, tell them to message Greg.
