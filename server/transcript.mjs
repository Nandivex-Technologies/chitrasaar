// What is said, and when: from a caption track (link) or a subtitle file or stream (local).

import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { ChitrasaarError } from "./errors.mjs";
import { LOCAL_ONLY, probe, sidecars, statFile } from "./media.mjs";
import { classifySource } from "./safety.mjs";
import { parseSubtitles, toSrt, toText, toVtt } from "./subtitles.mjs";
import { parseTime } from "./time.mjs";
import { downloadCaptions, fetchInfo } from "./ytdlp.mjs";

export const FORMATS = ["segments", "text", "srt", "vtt"];
export const DEFAULT_CHARS = 12_000;
export const MAX_CHARS = 50_000;
const MAX_SUBTITLE_BYTES = 20 * 1024 * 1024;
const TTL_MS = 10 * 60_000;
const TEXT_SUBTITLES = new Set(["subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text"]);
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9_]+)*$/;

// Containers name languages with three letters.
const THREE_LETTER = {
  en: ["eng"], hi: ["hin"], bn: ["ben"], ta: ["tam"], te: ["tel"], mr: ["mar"], gu: ["guj"], kn: ["kan"],
  ml: ["mal"], pa: ["pan"], ur: ["urd"], es: ["spa"], fr: ["fra", "fre"], de: ["deu", "ger"], ja: ["jpn"],
  ko: ["kor"], zh: ["zho", "chi"], pt: ["por"], ru: ["rus"], ar: ["ara"], it: ["ita"],
};

const base = (language) => language.toLowerCase().split(/[-_]/)[0];
const sameLanguage = (found, wanted) =>
  Boolean(found) && (base(found) === base(wanted) || (THREE_LETTER[base(wanted)] ?? []).includes(found.toLowerCase()));

const noCaptions = (message) =>
  new ChitrasaarError("NO_CAPTIONS", message, { fix: "Speech-to-text is not built yet. Give a .srt or .vtt file if you have one." });

/** Subtitle bytes as text; some Windows tools write UTF-16. */
function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  return bytes.toString("utf8");
}

async function readSubtitleFile(path) {
  const info = await statFile(path);
  if (info.size > MAX_SUBTITLE_BYTES) throw new ChitrasaarError("TOO_LARGE", "The subtitle file is larger than 20 MB.");
  return decodeText(await readFile(path));
}

async function fromFile(context, path, language, { signal }) {
  if (/\.(srt|vtt)$/i.test(extname(path))) {
    return { content: await readSubtitleFile(path), kind: "file", language: language ?? null };
  }
  await statFile(path);
  const files = await sidecars(path);
  const file = language
    ? files.find((item) => sameLanguage(item.language, language))
    : (files.find((item) => !item.language) ?? files[0]);
  if (file) return { content: await readSubtitleFile(file.path), kind: "file", language: file.language };

  const { subtitles } = await probe(context, path, { signal });
  const readable = subtitles.map((stream, index) => ({ stream, index })).filter(({ stream }) => TEXT_SUBTITLES.has(stream.codec_name));
  const chosen = language ? readable.find(({ stream }) => sameLanguage(stream.tags?.language, language)) : readable[0];
  if (!chosen) {
    const have = [...files.map((item) => item.language ?? "unnamed file"), ...readable.map(({ stream }) => stream.tags?.language ?? "und")];
    if (have.length) throw noCaptions(`No subtitles in "${language}". Available: ${have.join(", ")}.`);
    throw noCaptions("This file has no subtitle file beside it and no text subtitles inside it.");
  }
  const result = await context.run(
    context.commands.ffmpeg,
    ["-v", "error", ...LOCAL_ONLY, "-i", path, "-map", `0:s:${chosen.index}`, "-f", "webvtt", "pipe:1"],
    { signal, timeoutMs: 180_000 },
  );
  if (result.status !== 0) throw new ChitrasaarError("ENGINE_FAILED", "ffmpeg could not read the subtitles in this file.");
  return { content: result.stdout, kind: "embedded", language: chosen.stream.tags?.language ?? null };
}

/**
 * The best caption track: one written by a person before an automatic one, and the
 * spoken language before a machine translation.
 */
export function chooseTrack(info, language) {
  const manual = Object.keys(info.subtitles ?? {}).filter((key) => key !== "live_chat");
  const automatic = Object.keys(info.automatic_captions ?? {});
  const spoken = automatic.find((key) => key.endsWith("-orig")) ?? (automatic.includes(info.language) ? info.language : null);
  const match = (keys, wanted) => keys.find((key) => key === wanted) ?? keys.find((key) => base(key) === base(wanted));

  if (language) {
    const written = match(manual, language);
    if (written) return { key: written, automatic: false };
    if (spoken && base(spoken) === base(language)) return { key: spoken, automatic: true };
    const machine = match(automatic, language);
    if (machine) return { key: machine, automatic: true, translated: Boolean(spoken) && base(spoken) !== base(language) };
    return null;
  }
  for (const wanted of [info.language, spoken && base(spoken), "en"]) {
    const written = wanted && match(manual, wanted);
    if (written) return { key: written, automatic: false };
  }
  if (spoken) return { key: spoken, automatic: true };
  if (manual.length) return { key: manual[0], automatic: false };
  const english = match(automatic, "en") ?? automatic[0];
  return english ? { key: english, automatic: true } : null;
}

