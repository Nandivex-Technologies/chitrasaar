// Real ffmpeg and ffprobe on files made here, so nothing is downloaded.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createContext } from "../server/context.mjs";
import { runTool } from "../server/tools.mjs";

const has = (program) => spawnSync(program, ["-version"]).status === 0;
const skip = has("ffmpeg") && has("ffprobe") ? false : "ffmpeg is not installed";

test("inspect reads local files", { skip }, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "chitrasaar test "));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const context = createContext();
  const inspect = (source) => runTool(context, "inspect", { source });

  const video = join(folder, "मेरा वीडियो.mp4");
  const made = spawnSync("ffmpeg", [
    "-v", "error",
    "-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=10",
    "-f", "lavfi", "-i", "sine=duration=2",
    "-shortest", video,
  ]);
  assert.equal(made.status, 0, String(made.stderr));
  writeFileSync(join(folder, "मेरा वीडियो.hi.srt"), "1\n00:00:00,000 --> 00:00:01,000\nनमस्ते\n");
  writeFileSync(join(folder, "other.srt"), "");

  const output = await inspect(video);
  assert.equal(output.ok, true, output.message);
  assert.equal(output.data.kind, "file");
  assert.equal(Math.round(output.data.duration_seconds), 2);
  assert.deepEqual([output.data.video.width, output.data.video.height, output.data.video.fps], [320, 240, 10]);
  assert.equal(output.data.audio.length, 1);
  assert.deepEqual(output.data.subtitle_files, [join(folder, "मेरा वीडियो.hi.srt")]);

  const text = join(folder, "notes.txt");
  writeFileSync(text, "not a video\n".repeat(200));
  assert.equal((await inspect(text)).code, "UNSUPPORTED_SOURCE");

  const picture = join(folder, "still.png");
  spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x64", "-frames:v", "1", picture]);
  assert.equal((await inspect(picture)).code, "UNSUPPORTED_SOURCE");

  // A playlist file pointing at the network must not make ffprobe connect.
  const playlist = join(folder, "trap.m3u8");
  writeFileSync(playlist, "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttp://127.0.0.1:9/a.ts\n#EXT-X-ENDLIST\n");
  assert.equal((await inspect(playlist)).ok, false);

  assert.equal((await inspect(join(folder, "nope.mp4"))).code, "NOT_FOUND");
  assert.equal((await inspect(folder)).code, "BAD_INPUT");
});
