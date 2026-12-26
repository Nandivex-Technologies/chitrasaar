import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createContext } from "../server/context.mjs";
import { chooseStream, planTimes } from "../server/frames.mjs";
import { createMcp } from "../server/mcp.mjs";
import { runTool } from "../server/tools.mjs";

const has = (program) => spawnSync(program, ["-version"]).status === 0;
const skip = has("ffmpeg") && has("ffprobe") ? false : "ffmpeg is not installed";

/** Width of a JPEG, from its start-of-frame marker. */
function jpegWidth(bytes) {
  for (let at = 2; at < bytes.length; at += 2 + bytes.readUInt16BE(at + 2)) {
    if (bytes[at + 1] >= 0xc0 && bytes[at + 1] <= 0xc2) return bytes.readUInt16BE(at + 7);
  }
  return null;
}

test("times are spread, stepped and continued", () => {
  assert.deepEqual(planTimes({}, 60).times, [5, 15, 25, 35, 45, 55]);
  assert.deepEqual(planTimes({ at: ["1:00", 2] }, 90).times, [60, 2]);
  assert.deepEqual(planTimes({ every: 10 }, 30), { times: [0, 10, 20], next: null });
  const long = planTimes({ every: 10 }, 600);
  assert.equal(long.times.length, 12);
  assert.equal(long.next, 120);
  assert.throws(() => planTimes({ at: Array(13).fill(1) }, 60), { code: "BAD_INPUT" });
  assert.throws(() => planTimes({ every: 0 }, 60), { code: "BAD_INPUT" });
  assert.throws(() => planTimes({}, null), { code: "BAD_INPUT" });
});

test("a plain http H.264 stream up to 720p is chosen", () => {
  const stream = (protocol, height, vcodec) => ({ url: `${protocol}-${height}-${vcodec}`, protocol, height, vcodec });
  const formats = [stream("m3u8_native", 720, "avc1"), stream("https", 2160, "vp9"), stream("https", 720, "vp9"), stream("https", 720, "avc1"), stream("https", 360, "avc1"), { url: "audio", vcodec: "none" }];
  assert.equal(chooseStream({ formats }).url, "https-720-avc1");
  assert.equal(chooseStream({ formats: [stream("https", 2160, "vp9"), stream("https", 1080, "vp9")] }).url, "https-1080-vp9");
  assert.equal(chooseStream({ formats: [{ url: "x", vcodec: "none" }] }), undefined);
});

test("a stream address inside a private network is refused, and ffmpeg gets only web protocols", async () => {
  let ffmpegArgs;
  const context = (streamUrl) =>
    createContext({
      lookup: async (host) => [{ address: host === "inside.test" ? "10.0.0.5" : "93.184.216.34" }],
      run: async (_command, args) => {
        if (args.includes("--dump-single-json")) {
          return { status: 0, stderr: "", stdout: JSON.stringify({ duration: 10, formats: [{ url: streamUrl, protocol: "https", height: 360, vcodec: "avc1", http_headers: { "User-Agent": "x\r\nEvil: 1" } }] }) };
        }
        ffmpegArgs = args;
        return { status: 0, stderr: "", stdout: Buffer.from("jpg") };
      },
    });
  const refused = await runTool(context("https://inside.test/v.mp4"), "frames", { source: "https://example.com/v", at: [1] });
  assert.equal(refused.code, "PRIVATE_URL");
  assert.equal(ffmpegArgs, undefined);

  const output = await runTool(context("https://cdn.test/v.mp4"), "frames", { source: "https://example.com/v", at: [1] });
  assert.equal(output.ok, true, output.message);
  assert.equal(ffmpegArgs[ffmpegArgs.indexOf("-protocol_whitelist") + 1], "http,https,tls,tcp,crypto");
  assert.equal(ffmpegArgs[ffmpegArgs.indexOf("-headers") + 1], "User-Agent: x Evil: 1\r\n");
});

test("pictures from a local video, sent to the agent as images", { skip }, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "chitrasaar test "));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const video = join(folder, "clip.mp4");
  assert.equal(spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=4:size=1280x720:rate=10", video]).status, 0);
  const context = createContext();

  const output = await runTool(context, "frames", { source: video, at: [0, 2, 99], width: 320 });
  assert.equal(output.ok, true, output.message);
  assert.equal(output.data.frames.length, 2);
  assert.deepEqual(output.data.frames.map((frame) => frame.time_seconds), [0, 2]);
  assert.deepEqual(output.warnings.map((warning) => warning.code), ["FRAME_MISSING"]);
  const bytes = output.images.map((image) => Buffer.from(image.data, "base64"));
  assert.ok(bytes.every((item) => item[0] === 0xff && item[1] === 0xd8 && jpegWidth(item) === 320));
  assert.notDeepEqual(bytes[0], bytes[1]);

  const reply = await createMcp(context)({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "frames", arguments: { source: video } } });
  assert.deepEqual(reply.result.content.map((item) => item.type), ["text", "image", "image", "image", "image", "image", "image"]);
  assert.equal(reply.result.structuredContent, undefined);
  assert.ok(!reply.result.content[0].text.includes(reply.result.content[1].data.slice(0, 40)));

  const sound = join(folder, "sound.m4a");
  spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", sound]);
  assert.equal((await runTool(context, "frames", { source: sound })).code, "UNSUPPORTED_SOURCE");
});
