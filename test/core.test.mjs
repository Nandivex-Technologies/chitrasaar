import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { createContext } from "../server/context.mjs";
import { ageInDays } from "../server/doctor.mjs";
import { fromYtdlp } from "../server/errors.mjs";
import { qualities } from "../server/inspect.mjs";
import { run } from "../server/run.mjs";
import { checkUrl, classifySource, isPublicAddress } from "../server/safety.mjs";
import { runTool } from "../server/tools.mjs";

const publicLookup = async () => [{ address: "93.184.216.34" }];
const fake = fileURLToPath(new URL("./fake-ytdlp.mjs", import.meta.url));
const context = createContext({ env: { CHITRASAAR_YTDLP: fake }, lookup: publicLookup });

test("private and local addresses are refused", async () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "fd00::1"]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(isPublicAddress("93.184.216.34"), true);

  for (const url of ["http://127.0.0.1/a", "http://[::1]/a", "http://2130706433/a"]) {
    await assert.rejects(checkUrl(url), { code: "PRIVATE_URL" }, url);
  }
  // A public name that points inside the network, including one of several answers.
  const mixed = async () => [{ address: "93.184.216.34" }, { address: "10.0.0.5" }];
  await assert.rejects(checkUrl("https://example.com/v", { lookup: mixed }), { code: "PRIVATE_URL" });
  await assert.rejects(checkUrl("file:///etc/passwd"), { code: "BAD_INPUT" });
  await assert.rejects(checkUrl("https://user:pass@example.com/", { lookup: publicLookup }), { code: "BAD_INPUT" });
});

test("sources are links or full paths, never options or network shares", () => {
  assert.equal(classifySource("https://example.com/v").type, "url");
  for (const bad of ["--exec=calc", "video.mp4", "ftp://example.com/v", "", undefined]) {
    assert.throws(() => classifySource(bad), { code: "BAD_INPUT" }, String(bad));
  }
  for (const share of ["\\\\server\\share\\a.mp4", "//server/share/a.mp4"]) {
    assert.throws(() => classifySource(share), { code: "PRIVATE_URL" }, share);
  }
});

test("yt-dlp errors become stable codes", () => {
  const code = (line) => fromYtdlp(`WARNING: x\nERROR: [youtube] id: ${line}`).code;
  assert.equal(code("Sign in to confirm you’re not a bot"), "BOT_CHECK");
  assert.equal(code("Private video. Sign in if you've been granted access"), "PRIVATE_OR_LOGIN");
  assert.equal(code("Unable to download webpage: HTTP Error 429: Too Many Requests"), "RATE_LIMITED");
  assert.equal(code("Video unavailable"), "NOT_FOUND");
  assert.equal(code("This video is unavailable"), "NOT_FOUND");
  assert.equal(code("Requested format is not available"), "ENGINE_FAILED");
  assert.equal(code("Unsupported URL: https://example.com"), "UNSUPPORTED_SOURCE");
  assert.equal(code("something new"), "ENGINE_FAILED");
  assert.equal(fromYtdlp("yt-dlp: error: no such option: --js-runtimes").code, "OUTDATED_ENGINE");
});

test("inspect reads a link without downloading", async () => {
  const output = await runTool(context, "inspect", { source: "https://example.com/watch?v=1" });
  assert.equal(output.ok, true);
  assert.equal(output.data.title, "चित्र का सार");
  assert.equal(output.data.upload_date, "2026-12-01");
  assert.deepEqual(output.data.qualities, [{ height: 720, video_codec: "avc1", estimated_bytes: 1000 }]);
  assert.deepEqual(output.data.captions, { manual: ["en"], automatic_original: ["hi"], automatic_languages: 4 });
  assert.equal(output.data.licence, null);
});

test("failures are returned, not thrown", async () => {
  const output = await runTool(context, "inspect", { source: "https://example.com/private" });
  assert.equal(output.ok, false);
  assert.equal(output.code, "PRIVATE_OR_LOGIN");

  const missing = createContext({ env: { CHITRASAAR_YTDLP: "no-such-program-xyz" }, lookup: publicLookup });
  assert.equal((await runTool(missing, "inspect", { source: "https://example.com/v" })).code, "MISSING_DEPENDENCY");
});

test("yt-dlp is given the link after -- and never a config file", async () => {
  let seen;
  const spy = createContext({
    lookup: publicLookup,
    run: async (_command, args) => {
      seen = args;
      return { status: 0, stdout: "{}", stderr: "" };
    },
  });
  await runTool(spy, "inspect", { source: "https://example.com/v" });
  assert.deepEqual(seen.slice(-2), ["--", "https://example.com/v"]);
  assert.ok(seen.includes("--ignore-config") && seen.includes("--no-playlist"));
  assert.ok(!seen.includes("--no-check-certificate"));
});

test("doctor reports missing programs with a fix and installs nothing", async () => {
  const calls = [];
  const bare = createContext({
    platform: "win32",
    run: async (command, args) => {
      calls.push([...command, ...args].join(" "));
      throw Object.assign(new Error("missing"), { code: "MISSING_DEPENDENCY" });
    },
  });
  const output = await runTool(bare, "doctor");
  assert.equal(output.ok, true);
  assert.deepEqual(output.data.ready, { local_files: false, links: false });
  assert.equal(output.data.checks.find((item) => item.name === "yt-dlp").fix, "winget install yt-dlp.yt-dlp");
  assert.ok(calls.every((call) => /-{1,2}version$/.test(call)), calls.join("\n"));
  assert.equal(ageInDays("2026.01.01", Date.UTC(2026, 0, 31)), 30);
});

test("slow programs time out and can be cancelled", async () => {
  const sleep = ["-e", "setTimeout(() => {}, 20000)"];
  await assert.rejects(run(process.execPath, sleep, { timeoutMs: 100 }), { code: "TIMEOUT" });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(run(process.execPath, sleep, { signal: controller.signal }), { code: "CANCELLED" });
});

test("size estimates ignore streaming copies and surround audio", () => {
  const formats = [
    { vcodec: "avc1", acodec: "none", height: 1080, tbr: 7000 },
    { vcodec: "avc1", acodec: "none", height: 1080, tbr: 3500, filesize: 3000 },
    { vcodec: "none", acodec: "ac-3", abr: 384, filesize: 900 },
    { vcodec: "none", acodec: "opus", abr: 128, filesize: 100 },
  ];
  assert.equal(qualities(formats, 60)[0].estimated_bytes, 3100);
  // No size anywhere: bitrate (kbit/s) times duration.
  assert.equal(qualities([{ vcodec: "avc1", acodec: "mp4a", height: 360, tbr: 800 }], 60)[0].estimated_bytes, 6_000_000);
});

test("a cut channel list is reported even without a total", async () => {
  const entries = Array.from({ length: 26 }, (_, index) => ({ title: `v${index}` }));
  const spy = createContext({
    lookup: publicLookup,
    run: async () => ({ status: 0, stdout: JSON.stringify({ _type: "playlist", entries }), stderr: "" }),
  });
  const output = await runTool(spy, "inspect", { source: "https://example.com/c" });
  assert.equal(output.data.items.length, 25);
  assert.deepEqual(output.warnings.map((warning) => warning.code), ["TRUNCATED"]);
});
