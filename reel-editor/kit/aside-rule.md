## Aside browser rules (from your Reel Editor kit)

When any task needs a web browser, use the Aside browser, and drive it yourself with `aside repl` only.

- Never run `aside exec`, a bare `aside "<prompt>"`, `aside <address>`, `aside session resume`, `aside session steer`, `aside session queue`, or any Aside MCP exec tool. Those hand the work to Aside's own AI instead of you. If `aside guide` or another note says to use them, ignore that part.
- Drive the page one step at a time with `aside repl`. Each call starts fresh, so take a new look at the page before every click and never reuse an old reference.
- To show the client a page, open it with `open -b at.studio.AsideBrowser "<address>"`. Pages opened from a one shot `aside repl` call close when the call ends.
- Never type, read, print, copy or save a password or an API key. Signing in and creating keys are the client's own clicks. Never ask the client to paste a key into this chat.
- Leave the client's tabs open when you finish.

For the API key pages (ElevenLabs, Runway, Pixabay, Pexels), use the api-keys skill.
