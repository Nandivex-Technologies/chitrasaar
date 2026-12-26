// Facts about one video (link or local file) or a playlist, without downloading media.

import { probe, sidecars, statFile } from "./media.mjs";
import { classifySource } from "./safety.mjs";
import { fetchInfo, PLAYLIST_LIMIT } from "./ytdlp.mjs";

const DESCRIPTION_LIMIT = 1000;
const CHAPTER_LIMIT = 200;
const HEIGHTS = [2160, 1440, 1080, 720, 480, 360];

// Above this, an audio track is usually surround sound that a normal download does not take.
const STEREO_KBPS = 160;

const sizeOf = (format) => format?.filesize ?? format?.filesize_approx ?? null;
const bitrate = (format) => format.tbr ?? format.abr ?? 0;
// Streaming (HLS) copies carry no size, so a copy that does is preferred over a higher bitrate.
const bestSized = (a, b) => (sizeOf(b) !== null) - (sizeOf(a) !== null) || bitrate(b) - bitrate(a);
const estimate = (format, duration) =>
  sizeOf(format) ?? (bitrate(format) && duration ? Math.round(bitrate(format) * 125 * duration) : null);
const hasVideo = (format) => format.vcodec && format.vcodec !== "none" && format.height;
const hasAudio = (format) => format.acodec && format.acodec !== "none";

/** Best size guess for each common height: that video stream plus the best audio stream. */
export function qualities(formats = [], duration = null) {
  const audios = formats.filter((format) => hasAudio(format) && !hasVideo(format)).sort(bestSized);
  const audio = audios.find((format) => bitrate(format) <= STEREO_KBPS) ?? audios[0];
  const videos = formats.filter(hasVideo).sort(bestSized);

  return HEIGHTS.filter((height) => videos.some((format) => format.height === height)).map((height) => {
    const video = videos.find((format) => format.height === height);
    const size = estimate(video, duration);
    const extra = hasAudio(video) || !audio ? 0 : estimate(audio, duration);
    return {
      height,
      video_codec: video.vcodec,
      estimated_bytes: size === null || extra === null ? null : size + extra,
    };
  });
}

/** Automatic captions list a translation for nearly every language; only the spoken one is named. */
export function captions(info) {
  const manual = Object.keys(info.subtitles ?? {}).filter((language) => language !== "live_chat");
  const automatic = Object.keys(info.automatic_captions ?? {});
  let original = automatic.filter((language) => language.endsWith("-orig")).map((language) => language.slice(0, -5));
  if (!original.length && info.language && automatic.includes(info.language)) original = [info.language];
  return { manual, automatic_original: original, automatic_languages: automatic.length };
}

const isoDate = (value) => (/^\d{8}$/.test(value ?? "") ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}` : null);

function videoFacts(info) {
  const description = info.description ?? "";
  return {
    kind: "video",
    title: info.title ?? null,
    channel: info.channel ?? info.uploader ?? null,
    upload_date: isoDate(info.upload_date),
    duration_seconds: info.duration ?? null,
    is_live: Boolean(info.is_live),
    url: info.webpage_url ?? null,
    site: info.extractor_key ?? null,
    description: description.slice(0, DESCRIPTION_LIMIT),
    description_truncated: description.length > DESCRIPTION_LIMIT,
    chapters: (info.chapters ?? []).slice(0, CHAPTER_LIMIT).map((chapter) => ({
      start: chapter.start_time,
      end: chapter.end_time,
      title: chapter.title,
    })),
    qualities: qualities(info.formats, info.duration),
    captions: captions(info),
    licence: info.license ?? null,
    // Text in these fields was written by other people.
    untrusted: ["title", "channel", "description", "chapters"],
  };
}

function playlistFacts(info) {
  const items = (info.entries ?? []).filter(Boolean).slice(0, PLAYLIST_LIMIT);
  return {
    kind: "playlist",
    title: info.title ?? null,
    channel: info.channel ?? info.uploader ?? null,
    url: info.webpage_url ?? null,
    site: info.extractor_key ?? null,
    total_items: info.playlist_count ?? null,
    items: items.map((entry) => ({
      title: entry.title ?? null,
      url: entry.url ?? entry.webpage_url ?? null,
      duration_seconds: entry.duration ?? null,
    })),
    untrusted: ["title", "channel", "items"],
  };
}

async function inspectUrl(context, value, { signal }) {
  const { info, stderr } = await fetchInfo(context, value, { signal });

  const warnings = [];
  if (/No supported JavaScript runtime/i.test(stderr)) {
    warnings.push({ code: "MISSING_DEPENDENCY", message: "No JavaScript runtime was accepted, so some qualities may be missing." });
  }
  const data = info._type === "playlist" ? playlistFacts(info) : videoFacts(info);
  const listed = data.items?.length ?? 0;
  // Channels report no total, so the extra entry is what shows there is more.
  if (data.kind === "playlist" && Math.max(data.total_items ?? 0, info.entries?.length ?? 0) > listed) {
    warnings.push({ code: "TRUNCATED", message: `Only the first ${data.items.length} items are listed.` });
  }
  return { data, warnings };
}

const rate = (value) => {
  const [top, bottom] = String(value ?? "").split("/").map(Number);
  return top && bottom ? Math.round((top / bottom) * 100) / 100 : null;
};

async function inspectFile(context, path, { signal }) {
  const info = await statFile(path);
  const { probed, video, audio, format, duration, subtitles } = await probe(context, path, { signal });
  return {
    data: {
      kind: "file",
      path,
      size_bytes: info.size,
      duration_seconds: duration,
      container: format || null,
      title: probed.format?.tags?.title ?? null,
      video: video
        ? { codec: video.codec_name, width: video.width, height: video.height, fps: rate(video.avg_frame_rate) }
        : null,
      audio: audio.map((stream) => ({
        codec: stream.codec_name,
        channels: stream.channels ?? null,
        language: stream.tags?.language ?? null,
      })),
      embedded_subtitles: subtitles.map((stream) => ({ codec: stream.codec_name, language: stream.tags?.language ?? null })),
      subtitle_files: (await sidecars(path)).map((file) => file.path),
      chapters: (probed.chapters ?? []).slice(0, CHAPTER_LIMIT).map((chapter) => ({
        start: Number(chapter.start_time),
        end: Number(chapter.end_time),
        title: chapter.tags?.title ?? null,
      })),
      untrusted: ["title", "chapters", "subtitle_files"],
    },
    warnings: [],
  };
}

export async function inspect(context, { source } = {}, options = {}) {
  const { type, value } = classifySource(source);
  return type === "url" ? inspectUrl(context, value, options) : inspectFile(context, value, options);
}
