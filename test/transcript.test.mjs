import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createContext } from "../server/context.mjs";
import { parseSubtitles, toSrt } from "../server/subtitles.mjs";
import { formatTime, parseTime } from "../server/time.mjs";
import { runTool } from "../server/tools.mjs";
import { chooseTrack } from "../server/transcript.mjs";

const fake = fileURLToPath(new URL("./fake-ytdlp.mjs", import.meta.url));
const publicLookup = async () => [{ address: "93.184.216.34" }];
const has = (program) => spawnSync(program, ["-version"]).status === 0;
const skip = has("ffmpeg") && has("ffprobe") ? false : "ffmpeg is not installed";

function folderFor(t) {
  const folder = mkdtempSync(join(tmpdir(), "chitrasaar test "));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

const ask = (context, args) => runTool(context, "transcript", args);

test("times are read and written", () => {
  assert.equal(parseTime("1:30", "start"), 90);
  assert.equal(parseTime("01:00:05.5", "start"), 3605.5);
  assert.equal(parseTime(undefined, "start"), null);
  for (const bad of ["-1", "1:2:3:4", "soon", -5, NaN]) assert.throws(() => parseTime(bad, "start"), { code: "BAD_INPUT" }, String(bad));
  assert.equal(formatTime(3605.5, { millis: true, separator: "," }), "01:00:05,500");
});

test("SRT and VTT are read, and repeated lines stay unless captions are rolling", () => {
  const srt = "\uFEFF1\r\n00:00:01,000 --> 00:00:02,000\r\n<i>yes</i>\r\n\r\n2\r\n00:00:02,000 --> 00:00:03,000\r\nyes\r\n2024\r\n";
  assert.deepEqual(parseSubtitles(srt), [
    { start: 1, end: 2, text: "yes" },
    { start: 2, end: 3, text: "yes 2024" },
  ]);
  const vtt = "WEBVTT\n\nNOTE ignore\n\nintro\n00:01.000 --> 00:02.000 align:start\nA &amp; B\n";
  assert.deepEqual(parseSubtitles(vtt), [{ start: 1, end: 2, text: "A & B" }]);
  assert.match(toSrt(parseSubtitles(vtt)), /^1\n00:00:01,000 --> 00:00:02,000\nA & B\n$/);
});

test("the track written by a person wins, then the spoken language", () => {
  const info = { language: "hi", subtitles: { en: [], live_chat: [] }, automatic_captions: { "hi-orig": [], hi: [], en: [], fr: [] } };
  assert.deepEqual(chooseTrack(info), { key: "en", automatic: false });
  assert.deepEqual(chooseTrack({ ...info, subtitles: {} }), { key: "hi-orig", automatic: true });
  assert.deepEqual(chooseTrack(info, "hi"), { key: "hi-orig", automatic: true });
  assert.deepEqual(chooseTrack(info, "fr"), { key: "fr", automatic: true, translated: true });
  assert.equal(chooseTrack(info, "ja"), null);
  assert.equal(chooseTrack({}), null);
});

test("a link's rolling captions come out once each", async () => {
  const context = createContext({ env: { CHITRASAAR_YTDLP: fake }, lookup: publicLookup });
  const output = await ask(context, { source: "https://example.com/v", language: "hi" });
  assert.equal(output.ok, true, output.message);
  assert.equal(output.data.kind, "automatic");
  assert.equal(output.data.language, "hi");
  assert.deepEqual(output.data.segments, [
    { start: 0, end: 2.35, text: "नमस्ते दोस्तों" },
    { start: 2.36, end: 5, text: "a <div> tag" },
  ]);
  assert.deepEqual(output.warnings.map((warning) => warning.code), ["AUTO_CAPTIONS"]);
  assert.equal((await ask(context, { source: "https://example.com/v", language: "ja" })).code, "NO_CAPTIONS");
});

test("a two hour transcript is paged with nothing lost or repeated", async (t) => {
  const file = join(folderFor(t), "long.srt");
  const cue = (index) =>
    `${index + 1}\n${formatTime(index * 2, { millis: true, separator: "," })} --> ${formatTime(index * 2 + 2, { millis: true, separator: "," })}\nline number ${index} of the talk\n`;
  writeFileSync(file, Array.from({ length: 3600 }, (_, index) => cue(index)).join("\n"));
  const context = createContext();

  const seen = [];
  let cursor;
  let pages = 0;
  do {
    const output = await ask(context, { source: file, cursor });
    assert.equal(output.ok, true, output.message);
    assert.ok(JSON.stringify(output).length < 30_000, "a page stays small");
    seen.push(...output.data.segments.map((part) => part.text));
    cursor = output.next_cursor;
    pages += 1;
  } while (cursor);
  assert.ok(pages > 1);
  assert.equal(seen.length, 3600);
  assert.equal(new Set(seen).size, 3600);
  assert.equal(seen.at(-1), "line number 3599 of the talk");

  const range = await ask(context, { source: file, start: "1:00:00", end: "1:00:06", format: "text" });
  assert.equal(range.data.text.split("\n").length, 3);
  assert.match(range.data.text, /^\[01:00:00\] line number 1800 /);
});

test("search finds words, also across two segments", async (t) => {
  const file = join(folderFor(t), "a.vtt");
  writeFileSync(file, "WEBVTT\n\n00:01.000 --> 00:02.000\nThe PRICE is\n\n00:02.000 --> 00:03.000\ngoing up\n\n00:03.000 --> 00:04.000\nnothing\n");
  const context = createContext();
  const texts = async (query) => (await ask(context, { source: file, query })).data.segments.map((part) => part.text);
  assert.deepEqual(await texts("price"), ["The PRICE is"]);
  assert.deepEqual(await texts("is going"), ["The PRICE is", "going up"]);
  assert.deepEqual(await texts("absent"), []);
});

test("bad input is named", async () => {
  const context = createContext();
  const source = "C:\\x\\a.srt";
  for (const args of [{ language: "en;rm" }, { format: "pdf" }, { cursor: "-1" }, { query: " " }, { start: 5, end: 2 }]) {
    assert.equal((await ask(context, { source, ...args })).code, "BAD_INPUT", JSON.stringify(args));
  }
});

test("local videos: subtitle file, then subtitle inside the file", { skip }, async (t) => {
  const folder = folderFor(t);
  const context = createContext();
  const srt = join(folder, "in.srt");
  writeFileSync(srt, "1\n00:00:00,000 --> 00:00:01,000\ninside the file\n");
  const video = join(folder, "talk.mkv");
  const make = (...more) => spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=duration=2:size=64x64:rate=5", ...more]);
  assert.equal(make("-i", srt, "-c:s", "srt", "-metadata:s:s:0", "language=eng", video).status, 0);

  const inside = await ask(context, { source: video, language: "en" });
  assert.equal(inside.ok, true, inside.message);
  assert.equal(inside.data.kind, "embedded");
  assert.equal(inside.data.segments[0].text, "inside the file");

  // A file beside the video is preferred, and UTF-16 from Windows editors is read.
  writeFileSync(join(folder, "talk.hi.srt"), Buffer.from("\uFEFF1\n00:00:00,000 --> 00:00:01,000\nबगल वाली\n", "utf16le"));
  const beside = await ask(context, { source: video });
  assert.equal(beside.data.kind, "file");
  assert.equal(beside.data.language, "hi");
  assert.equal(beside.data.segments[0].text, "बगल वाली");

  const silent = join(folder, "none.mp4");
  assert.equal(make(silent).status, 0);
  assert.equal((await ask(context, { source: silent })).code, "NO_CAPTIONS");
});
