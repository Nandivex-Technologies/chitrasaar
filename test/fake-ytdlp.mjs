// Stands in for yt-dlp so link tests never touch a real site.

import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const after = (name) => args[args.indexOf(name) + 1];

if (args.includes("--load-info-json")) {
  // A caption download: YouTube's rolling captions, where each line is sent twice.
  const track = after("--sub-langs").slice(1, -1).replaceAll("\\", "");
  writeFileSync(
    after("--output").replace("%(ext)s", `${track}.vtt`),
    [
      "WEBVTT",
      "",
      "00:00:00.000 --> 00:00:02.350",
      " ",
      "नमस्ते<00:00:00.400><c> दोस्तों</c>",
      "",
      "00:00:02.350 --> 00:00:02.360",
      "नमस्ते दोस्तों",
      " ",
      "",
      "00:00:02.360 --> 00:00:05.000",
      "नमस्ते दोस्तों",
      "a &lt;div&gt;<00:00:02.800><c> tag</c>",
      "",
    ].join("\n"),
  );
} else if (args.includes("--paths")) {
  download(args.at(-1), after("--paths"), after("--output").replace("%(title).120B [%(id)s]", "clip [abc]").replace("%(ext)s", "wav").replaceAll("%%", "%"));
} else if (args.includes("--version")) {
  console.log("2026.12.01");
} else if (args.at(-1).includes("private")) {
  console.error("ERROR: [youtube] abc: Private video. Sign in if you've been granted access");
  process.exitCode = 1;
} else {
  console.log(
    JSON.stringify({
      title: "चित्र का सार",
      channel: "Test channel",
      upload_date: "20261201",
      duration: 90,
      webpage_url: args.at(-1),
      extractor_key: "Youtube",
      formats: [
        { vcodec: "none", acodec: "mp4a", abr: 128, filesize: 100 },
        { vcodec: "avc1", acodec: "none", height: 720, filesize: 900 },
      ],
      subtitles: { en: [], live_chat: [] },
      automatic_captions: { "hi-orig": [], hi: [], en: [], fr: [] },
    }),
  );
}

/** Stands in for a download: a short silent sound, or a slow or an oversized one. */
function download(url, folder, name) {
  const report = (done) => console.log(`chitrasaar-progress ${done} 100 NA`);
  if (url.includes("slow")) {
    // yt-dlp starts other programs, which must be stopped with it.
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    writeFileSync(join(folder, "video.mp4.part"), "part");
    if (process.env.FAKE_PID_FILE) writeFileSync(process.env.FAKE_PID_FILE, String(child.pid));
    report(10);
    setInterval(() => {}, 1000);
  } else if (url.includes("big")) {
    writeFileSync(join(folder, "video.mp4.part"), Buffer.alloc(3 * 1024 * 1024));
    setInterval(() => {}, 1000);
  } else {
    const samples = Buffer.alloc(8000 * 2);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + samples.length, 4);
    header.write("WAVEfmt ", 8);
    [16, 1 | (1 << 16), 8000, 16000, 2 | (16 << 16)].forEach((value, index) => header.writeUInt32LE(value, 16 + index * 4));
    header.write("data", 36);
    header.writeUInt32LE(samples.length, 40);
    report(50);
    writeFileSync(join(folder, name), Buffer.concat([header, samples]));
    report(100);
  }
}
