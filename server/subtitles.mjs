// Reads SRT and WebVTT text into [{ start, end, text }] and writes it back out.

import { formatTime } from "./time.mjs";

const TIMING = /^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/;
// Word-level timestamps inside a line mark YouTube's rolling captions, where each line appears twice.
const ROLLING = /<\d{1,2}:\d{2}:\d{2}\.\d{3}>/;

const seconds = (stamp) => stamp.replace(",", ".").split(":").reduce((total, part) => total * 60 + Number(part), 0);

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", lrm: "", rlm: "" };
const decode = (text) =>
  text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, name) => {
    if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? match;
    const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });

// Tags are removed before entities are decoded, so a written "&lt;div&gt;" stays in the text.
const clean = (line) => decode(line.replace(/<[^>]*>/g, "").replace(/\{\\[^}]*\}/g, "")).replace(/\s+/g, " ").trim();

function cues(content) {
  const found = [];
  let cue = null;
  for (const line of content.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const timing = line.match(TIMING);
    if (timing) {
      // A cue number right above the next timing line is not text.
      if (cue && /^\d+$/.test(cue.lines.at(-1)?.trim() ?? "")) cue.lines.pop();
      cue = { start: seconds(timing[1]), end: seconds(timing[2]), lines: [] };
      found.push(cue);
    } else if (line === "") {
      cue = null;
    } else {
      cue?.lines.push(line);
    }
  }
  return found;
}

export function parseSubtitles(content) {
  const rolling = ROLLING.test(content);
  const segments = [];
  let shown = [];
  for (const cue of cues(content)) {
    const lines = cue.lines.map(clean).filter(Boolean);
    let fresh = lines;
    if (rolling) {
      // Drop the leading lines that were already at the end of what is on screen.
      let repeat = Math.min(lines.length, shown.length);
      while (repeat && !shown.slice(-repeat).every((line, index) => line === lines[index])) repeat -= 1;
      fresh = lines.slice(repeat);
      if (lines.length) shown = lines;
    }
    if (!fresh.length) continue;
    const previous = segments.at(-1);
    // Rolling cues overlap the next one; a segment ends where the next begins.
    if (rolling && previous && previous.end > cue.start) previous.end = cue.start;
    segments.push({ start: cue.start, end: cue.end, text: fresh.join(" ") });
  }
  return segments;
}

export const toText = (segments) => segments.map((part) => `[${formatTime(part.start)}] ${part.text}`).join("\n");

export const toSrt = (segments) =>
  segments
    .map((part, index) => `${index + 1}\n${formatTime(part.start, { millis: true, separator: "," })} --> ${formatTime(part.end, { millis: true, separator: "," })}\n${part.text}\n`)
    .join("\n");

export const toVtt = (segments) =>
  `WEBVTT\n\n${segments
    .map((part) => `${formatTime(part.start, { millis: true })} --> ${formatTime(part.end, { millis: true })}\n${part.text}\n`)
    .join("\n")}`;
