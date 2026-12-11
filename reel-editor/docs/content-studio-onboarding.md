# Content Studio: onboarding a client

The checklist for turning a signed client into a Content Studio that posts for them. Content Studio is the hands-off client kit: it makes their carousels, statics and reels and sends them to their Metricool. It is never Greg's own setup.

## What the client needs before the install

| # | What | Why it matters |
|---|---|---|
| 1 | **A Mac**: Apple Silicon, macOS 14 or newer, about 20 GB free | The installer puts everything in their own home folder. It needs no extra tools to be installed first, no administrator login and no Apple developer tools. |
| 2 | **Claude, signed in on that Mac** (Pro or Max, with the Claude app) | Claude writes every post in their voice. |
| 3 | **Metricool** with their **Instagram connected** (Business or Creator account linked to a Facebook Page), plus any other networks they want | Posts go into their Metricool brand. Without Instagram connected, nothing can post. |
| 4 | **The Metricool connector in claude.ai** (Settings, Connectors, Metricool) | Lets their Claude send posts to Metricool and read their calendar |
| 5 | **A photo folder**: 60 or more real photos of them, varied scenes, added to monthly | Every slide uses a real photo, and a photo is never used twice. Under 20 unused photos, carousels get shorter and more typographic. |
| 6 | **Optional**: a ChatGPT account (Codex, for AI B-roll stills), an ElevenLabs key (better transcription) | Reels work without both. AI pictures are always labelled. |

## Their brand is theirs

The client sets up their own brand, with our guidance. We never build or guess a client's brand. Kits ship neutral, with no brand of ours in them.

1. Give them the paste-ready Claude prompt below.
2. They paste it into Claude, answer the questions, and Claude fills in their brand guide and their Brand folder.
3. Look it over with them on a call and fix what is off.

Paste-ready prompt for the client:

> I am setting up my Content Studio kit. Ask me, one question at a time, about my business, who I help, my offer, my voice, the words I never use, my colors, my fonts and 3 to 5 posts I love. Then write my brand guide and fill in my Brand folder in Content Studio. Show me what you wrote and let me fix it before you save it.

## What happens at install

1. **Send the kit.** The client unzips it and opens Terminal (Applications, Utilities). They type `bash` and a space, drag the Install file from the kit folder into the window and press Return. It takes about 15 minutes. It asks for their photo folder.
2. **The setup page opens in their browser** after a short test reel. It saves after every step, and `reel setup` in Terminal opens it again where it stopped. It covers:
   - Claude;
   - Metricool and its connector in claude.ai;
   - their time zone and posting times;
   - **Auto post** (see below);
   - the two Claude routines. They set up each one with one paste in the Claude app's Code tab, then press Run now once on each.
3. Posting counts as ready only after both routines have done one test run that posts nothing.

## Auto post

Auto post is a choice on the setup page. It has three settings:

- "Off. You drag each finished reel into Publish."
- "Drafts. Each finished reel goes to Metricool as a draft for you to look at."
- "On. Each finished reel posts on its own."

**First two weeks: Drafts.** New kits start on Drafts. Every finished reel lands in their Metricool as a draft, so they (or you) can look before anything goes out.

**Then On.** After about two weeks, the client or Greg switches Auto post to On, from the setup page. Reels then post on their own.

Good to know:

- A reel that fails a check still goes to Metricool as a draft, with the reason.
- Add `#hold` to a clip's file name to keep that one reel out of Auto post.
- Dragging a finished reel into Desktop/Reels/Publish is the Off choice. It also works by hand on any choice.

## Every week

Run `reel studio status --studio "<their Content Studio>"`. It shows the last posts, anything held and why, and how many unused photos are left.

## What the client does every day

- Drop new photos into their photo folder and clips into a Raw folder in Desktop/Reels.
- Leave the Mac on (asleep is fine). The two Claude routines fill the next open slots and send the reels.

## What runs on every post, automatically

- **Word budget and layout rules:** short covers, a slide 2 that differs from slide 1, and 2 or 3 "keep this" slides in teaching posts.
- **Photo finishing:** one consistent treatment per post, and it never touches skin.
- **The slide check:** every word read back, no text on a face, readable contrast, no reused photo, clean copy.
- **The grid check:** the new tile against their last 11, at Instagram's 3:4 crop.
- **Reels:** the text check (clipped text, text on a face, an unreadable hook) and the master gate (text running into other text, the safe zone for Instagram, TikTok and Facebook, doubled caption words, a spoken ask cut off) hold a bad reel as a draft. The gate fixes what it can first.
- **Alt text** on every image, and the **AI label** whenever a picture is AI-made.

## Known limits (tell the client)

- No music on carousels or statics. Instagram's API can't add it; they add it in the app if they want.
- Metricool caps carousels at 10 slides.
- A held post leaves that slot empty, with a note in STATUS. It doesn't post something broken.
- Only real photos of them. No stock, and AI pictures never show a person.
