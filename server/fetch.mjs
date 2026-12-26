// Saves one video or its sound from a link, as a background job.

import { ChitrasaarError, fromYtdlp } from "./errors.mjs";
import { assertSpace, cleanName, outputFolder } from "./files.mjs";
import { qualities } from "./inspect.mjs";
import { classifySource } from "./safety.mjs";
import { addSaveJob, answer, megabytes, waitSeconds } from "./save.mjs";
import { parseTime } from "./time.mjs";
import { BASE_ARGS, fetchInfo } from "./ytdlp.mjs";

export const QUALITIES = ["best", "2160p", "1440p", "1080p", "720p", "480p", "360p"];
export const CONTAINERS = ["mp4", "mkv", "webm"];
export const AUDIO_FORMATS = ["m4a", "mp3"];
const MAX_DOWNLOAD_MS = 6 * 60 * 60_000;
const PROGRESS = "chitrasaar-progress";

// Surround tracks are several times larger and rarely wanted.
const STEREO = "ba[audio_channels<=?2]";

function formatArgs({ type, quality, container, audioFormat }) {
  if (type === "audio") {
    return [
      "-f", `${STEREO}/ba/b`,
      ...(audioFormat === "m4a" ? ["-S", "acodec:m4a"] : []),
      "--extract-audio", "--audio-format", audioFormat, "--audio-quality", "0",
    ];
  }
  // The height comes first, then the codecs that fit the container best.
  const sort = [quality === "best" ? "res" : `res:${parseInt(quality, 10)}`];
  if (container === "mp4") sort.push("vcodec:h264", "acodec:m4a");
  if (container === "webm") sort.push("vcodec:vp9", "acodec:opus");
  return [
    "-f", `bv*+${STEREO}/bv*+ba/b`,
    "-S", sort.join(","),
    "--merge-output-format", container,
    "--remux-video", container,
  ];
}

export function fetchArgs(options) {
  const { url, staging, name, start, end } = options;
  return [
    ...BASE_ARGS,
    "--no-playlist",
    "--no-mtime",
    "--retries", "3",
    "--fragment-retries", "3",
    "--newline",
    "--progress",
    "--progress-template",
    `download:${PROGRESS} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s`,
    ...formatArgs(options),
    ...(start !== null || end !== null
      ? ["--download-sections", `*${start ?? 0}-${end ?? "inf"}`, "--force-keyframes-at-cuts"]
      : []),
    "--windows-filenames",
    "--paths", staging,
    "--output", name ? `${name.replaceAll("%", "%%")}.%(ext)s` : "%(title).120B [%(id)s].%(ext)s",
    "--",
    url,
  ];
}

/** Progress from yt-dlp's own lines, or from ffmpeg's when it cuts a part out of a stream. */
export function readProgress(line, sectionSeconds) {
  if (line.startsWith(PROGRESS)) {
    const [done, total, guess] = line.slice(PROGRESS.length).trim().split(/\s+/).map(Number);
    const size = total || guess;
    return { stage: "downloading", ...(size ? { percent: Math.min(99, Math.floor((done / size) * 100)) } : {}) };
  }
  if (/^\[(Merger|ExtractAudio|VideoRemuxer|FixupM3u8|Fixup)/.test(line)) return { stage: "processing" };
  const time = line.match(/\btime=(\d+):(\d{2}):(\d{2}(\.\d+)?)/);
  if (time && sectionSeconds) {
    const done = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
    return { stage: "downloading", percent: Math.min(99, Math.floor((done / sectionSeconds) * 100)) };
  }
  return null;
}

/** Expected size of what will be saved, or null when the site does not say. */
function expectedBytes(info, { type, quality }) {
  const duration = info.duration;
  if (type === "audio") return duration ? Math.round(duration * 125 * 160) : null;
  const list = qualities(info.formats, duration);
  if (!list.length) return info.filesize ?? info.filesize_approx ?? null;
  const height = quality === "best" ? Infinity : parseInt(quality, 10);
  return (list.find((item) => item.height <= height) ?? list.at(-1)).estimated_bytes;
}

export async function fetchMedia(context, args = {}, options = {}) {
  const { type = "video", quality = "1080p", container = "mp4", audio_format: audioFormat = "m4a" } = args;
  const oneOf = (value, list, name) => {
    if (!list.includes(value)) throw new ChitrasaarError("BAD_INPUT", `\`${name}\` must be one of: ${list.join(", ")}.`);
  };
  oneOf(type, ["video", "audio"], "type");
  oneOf(quality, QUALITIES, "quality");
  oneOf(container, CONTAINERS, "container");
  oneOf(audioFormat, AUDIO_FORMATS, "audio_format");
  const start = parseTime(args.start, "start");
  const end = parseTime(args.end, "end");
  if (start !== null && end !== null && end <= start) throw new ChitrasaarError("BAD_INPUT", "`end` must be after `start`.");
  const seconds = waitSeconds(args.wait_seconds);
  const name = cleanName(args.name);
  const folder = outputFolder(context.settings.outputDir, args.folder);

  const source = classifySource(args.source);
  if (source.type !== "url") throw new ChitrasaarError("BAD_INPUT", "fetch saves from a link. For a file on this computer use clip.");
  const { info } = await fetchInfo(context, source.value, options);
  if (info._type === "playlist") throw new ChitrasaarError("BAD_INPUT", "That link is a playlist. Give the link of one video.");
  if (info.is_live) throw new ChitrasaarError("BAD_INPUT", "Live streams are not supported.");

  const { maxBytes, maxSeconds, outputDir } = context.settings;
  const duration = info.duration ?? null;
  const section = start !== null || end !== null;
  const wanted = section && (end ?? duration) !== null ? (end ?? duration) - (start ?? 0) : duration;
  if (wanted !== null && wanted <= 0) throw new ChitrasaarError("BAD_INPUT", "`start` is past the end of the video.");
  if (wanted !== null && wanted > maxSeconds) {
    throw new ChitrasaarError("TOO_LONG", `That is longer than the limit of ${maxSeconds / 3600} hours.`, { fix: "Ask for a part with start and end." });
  }
  let expected = expectedBytes(info, { type, quality });
  if (expected !== null && section && duration) expected = Math.round(expected * Math.min(1, wanted / duration));
  if (expected !== null && expected > maxBytes) {
    throw new ChitrasaarError("TOO_LARGE", `That is about ${megabytes(expected)}; the limit is ${megabytes(maxBytes)}.`, {
      fix: "Ask for a lower quality, audio only, or a part with start and end.",
    });
  }

  const job = addSaveJob(context, "fetch", source.value, folder, async (staging, signal, update) => {
    // Video and audio are written apart and then merged, so twice the size is needed for a moment.
    await assertSpace(outputDir, (expected ?? 0) * 2);
    const result = await context.run(
      context.commands.ytdlp,
      fetchArgs({ url: source.value, staging, name, start, end, type, quality, container, audioFormat }),
      {
        signal,
        timeoutMs: MAX_DOWNLOAD_MS,
        onLine: (line) => {
          const progress = readProgress(line, section ? wanted : null);
          if (progress) update(progress);
        },
      },
    );
    if (result.status !== 0) throw fromYtdlp(result.stderr);
  });
  return answer(context, job, seconds, options);
}
