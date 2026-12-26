import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createContext } from "../server/context.mjs";
import { fetchArgs, readProgress } from "../server/fetch.mjs";
import { cleanName, outputFolder, place } from "../server/files.mjs";
import { createJobs } from "../server/jobs.mjs";
import { createMcp } from "../server/mcp.mjs";
import { runTool } from "../server/tools.mjs";

const fake = fileURLToPath(new URL("./fake-ytdlp.mjs", import.meta.url));
const publicLookup = async () => [{ address: "93.184.216.34" }];
const has = (program) => spawnSync(program, ["-version"]).status === 0;
const skip = has("ffmpeg") && has("ffprobe") ? false : "ffmpeg is not installed";

function folderFor(t) {
  const folder = mkdtempSync(join(tmpdir(), "chitrasaar test "));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return folder;
}

function contextFor(t, env = {}) {
  const out = join(folderFor(t), "out");
  const context = createContext({ env: { CHITRASAAR_YTDLP: fake, CHITRASAAR_OUTPUT_DIR: out, ...env }, lookup: publicLookup });
  t.after(() => context.jobs.cancelAll());
  return { context, out };
}

const leftovers = (out) => (existsSync(join(out, ".partial")) ? readdirSync(join(out, ".partial")) : []);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (check, message) => {
  for (let tries = 0; tries < 100; tries += 1) {
    if (check()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.fail(message);
};

test("names and folders cannot leave the output folder", () => {
  assert.equal(cleanName('..\\..\\a<b>:"c?.'), "a b c");
  assert.equal(cleanName("CON"), "_CON");
  assert.equal(cleanName("वीडियो %s"), "वीडियो %s");
  assert.equal([...cleanName("é".repeat(500))].length, 100);
  assert.throws(() => cleanName("///"), { code: "BAD_INPUT" });

  const root = resolve("out");
  assert.equal(outputFolder(root), root);
  assert.equal(outputFolder(root, "talks/june"), join(root, "talks", "june"));
  for (const bad of ["..", "a/../..", "/etc", "C:\\Windows", "C:x", "\\\\server\\share", ".partial", ".Partial./x"]) {
    assert.throws(() => outputFolder(root, bad), { code: "BAD_INPUT" }, bad);
  }
});

test("a saved file never replaces another", async (t) => {
  const folder = folderFor(t);
  const source = join(folder, "source");
  writeFileSync(source, "new");
  writeFileSync(join(folder, "a.txt"), "old");
  assert.equal(basename(await place(source, folder, "a.txt")), "a (2).txt");
  assert.equal(basename(await place(source, folder, "a.txt")), "a (3).txt");
  assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), "old");
});

test("download arguments keep the link and the name safe", () => {
  const args = fetchArgs({ url: "https://example.com/v", staging: "s", name: "100%", start: 5, end: null, type: "video", quality: "720p", container: "mp4" });
  assert.equal(args.at(-1), "https://example.com/v");
  assert.equal(args.at(-2), "--");
  assert.ok(args.includes("--no-playlist") && args.includes("--ignore-config"));
  assert.ok(!args.includes("--no-check-certificate"));
  assert.equal(args[args.indexOf("--output") + 1], "100%%.%(ext)s");
  assert.equal(args[args.indexOf("-S") + 1], "res:720,vcodec:h264,acodec:m4a");
  assert.equal(args[args.indexOf("--download-sections") + 1], "*5-inf");

  assert.deepEqual(readProgress("chitrasaar-progress 25 NA 100", null), { stage: "downloading", percent: 25 });
  assert.deepEqual(readProgress("chitrasaar-progress 25 NA NA", null), { stage: "downloading" });
  assert.deepEqual(readProgress("frame=9 size=1kB time=00:00:05.00 bitrate=1", 10), { stage: "downloading", percent: 50 });
  assert.equal(readProgress("[youtube] abc: Downloading webpage", 10), null);
});

test("jobs run a few at a time and a waiting one can be cancelled", async () => {
  const jobs = createJobs(1);
  let release;
  const first = jobs.add("fetch", "a", () => new Promise((done) => (release = done)));
  const second = jobs.add("fetch", "b", async () => "never");
  assert.equal(second.state, "queued");
  jobs.cancel(second.id);
  assert.equal(second.state, "cancelled");
  release("ok");
  await jobs.wait(first, 5000);
  assert.equal(first.result, "ok");
  assert.throws(() => jobs.get("fetch-none"), { code: "NOT_FOUND" });
});

