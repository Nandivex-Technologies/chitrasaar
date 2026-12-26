// Starts an outside program with an argument list, never through a shell.

import { spawn, spawnSync } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { ChitrasaarError } from "./errors.mjs";

const MAX_OUTPUT = 32 * 1024 * 1024;
// With a line listener the run can be long, so only the end of each stream is kept.
const TAIL = 64 * 1024;

/** Stops a program and everything it started; yt-dlp starts ffmpeg and a JavaScript runtime. */
function killTree(child) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

/** Calls `listener` for each line; ffmpeg ends its progress lines with a bare carriage return. */
function lineSplitter(listener) {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  return (chunk) => {
    const lines = (rest + decoder.write(chunk)).split(/[\r\n]+/);
    rest = lines.pop();
    for (const line of lines) if (line) listener(line);
  };
}

/** Resolves to { status, stdout, stderr }; `binary` keeps stdout as bytes. A non-zero exit is not an error here. */
export function run(command, args, { signal, timeoutMs = 60_000, maxBytes = MAX_OUTPUT, binary = false, onLine } = {}) {
  const [program, ...prefix] = Array.isArray(command) ? command : [command];
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ChitrasaarError("CANCELLED", "The call was cancelled."));

    const child = spawn(program, [...prefix, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      windowsHide: true,
      // Its own process group, so the whole tree can be stopped at once.
      detached: process.platform !== "win32",
    });
    let failure = null;

    const stop = (error) => {
      if (failure) return;
      failure = error;
      killTree(child);
    };
    const onAbort = () => stop(new ChitrasaarError("CANCELLED", "The call was cancelled."));
    const timer = setTimeout(
      () => stop(new ChitrasaarError("TIMEOUT", `${program} did not finish in ${timeoutMs / 1000} seconds.`, { retryable: true })),
      timeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });

    const collect = () => {
      const chunks = [];
      let size = 0;
      const split = onLine && lineSplitter(onLine);
      return {
        chunks,
        add(chunk) {
          chunks.push(chunk);
          size += chunk.length;
          if (split) {
            split(chunk);
            while (size > TAIL && chunks.length > 1) size -= chunks.shift().length;
          } else if (size > maxBytes) {
            stop(new ChitrasaarError("TOO_LARGE", `${program} returned too much output.`));
          }
        },
      };
    };
    const out = collect();
    const err = collect();
    child.stdout.on("data", (chunk) => out.add(chunk));
    child.stderr.on("data", (chunk) => err.add(chunk));

    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    child.on("error", (error) => {
      done();
      reject(
        error.code === "ENOENT"
          ? new ChitrasaarError("MISSING_DEPENDENCY", `${program} is not installed or not on PATH.`, { fix: "Run doctor." })
          : new ChitrasaarError("ENGINE_FAILED", `Could not start ${program}: ${error.message}`),
      );
    });
    child.on("close", (status) => {
      done();
      if (failure) return reject(failure);
      const stdout = Buffer.concat(out.chunks);
      resolve({ status, stdout: binary ? stdout : stdout.toString("utf8"), stderr: Buffer.concat(err.chunks).toString("utf8") });
    });
  });
}
