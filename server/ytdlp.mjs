// Every call to yt-dlp goes through here, with the same safe arguments.

import { ChitrasaarError, fromYtdlp } from "./errors.mjs";
import { checkUrl } from "./safety.mjs";

export const PLAYLIST_LIMIT = 25;
const INFO_TTL_MS = 10 * 60_000;

export const BASE_ARGS = [
  "--ignore-config",
  "--encoding", "utf-8",
  // yt-dlp only uses Deno unless told otherwise; this Node is known to exist.
  "--js-runtimes", `node:${process.execPath}`,
  "--socket-timeout", "20",
];

export function infoArgs(url) {
  return [
    ...BASE_ARGS,
    "--dump-single-json",
    "--flat-playlist",
    "--no-playlist",
    // One more than is shown, to know whether the list was cut.
    "--playlist-end", String(PLAYLIST_LIMIT + 1),
    "--",
    url,
  ];
}

/** yt-dlp's description of a link, kept for a few minutes so paging does not ask the site again. */
export async function fetchInfo(context, value, { signal } = {}) {
  const url = await checkUrl(value, { lookup: context.lookup });
  return context.cache.get(`info:${url}`, INFO_TTL_MS, async () => {
    const result = await context.run(context.commands.ytdlp, infoArgs(url), { signal, timeoutMs: 120_000 });
    if (result.status !== 0) throw fromYtdlp(result.stderr);
    try {
      return { info: JSON.parse(result.stdout), stderr: result.stderr };
    } catch {
      throw new ChitrasaarError("ENGINE_FAILED", "yt-dlp did not return readable data.", { fix: "Run doctor." });
    }
  });
}

/** Writes one caption track into `folder`, using information already fetched. */
export async function downloadCaptions(context, { infoFile, language, automatic, output }, { signal } = {}) {
  const result = await context.run(
    context.commands.ytdlp,
    [
      ...BASE_ARGS,
      "--skip-download",
      automatic ? "--write-auto-subs" : "--write-subs",
      // --sub-langs takes patterns, so the exact language is anchored and escaped.
      "--sub-langs", `^${language.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
      "--sub-format", "vtt/srt/best",
      "--output", output,
      "--load-info-json", infoFile,
    ],
    { signal, timeoutMs: 120_000 },
  );
  if (result.status !== 0) throw fromYtdlp(result.stderr);
}