test("fetch saves into the output folder", { skip }, async (t) => {
  const { context, out } = contextFor(t);
  const args = { source: "https://example.com/v", name: "talk", folder: "june" };
  const first = await runTool(context, "fetch", args);
  assert.equal(first.ok, true, first.message);
  assert.equal(first.data.state, "done");
  assert.equal(first.data.result.path, join(out, "june", "talk.wav"));
  assert.equal(first.data.result.duration_seconds, 1);
  assert.ok(!existsSync(join(out, ".partial")));

  const again = await runTool(context, "fetch", args);
  assert.equal(again.data.result.file_name, "talk (2).wav");
  assert.equal((await runTool(context, "job", { action: "list" })).data.jobs.length, 2);
});

test("fetch refuses what is too large or too long before downloading", async (t) => {
  const small = contextFor(t, { CHITRASAAR_MAX_HOURS: "0.01" });
  const long = await runTool(small.context, "fetch", { source: "https://example.com/v" });
  assert.equal(long.code, "TOO_LONG");
  const part = await runTool(small.context, "fetch", { source: "https://example.com/v", start: 200 });
  assert.equal(part.code, "BAD_INPUT");
  assert.equal(small.context.jobs.list().length, 0);
});

test("a download that grows past the limit is stopped and removed", async (t) => {
  const { context, out } = contextFor(t, { CHITRASAAR_MAX_MB: "1" });
  const output = await runTool(context, "fetch", { source: "https://example.com/big" });
  assert.equal(output.code, "TOO_LARGE", output.message);
  assert.deepEqual(leftovers(out), []);
});

test("cancelling a job stops the programs it started and removes part files", async (t) => {
  const pidFile = join(folderFor(t), "pid");
  process.env.FAKE_PID_FILE = pidFile;
  t.after(() => delete process.env.FAKE_PID_FILE);
  const { context, out } = contextFor(t);

  const started = await runTool(context, "fetch", { source: "https://example.com/slow", wait_seconds: 0 });
  assert.equal(started.ok, true, started.message);
  assert.deepEqual(started.warnings.map((warning) => warning.code), ["STILL_RUNNING"]);
  const id = started.data.job_id;
  await until(() => existsSync(pidFile) && context.jobs.get(id).progress.percent === 10, "no progress");
  const grandchild = Number(readFileSync(pidFile, "utf8"));
  assert.ok(alive(grandchild));

  const stopped = await runTool(context, "job", { action: "cancel", id });
  assert.equal(stopped.data.state, "cancelled");
  assert.equal(stopped.data.error.code, "CANCELLED");
  await until(() => !alive(grandchild), "the program started by yt-dlp is still running");
  assert.deepEqual(leftovers(out), []);
});

test("a cancelled MCP call stops its job, and progress is sent while waiting", async (t) => {
  const { context } = contextFor(t);
  const mcp = createMcp(context);
  const notes = [];
  const controller = new AbortController();
  const reply = mcp(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fetch", arguments: { source: "https://example.com/slow", wait_seconds: 60 }, _meta: { progressToken: "p" } } },
    { signal: controller.signal, notify: (message) => notes.push(message) },
  );
  await until(() => notes.length > 0, "no progress notification");
  assert.equal(notes[0].method, "notifications/progress");
  assert.equal(notes[0].params.progressToken, "p");
  controller.abort();
  assert.equal(await reply, null);
  assert.equal(context.jobs.list()[0].state, "cancelled");
});

test("clip cuts and converts without changing the original", { skip }, async (t) => {
  const { context, out } = contextFor(t);
  const source = join(folderFor(t), "movie.mp4");
  const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=6:size=320x240:rate=10", "-f", "lavfi", "-i", "sine=duration=6", "-shortest", "-pix_fmt", "yuv420p", source]);
  assert.equal(made.status, 0);
  const original = readFileSync(source);

  const cut = await runTool(context, "clip", { source, start: 1, end: 3 });
  assert.equal(cut.ok, true, cut.message);
  assert.equal(cut.data.result.file_name, "movie 00-00-01.mp4");
  assert.ok(Math.abs(cut.data.result.duration_seconds - 2) < 0.2, String(cut.data.result.duration_seconds));
  assert.equal(cut.data.result.video.codec, "h264");

  const sound = await runTool(context, "clip", { source, format: "mp3" });
  assert.equal(sound.data.result.video, null);
  assert.deepEqual(sound.data.result.audio, ["mp3"]);

  const quick = await runTool(context, "clip", { source, start: 0, end: 4, precise: false, name: "quick" });
  assert.equal(quick.ok, true, quick.message);

  assert.equal((await runTool(context, "clip", { source, start: 10 })).code, "BAD_INPUT");
  assert.equal((await runTool(context, "clip", { source })).code, "BAD_INPUT");
  const wrong = await runTool(context, "clip", { source, format: "webm", precise: false });
  assert.equal(wrong.code, "ENGINE_FAILED");
  assert.match(wrong.fix, /precise/);
  assert.deepEqual(readFileSync(source), original);
  assert.deepEqual(leftovers(out), []);
});
