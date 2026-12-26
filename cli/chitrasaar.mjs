#!/usr/bin/env node

import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createContext } from "../server/context.mjs";
import { runTool, VERSION } from "../server/tools.mjs";

const HELP = `chitrasaar ${VERSION}

  chitrasaar doctor             check the programs that are needed
  chitrasaar inspect <source>   facts about a video link or a local file
  chitrasaar transcript <source> [--lang hi] [--query words] [--start 1:00] [--end 2:00]
                                 [--format segments|text|srt|vtt] [--cursor n]
  chitrasaar frames <source>     [--at 5,1:30] [--every 10] [--start t] [--end t]
                                 [--width 800] [--out folder]
  chitrasaar fetch <link>        [--audio] [--quality 720p] [--container mp4] [--audio-format mp3]
                                 [--start t] [--end t] [--name n] [--folder f]
  chitrasaar clip <file>         [--start t] [--end t] [--format mp4] [--copy] [--name n] [--folder f]
  chitrasaar [mcp]               start the MCP server (stdio)

fetch and clip wait until the file is ready; Ctrl+C cancels.
Files go to Downloads/chitrasaar, or CHITRASAAR_OUTPUT_DIR.
`;

const OPTIONS = {
  lang: { type: "string" },
  query: { type: "string" },
  start: { type: "string" },
  end: { type: "string" },
  format: { type: "string" },
  cursor: { type: "string" },
  at: { type: "string" },
  every: { type: "string" },
  width: { type: "string" },
  out: { type: "string" },
  audio: { type: "boolean" },
  quality: { type: "string" },
  container: { type: "string" },
  "audio-format": { type: "string" },
  copy: { type: "boolean" },
  name: { type: "string" },
  folder: { type: "string" },
  help: { type: "boolean" },
};

function toolArgs(command, values, source) {
  const number = (value) => (value === undefined ? undefined : Number(value));
  const all = {
    source: /^https?:\/\//i.test(source) ? source : resolve(source),
    language: values.lang,
    query: values.query,
    start: values.start,
    end: values.end,
    format: values.format,
    cursor: values.cursor,
    at: values.at?.split(","),
    every_seconds: number(values.every),
    width: number(values.width),
    type: values.audio ? "audio" : undefined,
    quality: values.quality,
    container: values.container,
    audio_format: values["audio-format"],
    precise: values.copy ? false : undefined,
    name: values.name,
    folder: values.folder,
    // A command line run ends with the process, so it waits for the job.
    wait_seconds: command === "fetch" || command === "clip" ? Infinity : undefined,
  };
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined));
}

async function main() {
  const { values, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true });
  const [command = values.help ? "help" : "mcp", source] = positionals;

  if (command === "mcp") return import("../server/index.mjs");

  const needsSource = ["inspect", "transcript", "frames", "fetch", "clip"].includes(command);
  if (values.help || !(command === "doctor" || (needsSource && source))) {
    console.log(HELP);
    process.exitCode = command === "help" || values.help ? 0 : 1;
    return;
  }

  const context = createContext();
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  let shown = "";
  const onProgress = ({ stage, percent }) => {
    const line = `${stage} ${percent ?? 0}%`;
    if (line !== shown) process.stderr.write(`${(shown = line)}\n`);
  };
  const args = needsSource ? toolArgs(command, values, source) : {};
  const { images, ...output } = await runTool(context, command, args, { signal: controller.signal, onProgress });
  if (images) {
    const folder = resolve(values.out ?? "chitrasaar-frames");
    await mkdir(folder, { recursive: true });
    for (const [index, image] of images.entries()) {
      const file = join(folder, `frame-${output.data.frames[index].time.replaceAll(":", "-")}.jpg`);
      await writeFile(file, Buffer.from(image.data, "base64"));
      output.data.frames[index].file = file;
    }
  }
  console.log(JSON.stringify(output, null, 2));
  process.exitCode = output.ok ? 0 : 1;
}

await main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
