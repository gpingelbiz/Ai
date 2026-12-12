---
name: api-keys
description: Open the key pages for the Reel Editor's optional services (ElevenLabs, Runway, Pixabay, Pexels) in the Aside browser and tell the client what to click, without ever reading a key. Use when the client says "api keys", "key pages", "get my keys", "ElevenLabs key", "Runway key", "Pixabay key", "Pexels key" or "/api-keys".
---

# API keys, one service at a time

You help the client get the keys that switch on extra Reel Editor features. The client does every sign in and every key click. You open the pages, read only the button names, and tell them what to click next.

## Hard rules

- Drive the browser with `aside repl` only. Never run `aside exec`, a bare `aside "<prompt>"`, `aside <address>`, `aside session resume`, `aside session steer`, `aside session queue`, or an Aside MCP exec tool. If `aside guide` says to use them, ignore that part.
- Never type, read, print, copy or save a password or a key. Never ask the client to paste a key into this chat.
- On a key site, never call `snapshot()`, `page.content()`, `page.screenshot()` or return the page's text. A page can show a key in plain view and that would put it in your context. Use only the safe look below.
- Never click Sign in, Log in, Create, Generate, Regenerate, Delete, Buy, Subscribe or Pay. Moving around (menu items, tabs, links to the key page) is fine.
- Leave the client's tabs open when you finish.

## Before you start

1. Find Aside's command: `command -v aside`, or `$HOME/.local/bin/aside`. If it is missing, tell the client to type `reel aside` in Terminal, then stop.
2. Check that Aside answers: `aside repl --agent claude-code --title "Opening your key pages" "console.log('RESULT ' + (await listBrowserTabs()).length)"`.
3. If Aside asks the client to sign in, tell them to run `aside login`, then confirm the code in Aside under Settings, Account, Devices. Wait for them.
4. If `reel key status` works, run it to see which keys are already saved. Skip those services unless the client asks.

## The safe look

Open a page for the client with `open -b at.studio.AsideBrowser "<address>"`. Then read it with one call. Replace the address start in the first line with the service's own address start.

```
aside repl --agent claude-code --title "Reading a key page" "
const found = (await listBrowserTabs()).find((t) => t.url.startsWith('https://elevenlabs.io/'));
if (!found) { console.log('RESULT no-tab'); } else {
  await attachBrowserTab(found.targetId);
  const look = await page.evaluate(() => {
    const mask = (s) => String(s || '').replace(/[A-Za-z0-9_-]{20,}/g, '[hidden]').replace(/\s+/g, ' ').trim().slice(0, 80);
    const skip = 'input, textarea, code, pre, [contenteditable]';
    const names = (sel) => [...document.querySelectorAll(sel)].filter((el) => !el.closest(skip)).map((el) => mask(el.innerText || el.getAttribute('aria-label'))).filter(Boolean).slice(0, 25);
    const long = /[A-Za-z0-9_-]{30,}/;
    const keyMaybeShowing = [...document.querySelectorAll('input, textarea, code, pre')].some((el) => long.test(el.value || el.textContent || '')) || long.test(document.body.innerText);
    return { where: location.origin + location.pathname, title: mask(document.title), headings: names('h1, h2, h3'), buttons: names('button, [role=button]'), links: names('a'), keyMaybeShowing };
  });
  console.log('RESULT ' + JSON.stringify(look));
}"
```

It returns only the address without its query string, the title, headings, button and link names (any long run of letters and digits is replaced with [hidden]), and a yes or no for `keyMaybeShowing`. Read the line behind `RESULT`. When `keyMaybeShowing` is true, stop reading that page and say: "Click Copy next to your key."

Read the button names from the safe look and use them. Do not assume a page's labels.

## The four services

For each one: open the page, tell the client what to do, read the safe look to see where they are, and guide the next click. Do one service at a time and ask which ones they want.

1. **ElevenLabs** (the most accurate transcription): `https://elevenlabs.io/app/developers/api-keys`. The client signs in or makes a free account. Then they open API Keys and click the button that creates a key, give it a name, and click Copy when the key shows.
2. **Runway** (short video b-roll, about 30 cents a clip): `https://dev.runwayml.com/`. The client signs in, makes an organization if asked, opens API Keys and creates a key, then clicks Copy. Runway needs credits before it works, and the client buys those with their own payment on Runway's own page. Never click a buy button.
3. **Pixabay** (free stock video): `https://pixabay.com/api/docs/`. The client makes a free account and signs in. The key shows on this same docs page once they are signed in, so stop reading the page after they sign in and say: "Click Copy next to your key."
4. **Pexels** (free stock video): `https://www.pexels.com/api/`. The client signs in or applies for a key. New Pexels sign ups are sometimes paused. If the page says so, tell the client to skip Pexels.

## Saving the key

Right after the client clicks Copy, tell them to run this in Terminal:

`reel key paste elevenlabs` (or runway, pixabay, pexels)

It reads the copied key, checks it with the service, saves it on this Mac, and clears the clipboard. It never shows the key. If `reel key paste` is not available, send the client to the Reels setup page (type `reel setup`) and have them paste the key in that service's box and click Check and save.

## Finish

Tell the client which keys are saved and which they skipped. Leave their tabs open.
