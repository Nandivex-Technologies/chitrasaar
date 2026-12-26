// Pictures from a video at chosen times. A link is read in place with ffmpeg, not downloaded.

import { ChitrasaarError } from "./errors.mjs";
import { LOCAL_ONLY, probe, statFile } from "./media.mjs";
import { checkUrl, classifySource } from "./safety.mjs";
import { formatTime, parseTime } from "./time.mjs";
import { fetchInfo } from "./ytdlp.mjs";

export const MAX_FRAMES = 12;
export const DEFAULT_WIDTH = 800;
const DEFAULT_COUNT = 6;
// Above this height a stream only costs more time and data for a picture of this size.
const WANTED_HEIGHT = 720;

/** The stream to take pictures from: seekable http first, then H.264, then the largest up to 720p. */
export function chooseStream(info) {
  const all = info.formats?.length ? info.formats : [info];
  const usable = all.filter((format) => format.url && format.vcodec !== "none" && /^https?$|^m3u8/.test(format.protocol ?? "https"));
  const score = (format) => [
    /^https?$/.test(format.protocol ?? "https") ? 1 : 0,
    (format.height ?? 0) <= WANTED_HEIGHT ? 1 : 0,
    (format.height ?? 0) <= WANTED_HEIGHT ? (format.height ?? 0) : -(format.height ?? 0),
    /^(avc1|h264)/.test(format.vcodec ?? "") ? 1 : 0,
  ];
  return usable.sort((a, b) => {
    const left = score(a);
    const right = score(b);
    const index = left.findIndex((value, position) => value !== right[position]);
    return index < 0 ? 0 : right[index] - left[index];
  })[0];
}

const headerLines = (headers = {}) =>
  Object.entries(headers)
    .map(([name, value]) => `${name}: ${String(value).replace(/[\r\n]+/g, " ")}\r\n`)
    .join("");

async function openSource(context, source, { signal }) {
  const { type, value } = classifySource(source);
  if (type === "file") {
    await statFile(value);
    const { video, duration } = await probe(context, value, { signal });
    if (!video) throw new ChitrasaarError("UNSUPPORTED_SOURCE", "This file has no picture, only sound.");
    return { input: [...LOCAL_ONLY], path: value, duration };
  }

  const { info } = await fetchInfo(context, value, { signal });
  if (info._type === "playlist") throw new ChitrasaarError("BAD_INPUT", "That link is a playlist. Give the link of one video.");
  if (info.is_live) throw new ChitrasaarError("BAD_INPUT", "Live streams are not supported.");
  const stream = chooseStream(info);
  if (!stream) throw new ChitrasaarError("UNSUPPORTED_SOURCE", "No video stream that ffmpeg can read was found at this link.");
  // The stream address comes from the site, so it is checked like any other link.
  const path = await checkUrl(stream.url, { lookup: context.lookup });
  const headers = headerLines(stream.http_headers ?? info.http_headers);
  return {
    input: ["-protocol_whitelist", "http,https,tls,tcp,crypto", ...(headers ? ["-headers", headers] : []), "-rw_timeout", "20000000"],
    path,
    duration: info.duration ?? null,
  };
}

/** Which times to take, and where a later call should carry on. */
export function planTimes({ at, every, start, end }, duration) {
  if (at !== undefined) {
    if (!Array.isArray(at) || !at.length) throw new ChitrasaarError("BAD_INPUT", "`at` must be a list of times.");
    if (at.length > MAX_FRAMES) throw new ChitrasaarError("BAD_INPUT", `Ask for at most ${MAX_FRAMES} times in one call.`);
    return { times: at.map((value) => parseTime(value, "at") ?? 0), next: null };
  }
  const from = parseTime(start, "start") ?? 0;
  const to = parseTime(end, "end") ?? duration;
  if (to === null) throw new ChitrasaarError("BAD_INPUT", "The length of this video is unknown. Give times in `at`, or give `end`.");
  if (to <= from) throw new ChitrasaarError("BAD_INPUT", "`end` must be after `start`.");

  if (every === undefined) {
    // The middle of equal parts, so neither a black first frame nor the very end is taken.
    const count = DEFAULT_COUNT;
    return { times: Array.from({ length: count }, (_, index) => from + ((to - from) * (index + 0.5)) / count), next: null };
  }
  if (!Number.isFinite(every) || every < 0.1) throw new ChitrasaarError("BAD_INPUT", "`every_seconds` must be a number of at least 0.1.");
  const total = Math.ceil((to - from) / every - 1e-9);
  const times = Array.from({ length: Math.min(total, MAX_FRAMES) }, (_, index) => from + index * every);
  return { times, next: total > MAX_FRAMES ? from + MAX_FRAMES * every : null };
}

async function grab(context, opened, time, width, { signal }) {
  const result = await context.run(
    context.commands.ffmpeg,
    [
      "-v", "error",
      // Before -i, ffmpeg seeks without reading everything that comes earlier.
      "-ss", String(Math.round(time * 1000) / 1000),
      ...opened.input,
      "-i", opened.path,
      "-frames:v", "1",
      "-an", "-sn",
      "-vf", `scale='min(${width},iw)':-2`,
      "-q:v", "4",
      "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
    ],
    { signal, timeoutMs: 90_000, binary: true },
  );
  return result.status === 0 && result.stdout.length ? result.stdout : null;
}

export async function frames(context, args = {}, { signal } = {}) {
  const width = args.width === undefined ? DEFAULT_WIDTH : Number(args.width);
  if (!Number.isInteger(width) || width < 160 || width > 1920) {
    throw new ChitrasaarError("BAD_INPUT", "`width` must be a whole number from 160 to 1920.");
  }
  const opened = await openSource(context, args.source, { signal });
  const { times, next } = planTimes({ at: args.at, every: args.every_seconds, start: args.start, end: args.end }, opened.duration);

  const results = new Array(times.length).fill(null);
  let taken = 0;
  const worker = async () => {
    while (taken < times.length) {
      const index = taken;
      taken += 1;
      results[index] = await grab(context, opened, times[index], width, { signal });
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  const images = [];
  const list = [];
  const missed = [];
  times.forEach((time, index) => {
    if (!results[index]) return missed.push(formatTime(time, { millis: true }));
    list.push({ image: list.length + 1, time_seconds: Math.round(time * 1000) / 1000, time: formatTime(time, { millis: true }) });
    images.push({ data: results[index].toString("base64"), mimeType: "image/jpeg" });
  });
  if (!images.length) {
    throw new ChitrasaarError("ENGINE_FAILED", "No picture could be read at those times.", {
      fix: opened.duration ? `The video is ${formatTime(opened.duration)} long.` : "Check the times.",
      retryable: true,
    });
  }

  return {
    data: { duration_seconds: opened.duration, width_limit: width, frames: list },
    warnings: missed.length ? [{ code: "FRAME_MISSING", message: `No picture at: ${missed.join(", ")}.` }] : [],
    next_cursor: next === null ? null : String(Math.round(next * 1000) / 1000),
    images,
  };
}
