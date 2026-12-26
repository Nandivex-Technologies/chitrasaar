// What fetch and clip share: a job that writes in a private folder under limits, then moves the result.

import { rmdir, stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { ChitrasaarError } from "./errors.mjs";
import { finishedFile, folderBytes, makeStaging, place, remove } from "./files.mjs";
import { snapshot } from "./jobs.mjs";
import { probe } from "./media.mjs";

export const DEFAULT_WAIT_SECONDS = 20;
export const MAX_WAIT_SECONDS = 300;

export const megabytes = (bytes) => `${Math.round(bytes / 1024 / 1024)} MB`;

export function waitSeconds(value, fallback = DEFAULT_WAIT_SECONDS) {
  if (value === undefined) return fallback;
  if (value === Infinity) return value;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_WAIT_SECONDS) {
    throw new ChitrasaarError("BAD_INPUT", `\`wait_seconds\` must be from 0 to ${MAX_WAIT_SECONDS}.`);
  }
  return seconds;
}

/**
 * Runs `work(staging, signal, update)` as a job and checks its size every moment.
 * The work is stopped if the files grow past the limit or nothing happens for too long.
 */
export function addSaveJob(context, kind, source, folder, work) {
  const { maxBytes, stallMs, outputDir } = context.settings;
  return context.jobs.add(kind, source, async (signal, update) => {
    const staging = await makeStaging(outputDir, `${process.pid}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6)}`);
    const inner = new AbortController();
    const forward = () => inner.abort();
    signal.addEventListener("abort", forward, { once: true });
    if (signal.aborted) forward();

    let breach = null;
    let lastBytes = 0;
    let lastChange = Date.now();
    const touch = () => {
      lastChange = Date.now();
    };
    const watch = setInterval(async () => {
      const bytes = await folderBytes(staging);
      if (bytes !== lastBytes) {
        lastBytes = bytes;
        touch();
        update({ bytes_written: bytes });
      }
      if (bytes > maxBytes) breach ??= new ChitrasaarError("TOO_LARGE", `The file grew past the limit of ${megabytes(maxBytes)}.`);
      if (Date.now() - lastChange > stallMs) breach ??= new ChitrasaarError("TIMEOUT", "Nothing happened for too long.", { retryable: true });
      if (breach) inner.abort();
    }, context.settings.watchMs);

    try {
      update({ stage: "starting" });
      await work(staging, inner.signal, (progress) => {
        touch();
        update(progress);
      });
      const made = await finishedFile(staging);
      const media = await probe(context, made, { signal: inner.signal });
      if (inner.signal.aborted) throw breach ?? new ChitrasaarError("CANCELLED", "The job was cancelled.");
      const path = await place(made, folder, basename(made));
      const { size } = await stat(path);
      update({ stage: "done", percent: 100, bytes_written: size });
      return {
        path,
        file_name: basename(path),
        size_bytes: size,
        duration_seconds: media.duration,
        video: media.video ? { codec: media.video.codec_name, width: media.video.width, height: media.video.height } : null,
        audio: media.audio.map((stream) => stream.codec_name),
        untrusted: ["path", "file_name"],
      };
    } catch (error) {
      throw breach ?? error;
    } finally {
      clearInterval(watch);
      signal.removeEventListener("abort", forward);
      await remove(staging);
      // Only succeeds when no other job is using it.
      await rmdir(dirname(staging)).catch(() => {});
    }
  });
}

/** Waits a little for a new job, so short work finishes in the same call. */
export async function answer(context, job, seconds, { signal, onProgress } = {}) {
  await context.jobs.wait(job, seconds * 1000, { signal, onProgress });
  // The caller gave up before learning the job id, so nobody could stop it later.
  if (signal?.aborted) {
    context.jobs.cancel(job.id);
    await context.jobs.wait(job, 30_000);
  }
  if (job.state === "failed" || job.state === "cancelled") {
    throw new ChitrasaarError(job.error.code, job.error.message, { fix: job.error.fix, retryable: job.error.retryable });
  }
  const warnings = job.finished ? [] : [{ code: "STILL_RUNNING", message: `Call job with id "${job.id}" to follow or cancel it.` }];
  return { data: snapshot(job), warnings };
}
