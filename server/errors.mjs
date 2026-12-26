// Every failure an agent sees has a stable code, a plain message and, where there is one, a fix.

export class ChitrasaarError extends Error {
  constructor(code, message, { fix = null, retryable = false } = {}) {
    super(message);
    this.name = "ChitrasaarError";
    this.code = code;
    this.fix = fix;
    this.retryable = retryable;
  }
}

export function toFailure(error) {
  const known = error instanceof ChitrasaarError;
  return {
    ok: false,
    code: known ? error.code : "ENGINE_FAILED",
    message: known ? error.message : `Unexpected error: ${error.message}`,
    fix: known ? error.fix : null,
    retryable: known ? error.retryable : false,
  };
}

// Order matters: a bot check also says "sign in", so it is tested before the login rule.
const YTDLP_RULES = [
  [
    /confirm you.{0,3}re not a bot|captcha/i,
    "BOT_CHECK",
    "The site asked for a bot check. Chitrasaar does not get around it.",
    { fix: "Try later, or from another network. Use a local file if you have one." },
  ],
  [
    /private video|members[- ]only|login required|requires? (authentication|login)|sign in|age[- ]restricted/i,
    "PRIVATE_OR_LOGIN",
    "This video is private or needs a login.",
    {},
  ],
  [/HTTP Error 429|too many requests|rate[- ]limit/i, "RATE_LIMITED", "The site is limiting requests.", { retryable: true, fix: "Wait a few minutes and try again." }],
  [/not (made )?available in your (country|location)|geo[- ]?restrict/i, "REGION_BLOCKED", "This video is not available in your region.", {}],
  [/Unsupported URL/i, "UNSUPPORTED_SOURCE", "No video was found that yt-dlp can read at this link.", {}],
  [/video (is )?unavailable|HTTP Error 404|has been removed|does not exist/i, "NOT_FOUND", "The video was not found or has been removed.", {}],
  [/no space left|not enough space|disk quota/i, "DISK_FULL", "The drive is full.", {}],
  [/ffmpeg is not installed|ffprobe and ffmpeg not found/i, "MISSING_DEPENDENCY", "ffmpeg was not found.", { fix: "Run doctor." }],
  [/no such option/i, "OUTDATED_ENGINE", "yt-dlp is too old for Chitrasaar.", { fix: "Update yt-dlp, then run doctor." }],
  [/timed out|connection (reset|refused)|temporary failure|getaddrinfo|unable to download webpage/i, "ENGINE_FAILED", "The site could not be reached.", { retryable: true, fix: "Check the network and try again." }],
];

export function fromYtdlp(stderr) {
  const lines = String(stderr).split(/\r?\n/).filter((line) => line.startsWith("ERROR:"));
  const text = lines.length ? lines.join("\n") : String(stderr);
  for (const [pattern, code, message, options] of YTDLP_RULES) {
    if (pattern.test(text)) return new ChitrasaarError(code, message, options);
  }
  const detail = (lines.at(-1) ?? String(stderr).trim().split(/\r?\n/).at(-1) ?? "").slice(0, 300);
  return new ChitrasaarError("ENGINE_FAILED", `yt-dlp failed. ${detail}`.trim(), { fix: "Run doctor to check for an old yt-dlp." });
}
