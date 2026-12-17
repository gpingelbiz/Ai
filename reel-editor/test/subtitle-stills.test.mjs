import { test } from "node:test";
import assert from "node:assert/strict";
import { makeSubtitleStills } from "../src/subtitle-stills.mjs";

const groups = Array.from({ length: 15 }, (_, i) => ({ text: `Caption ${i + 1}.`, start: i * 2, end: i * 2 + 0.75 }));
const options = { video: "clean.mp4", duration: 30, imgDir: "images" };

test("subtitle stills reject altered and nonconsecutive lines before extracting frames", async () => {
  const lines = groups.slice(0, 6).map((group) => group.text);
  for (const picked of [[lines[0].trimEnd() + " ", ...lines.slice(1)], [...lines.slice(0, 5), groups[6].text]]) {
    await assert.rejects(makeSubtitleStills(groups, options, {
      claude: async () => JSON.stringify({ lines: picked }),
      run: async () => assert.fail("Frame extraction should follow validation"),
    }), /exact text from consecutive/);
  }
});

test("subtitle stills enforce 6 to 13 lines and capture one midpoint per selected group", async () => {
  for (const count of [5, 6, 13, 14]) {
    const selected = groups.slice(1, count + 1);
    const calls = [];
    const result = makeSubtitleStills(groups, options, {
      claude: async () => JSON.stringify({ lines: selected.map((group) => group.text) }),
      run: async (cmd, args) => {
        assert.equal(cmd, "ffmpeg");
        calls.push(Number(args[args.indexOf("-ss") + 1]));
      },
    });
    if (count < 6 || count > 13) {
      await assert.rejects(result, /6 to 13/);
      assert.deepEqual(calls, []);
      continue;
    }
    const { slides } = await result;
    assert.deepEqual(calls, selected.map((group) => group.start + 0.375));
    assert.equal(slides.length, Math.ceil(count / 2));
    assert.ok(slides.every((slide) => slide.kind === "stills" && slide.images.length === 2));
    assert.deepEqual([...new Set(slides.flatMap((slide) => slide.images.map((image) => image.caption)))],
      selected.map((group) => group.text.slice(0, -1)));
  }
});
