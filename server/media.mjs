// Local files: what ffprobe says about them and which subtitle files sit beside them.

import { readdir, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { ChitrasaarError } from "./errors.mjs";

// Only local protocols, so a crafted playlist file cannot make ffmpeg fetch from the network.
export const LOCAL_ONLY = ["-protocol_whitelist", "file,crypto,data"];

export async function statFile(path) {
  const info = await stat(path).catch(() => null);
  if (!info) throw new ChitrasaarError("NOT_FOUND", `No file at ${path}`);
  if (!info.isFile()) throw new ChitrasaarError("BAD_INPUT", "That path is a folder. Give the path of one file.");
  return info;
}

export async function probe(context, path, { signal } = {}) {
  const result = await context.run(
    context.commands.ffprobe,
    ["-v", "error", ...LOCAL_ONLY, "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", "-i", path],
    { signal, timeoutMs: 60_000 },
  );
  const notMedia = new ChitrasaarError("UNSUPPORTED_SOURCE", "This file is not a video or audio file that ffprobe can read.");
  if (result.status !== 0) throw notMedia;

  let probed;
  try {
    probed = JSON.parse(result.stdout);
  } catch {
    throw notMedia;
  }
  const streams = probed.streams ?? [];
  // ffprobe reads plain text as a "video" of terminal art, and pictures as one-frame videos.
  const video = streams.find((stream) => stream.codec_type === "video" && !stream.disposition?.attached_pic);
  const audio = streams.filter((stream) => stream.codec_type === "audio");
  const format = probed.format?.format_name ?? "";
  if ((!video && !audio.length) || /(^|,)(tty|image2|[a-z0-9]+_pipe)(,|$)/.test(format)) throw notMedia;

  const duration = Number(probed.format?.duration);
  return {
    probed,
    streams,
    video,
    audio,
    format,
    duration: Number.isFinite(duration) ? duration : null,
    subtitles: streams.filter((stream) => stream.codec_type === "subtitle"),
  };
}

/** Subtitle files named like the video (talk.srt, talk.hi.vtt), with the language from the name. */
export async function sidecars(path) {
  const stem = basename(path, extname(path)).toLowerCase();
  const names = await readdir(dirname(path)).catch(() => []);
  const found = [];
  for (const name of names.sort()) {
    const lower = name.toLowerCase();
    if (!/\.(srt|vtt)$/.test(lower)) continue;
    const own = lower.slice(0, -4);
    const language = own.match(/\.([a-z]{2,3}(-[a-z]{2,4})?)$/)?.[1];
    if (own === stem) found.push({ path: join(dirname(path), name), language: null });
    else if (language && own === `${stem}.${language}`) found.push({ path: join(dirname(path), name), language });
  }
  return found;
}
