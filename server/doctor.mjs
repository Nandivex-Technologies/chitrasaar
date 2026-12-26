// Health check. It reports and suggests; it never installs or changes anything.

const OLD_AFTER_DAYS = 90;

const FIXES = {
  "yt-dlp": {
    win32: "winget install yt-dlp.yt-dlp",
    darwin: "brew install yt-dlp",
    linux: 'pipx install "yt-dlp[default]"',
  },
  ffmpeg: {
    win32: "winget install Gyan.FFmpeg",
    darwin: "brew install ffmpeg",
    linux: "sudo apt install ffmpeg",
  },
};

const fixFor = (name, platform) => FIXES[name]?.[platform] ?? FIXES[name]?.linux ?? null;

async function probe(context, command, args, pattern, signal) {
  try {
    const result = await context.run(command, args, { signal, timeoutMs: 20_000 });
    if (result.status !== 0) return { found: false, version: null };
    return { found: true, version: result.stdout.match(pattern)?.[1] ?? null };
  } catch (error) {
    if (error.code === "CANCELLED") throw error;
    return { found: false, version: null };
  }
}

export function ageInDays(version, now = Date.now()) {
  const match = version?.match(/^(\d{4})\.(\d{2})\.(\d{2})/);
  if (!match) return null;
  return Math.floor((now - Date.UTC(match[1], match[2] - 1, match[3])) / 86_400_000);
}

export async function doctor(context, { signal } = {}) {
  const { commands, platform } = context;
  const [ytdlp, ffmpeg, ffprobe, deno] = await Promise.all([
    probe(context, commands.ytdlp, ["--version"], /^\s*(\S+)/, signal),
    probe(context, commands.ffmpeg, ["-version"], /ffmpeg version (\S+)/, signal),
    probe(context, commands.ffprobe, ["-version"], /ffprobe version (\S+)/, signal),
    probe(context, commands.deno, ["--version"], /deno (\S+)/, signal),
  ]);

  const check = (name, state, neededFor, fix) => ({
    name,
    ...state,
    needed_for: neededFor,
    fix: state.found ? null : fix,
  });
  const checks = [
    check("yt-dlp", ytdlp, "video links", fixFor("yt-dlp", platform)),
    check("ffmpeg", ffmpeg, "pictures, clips and merging", fixFor("ffmpeg", platform)),
    check("ffprobe", ffprobe, "reading local files", fixFor("ffmpeg", platform)),
    check("node", { found: true, version: process.versions.node }, "running Chitrasaar and YouTube's JavaScript", null),
    check("deno", deno, "optional: a second JavaScript runtime", null),
  ];

  const warnings = [];
  const age = ageInDays(ytdlp.version);
  if (age !== null && age > OLD_AFTER_DAYS) {
    warnings.push({
      code: "OUTDATED_ENGINE",
      message: `yt-dlp is ${age} days old. Video sites change often, so update it.`,
    });
  }
  for (const item of checks) {
    if (!item.found && item.fix) {
      warnings.push({ code: "MISSING_DEPENDENCY", message: `${item.name} was not found. Install: ${item.fix}` });
    }
  }

  return {
    data: {
      ready: { local_files: ffmpeg.found && ffprobe.found, links: ytdlp.found && ffmpeg.found },
      checks,
    },
    warnings,
  };
}
