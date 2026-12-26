// Where saved files go. Everything is written inside one output folder, and nothing is overwritten.

import { constants } from "node:fs";
import { copyFile, link, mkdir, readdir, rm, stat, statfs } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ChitrasaarError } from "./errors.mjs";

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const STALE_MS = 24 * 60 * 60_000;
// Kept free on the drive on top of what a job is expected to need.
const SPARE_BYTES = 200 * 1024 * 1024;

/** A file name without a folder, safe on Windows, macOS and Linux. */
export function cleanName(name) {
  if (name === undefined) return null;
  const clean = [...String(name).replace(/[<>:"/\\|?*\x00-\x1F]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "")]
    .slice(0, 100)
    .join("")
    .replace(/[. ]+$/, "");
  if (!clean) throw new ChitrasaarError("BAD_INPUT", "`name` has no usable characters.");
  return RESERVED.test(clean) ? `_${clean}` : clean;
}

/** `folder` is a sub-folder of the output folder, never a way out of it. */
export function outputFolder(root, folder) {
  const base = resolve(root);
  if (folder === undefined || folder === "") return base;
  const target = resolve(base, String(folder));
  const inside = relative(base, target);
  if (/^[\\/]/.test(String(folder)) || isAbsolute(String(folder)) || String(folder).includes(":") || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new ChitrasaarError("BAD_INPUT", "`folder` must be a sub-folder name inside the output folder.");
  }
  // Unfinished jobs live there and old ones are deleted.
  if (inside.split(sep)[0].toLowerCase().replace(/[. ]+$/, "") === ".partial") {
    throw new ChitrasaarError("BAD_INPUT", "`folder` cannot be .partial.");
  }
  return target;
}

/** A private folder for one job, so a cancelled or failed job leaves nothing behind. */
export async function makeStaging(root, id) {
  const partial = join(resolve(root), ".partial");
  const staging = join(partial, id);
  // Tried twice: a job that just ended may remove the empty parent in between.
  await mkdir(staging, { recursive: true }).catch(() => mkdir(staging, { recursive: true }));
  // Folders left by a server that was killed; recent ones may belong to another running server.
  for (const name of await readdir(partial).catch(() => [])) {
    const info = await stat(join(partial, name)).catch(() => null);
    if (info && Date.now() - info.mtimeMs > STALE_MS) await rm(join(partial, name), { recursive: true, force: true });
  }
  return staging;
}

export const remove = (folder) => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});

export async function folderBytes(folder) {
  let total = 0;
  for (const name of await readdir(folder).catch(() => [])) {
    total += (await stat(join(folder, name)).catch(() => null))?.size ?? 0;
  }
  return total;
}

export async function assertSpace(folder, bytes) {
  const info = await statfs(folder).catch(() => null);
  if (info && info.bavail * info.bsize < bytes + SPARE_BYTES) {
    throw new ChitrasaarError("DISK_FULL", "There is not enough free space on the drive of the output folder.");
  }
}

/** The finished file among the leftovers: the largest one that is not a temporary part. */
export async function finishedFile(staging) {
  let best = null;
  for (const name of await readdir(staging)) {
    if (/\.(part|ytdl)$|\.part-Frag/i.test(name)) continue;
    const info = await stat(join(staging, name));
    if (info.isFile() && info.size > (best?.size ?? 0)) best = { name, size: info.size };
  }
  if (!best) throw new ChitrasaarError("ENGINE_FAILED", "No finished file was produced.");
  return join(staging, best.name);
}

/** Moves a file into `folder`, adding (2), (3) ... instead of replacing one that is there. */
export async function place(file, folder, fileName) {
  await mkdir(folder, { recursive: true });
  const extension = extname(fileName);
  const stem = fileName.slice(0, fileName.length - extension.length);
  for (let number = 1; number <= 1000; number += 1) {
    const target = join(folder, number === 1 ? fileName : `${stem} (${number})${extension}`);
    try {
      // A hard link fails if the name is taken, so two jobs cannot replace each other.
      await link(file, target);
      return target;
    } catch (error) {
      if (error.code === "EEXIST") continue;
      try {
        await copyFile(file, target, constants.COPYFILE_EXCL);
        return target;
      } catch (copyError) {
        if (copyError.code !== "EEXIST") throw copyError;
      }
    }
  }
  throw new ChitrasaarError("BAD_INPUT", "Too many files with this name. Give another `name`.");
}
