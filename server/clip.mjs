// Cuts or converts a local file, as a background job. The original is never changed.

import { basename, extname, join } from "node:path";
import { ChitrasaarError } from "./errors.mjs";
import { assertSpace, cleanName, outputFolder } from "./files.mjs";
import { LOCAL_ONLY, probe, statFile } from "./media.mjs";
import { classifySource } from "./safety.mjs";
import { addSaveJob, answer, waitSeconds } from "./save.mjs";
import { formatTime, parseTime } from "./time.mjs";

export const CLIP_FORMATS = ["mp4", "mkv", "webm", "m4a", "mp3"];
const MAX_CLIP_MS = 6 * 60 * 60_000;

const H264 = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"];
const ENCODE = {
  mp4: [...H264, "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"],
  mkv: [...H264, "-c:a", "aac", "-b:a", "160k"],
  webm: ["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0", "-row-mt", "1", "-c:a", "libopus"],
  m4a: ["-c:a", "aac", "-b:a", "192k"],
  mp3: ["-c:a", "libmp3lame", "-q:a", "2"],
};
const AUDIO_ONLY = new Set(["m4a", "mp3"]);

export function clipArgs({ path, output, format, start, length, precise }) {
  const sound = AUDIO_ONLY.has(format);
  return [
    "-v", "error",
    "-progress", "pipe:1",
    ...(start ? ["-ss", String(start)] : []),
    ...LOCAL_ONLY,
    "-i", path,
    ...(length === null ? [] : ["-t", String(length)]),
    // The first picture stream that is not cover art, and every sound track.
    ...(sound ? ["-vn"] : ["-map", "0:V:0?"]),
    "-map", "0:a?",
    "-sn", "-dn",
    ...(precise ? ENCODE[format] : ["-c", "copy"]),
    output,
  ];
}

export async function clip(context, args = {}, options = {}) {
  const source = classifySource(args.source);
  if (source.type !== "file") throw new ChitrasaarError("BAD_INPUT", "clip works on a file on this computer. For part of a link use fetch with start and end.");
  if (args.format !== undefined && !CLIP_FORMATS.includes(args.format)) {
    throw new ChitrasaarError("BAD_INPUT", `\`format\` must be one of: ${CLIP_FORMATS.join(", ")}.`);
  }
  const start = parseTime(args.start, "start");
  const end = parseTime(args.end, "end");
  if (start === null && end === null && args.format === undefined) {
    throw new ChitrasaarError("BAD_INPUT", "Give `start`, `end` or `format`.");
  }
  if (start !== null && end !== null && end <= start) throw new ChitrasaarError("BAD_INPUT", "`end` must be after `start`.");
  const precise = args.precise !== false;
  const seconds = waitSeconds(args.wait_seconds);
  const given = cleanName(args.name);
  const folder = outputFolder(context.settings.outputDir, args.folder);

  const info = await statFile(source.value);
  const { video, audio, duration } = await probe(context, source.value, options);
  const format = args.format ?? (video ? "mp4" : "m4a");
  if (AUDIO_ONLY.has(format) && !audio.length) throw new ChitrasaarError("UNSUPPORTED_SOURCE", "This file has no sound.");
  if (!AUDIO_ONLY.has(format) && !video) throw new ChitrasaarError("UNSUPPORTED_SOURCE", "This file has no picture. Use format m4a or mp3.");
  if (duration !== null && start !== null && start >= duration) throw new ChitrasaarError("BAD_INPUT", `\`start\` is past the end; the file is ${formatTime(duration)} long.`);

  const until = end === null ? duration : duration === null ? end : Math.min(end, duration);
  const length = until === null ? null : until - (start ?? 0);
  const cut = start !== null || end !== null;
  const stem = basename(source.value, extname(source.value));
  const fileName = `${given ?? cleanName(cut ? `${stem} ${formatTime(start ?? 0).replaceAll(":", "-")}` : stem)}.${format}`;

  const job = addSaveJob(context, "clip", source.value, folder, async (staging, signal, update) => {
    await assertSpace(context.settings.outputDir, info.size);
    const result = await context.run(
      context.commands.ffmpeg,
      clipArgs({ path: source.value, output: join(staging, fileName), format, start, length: end === null ? null : length, precise }),
      {
        signal,
        timeoutMs: MAX_CLIP_MS,
        onLine: (line) => {
          const micros = line.match(/^out_time_us=(\d+)/)?.[1];
          if (micros && length) update({ stage: "processing", percent: Math.min(99, Math.floor(Number(micros) / 10_000 / length)) });
        },
      },
    );
    if (result.status !== 0) {
      throw new ChitrasaarError("ENGINE_FAILED", `ffmpeg could not make this file. ${result.stderr.trim().split(/\r?\n/).at(-1)?.slice(0, 200) ?? ""}`.trim(), {
        fix: precise ? null : "Try again with precise: true.",
      });
    }
  });
  return answer(context, job, seconds, options);
}
