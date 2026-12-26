// Following and stopping background jobs.

import { ChitrasaarError } from "./errors.mjs";
import { snapshot } from "./jobs.mjs";
import { waitSeconds } from "./save.mjs";

export async function job(context, args = {}, { signal, onProgress } = {}) {
  const { action = "status", id } = args;
  if (action === "list") return { data: { jobs: context.jobs.list().map(snapshot) }, warnings: [] };
  if (action !== "status" && action !== "cancel") throw new ChitrasaarError("BAD_INPUT", "`action` must be status, cancel or list.");
  if (!id) throw new ChitrasaarError("BAD_INPUT", "Give the `id` of the job.");

  if (action === "cancel") {
    const stopped = context.jobs.cancel(id);
    // Wait for the programs to be stopped and the part files removed.
    await context.jobs.wait(stopped, 30_000);
    return { data: snapshot(stopped), warnings: [] };
  }
  const found = context.jobs.get(id);
  await context.jobs.wait(found, waitSeconds(args.wait_seconds, 0) * 1000, { signal, onProgress });
  return { data: snapshot(found), warnings: [] };
}
