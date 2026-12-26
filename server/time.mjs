// Times are seconds inside the program; agents may also write 1:30 or 00:01:30.5.

import { ChitrasaarError } from "./errors.mjs";

export function parseTime(value, name) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  const text = String(value).trim();
  if (/^(\d+:){0,2}\d+(\.\d+)?$/.test(text)) {
    return text.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  }
  throw new ChitrasaarError("BAD_INPUT", `\`${name}\` must be seconds or a time like 1:30 or 00:01:30.`);
}

export function formatTime(seconds, { millis = false, separator = "." } = {}) {
  const total = Math.max(0, Math.round(seconds * 1000));
  const two = (number) => String(number).padStart(2, "0");
  const clock = `${two(Math.floor(total / 3_600_000))}:${two(Math.floor(total / 60_000) % 60)}:${two(Math.floor(total / 1000) % 60)}`;
  return millis ? `${clock}${separator}${String(total % 1000).padStart(3, "0")}` : clock;
}
