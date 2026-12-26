// Settings and the outside programs, in one place so tests can replace them.

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createCache } from "./cache.mjs";
import { createJobs } from "./jobs.mjs";
import { run as realRun } from "./run.mjs";

/** A .js or .mjs path is run with this Node, which lets tests stand in for a program. */
function command(value, fallback) {
  if (!value) return [fallback];
  return /\.m?js$/i.test(value) ? [process.execPath, value] : [value];
}

const positive = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback);

/** The folder typed into the plugin's settings, which may start with ~. An unfilled placeholder is ignored. */
function pluginFolder(value) {
  if (!value || value.startsWith("${")) return null;
  return resolve(homedir(), value.replace(/^~(?=$|[\\/])/, homedir()));
}

/** Limits and the output folder; each can be changed with an environment variable. */
function settingsFrom(env) {
  return {
    outputDir: pluginFolder(env.CHITRASAAR_PLUGIN_OUTPUT_DIR) ?? resolve(env.CHITRASAAR_OUTPUT_DIR || join(homedir(), "Downloads", "chitrasaar")),
    maxBytes: positive(env.CHITRASAAR_MAX_MB, 2048) * 1024 * 1024,
    maxSeconds: positive(env.CHITRASAAR_MAX_HOURS, 4) * 3600,
    stallMs: 5 * 60_000,
    watchMs: 500,
  };
}

export function createContext({ env = process.env, run = realRun, lookup, platform = process.platform } = {}) {
  return {
    run,
    lookup,
    platform,
    cache: createCache(),
    settings: settingsFrom(env),
    jobs: createJobs(positive(env.CHITRASAAR_PARALLEL_JOBS, 2)),
    commands: {
      ytdlp: command(env.CHITRASAAR_YTDLP, "yt-dlp"),
      ffmpeg: command(env.CHITRASAAR_FFMPEG, "ffmpeg"),
      ffprobe: command(env.CHITRASAAR_FFPROBE, "ffprobe"),
      deno: ["deno"],
    },
  };
}