async function fromUrl(context, value, language, { signal }) {
  const { info } = await fetchInfo(context, value, { signal });
  if (info._type === "playlist") throw new ChitrasaarError("BAD_INPUT", "That link is a playlist. Give the link of one video.");
  const track = chooseTrack(info, language);
  if (!track) {
    throw noCaptions(language ? `This video has no captions in "${language}".` : "This video has no captions.");
  }

  const folder = await mkdtemp(join(tmpdir(), "chitrasaar-"));
  try {
    const infoFile = join(folder, "info.json");
    await writeFile(infoFile, JSON.stringify(info));
    await downloadCaptions(context, { infoFile, language: track.key, automatic: track.automatic, output: join(folder, "captions.%(ext)s") }, { signal });
    const name = (await readdir(folder)).find((file) => /\.(vtt|srt)$/i.test(file));
    if (!name) throw noCaptions("The site did not give a caption file for this video.");
    if ((await stat(join(folder, name))).size > MAX_SUBTITLE_BYTES) throw new ChitrasaarError("TOO_LARGE", "The captions are larger than 20 MB.");
    return {
      content: decodeText(await readFile(join(folder, name))),
      kind: track.automatic ? "automatic" : "manual",
      language: track.key.replace(/-orig$/, ""),
      translated: Boolean(track.translated),
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function load(context, source, language, options) {
  const { type, value } = classifySource(source);
  // A changed file must be read again, so its size and time are part of the key.
  const info = type === "file" ? await statFile(value) : null;
  const key = `transcript:${value}:${language ?? ""}:${info ? `${info.size}:${info.mtimeMs}` : ""}`;
  return context.cache.get(key, TTL_MS, async () => {
    const { content, ...track } =
      type === "url" ? await fromUrl(context, value, language, options) : await fromFile(context, value, language, options);
    const segments = parseSubtitles(content);
    if (!segments.length) throw noCaptions("The subtitles contain no readable text.");
    return { ...track, segments };
  });
}

/** Segments that contain the words, including a phrase split over two segments. */
export function search(segments, query) {
  const fold = (text) => text.normalize("NFC").toLocaleLowerCase();
  const wanted = fold(query).replace(/\s+/g, " ").trim();
  const texts = segments.map((part) => fold(part.text));
  const hits = new Set();
  texts.forEach((text, index) => {
    if (text.includes(wanted)) return hits.add(index);
    const next = texts[index + 1];
    if (next !== undefined && !next.includes(wanted) && `${text} ${next}`.includes(wanted)) {
      hits.add(index);
      hits.add(index + 1);
    }
  });
  return [...hits].sort((a, b) => a - b).map((index) => segments[index]);
}

const round = (value) => Math.round(value * 100) / 100;

export async function transcript(context, args = {}, options = {}) {
  const { source, language, query, format = "segments", cursor } = args;
  if (language !== undefined && !LANGUAGE.test(language)) {
    throw new ChitrasaarError("BAD_INPUT", "`language` must be a code like en, hi or pt-BR.");
  }
  if (!FORMATS.includes(format)) throw new ChitrasaarError("BAD_INPUT", `\`format\` must be one of: ${FORMATS.join(", ")}.`);
  if (query !== undefined && !String(query).trim()) throw new ChitrasaarError("BAD_INPUT", "`query` is empty.");
  const start = parseTime(args.start, "start");
  const end = parseTime(args.end, "end");
  if (start !== null && end !== null && end <= start) throw new ChitrasaarError("BAD_INPUT", "`end` must be after `start`.");
  const from = cursor === undefined || cursor === null ? 0 : Number(cursor);
  if (!Number.isInteger(from) || from < 0) throw new ChitrasaarError("BAD_INPUT", "`cursor` must be the next_cursor of an earlier call.");
  const budget = Math.min(Math.max(Number(args.max_chars) || DEFAULT_CHARS, 500), MAX_CHARS);

  const track = await load(context, source, language, options);
  let selected = track.segments.filter((part) => (start === null || part.end > start) && (end === null || part.start < end));
  if (query !== undefined) selected = search(selected, String(query));

  // A page is filled up to the size budget and always holds at least one segment.
  const page = [];
  let size = 0;
  for (let index = from; index < selected.length; index += 1) {
    size += selected[index].text.length + 24;
    if (page.length && size > budget) break;
    page.push(selected[index]);
  }
  const next = from + page.length;

  const warnings = [];
  if (track.kind === "automatic") {
    warnings.push({ code: "AUTO_CAPTIONS", message: "These captions were made automatically, so words and names may be wrong." });
  }
  if (track.translated) warnings.push({ code: "TRANSLATED", message: `These captions are a machine translation into ${track.language}.` });

  const written = { text: toText, srt: toSrt, vtt: toVtt }[format];
  return {
    data: {
      language: track.language,
      kind: track.kind,
      total_segments: selected.length,
      first_segment: page.length ? from : null,
      returned_segments: page.length,
      last_time_seconds: round(track.segments.at(-1).end),
      ...(written
        ? { [format === "text" ? "text" : "subtitles"]: written(page) }
        : { segments: page.map((part) => ({ start: round(part.start), end: round(part.end), text: part.text })) }),
      untrusted: ["segments", "text", "subtitles"],
    },
    warnings,
    next_cursor: next < selected.length ? String(next) : null,
  };
}
