// Long work that outlives one tool call. Jobs live in memory and end when the server stops.

import { randomBytes } from "node:crypto";
import { ChitrasaarError, toFailure } from "./errors.mjs";

const KEPT = 100;

export function createJobs(parallel = 2) {
  const jobs = new Map();
  const queue = [];
  let running = 0;

  const finish = (job, state) => {
    job.state = state;
    job.finished = Date.now();
    job.settle();
  };

  const startNext = () => {
    while (running < parallel && queue.length) {
      const job = queue.shift();
      running += 1;
      job.state = "running";
      job
        .work(job.controller.signal, (progress) => {
          job.progress = { ...job.progress, ...progress };
          for (const listener of job.listeners) listener(job.progress);
        })
        .then((result) => {
          job.result = result;
          finish(job, "done");
        })
        .catch((error) => {
          job.error = toFailure(job.controller.signal.aborted ? new ChitrasaarError("CANCELLED", "The job was cancelled.") : error);
          finish(job, job.controller.signal.aborted ? "cancelled" : "failed");
        })
        .finally(() => {
          running -= 1;
          startNext();
        });
    }
  };

  const get = (id) => {
    const job = jobs.get(id);
    if (!job) throw new ChitrasaarError("NOT_FOUND", `No job "${id}". Jobs are forgotten when the server restarts.`);
    return job;
  };

  return {
    get,
    add(kind, source, work) {
      const job = {
        id: `${kind}-${randomBytes(4).toString("hex")}`,
        kind,
        source,
        state: "queued",
        progress: { stage: "queued", percent: 0 },
        controller: new AbortController(),
        listeners: new Set(),
        work,
      };
      job.settled = new Promise((resolve) => {
        job.settle = resolve;
      });
      jobs.set(job.id, job);
      for (const [id, old] of jobs) {
        if (jobs.size <= KEPT) break;
        if (old.finished) jobs.delete(id);
      }
      queue.push(job);
      startNext();
      return job;
    },
    /** Waits until the job ends, the time is up or `signal` aborts. */
    async wait(job, milliseconds, { signal, onProgress } = {}) {
      if (job.finished || milliseconds <= 0 || signal?.aborted) return;
      if (onProgress) job.listeners.add(onProgress);
      let timer;
      let onAbort;
      await Promise.race([
        job.settled,
        new Promise((resolve) => {
          if (milliseconds !== Infinity) timer = setTimeout(resolve, milliseconds);
          onAbort = resolve;
          signal?.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      job.listeners.delete(onProgress);
    },
    cancel(id) {
      const job = get(id);
      if (job.finished) return job;
      job.controller.abort();
      const waiting = queue.indexOf(job);
      if (waiting >= 0) {
        queue.splice(waiting, 1);
        job.error = toFailure(new ChitrasaarError("CANCELLED", "The job was cancelled."));
        finish(job, "cancelled");
      }
      return job;
    },
    cancelAll() {
      for (const job of jobs.values()) if (!job.finished) this.cancel(job.id);
    },
    list: () => [...jobs.values()],
  };
}

export function snapshot(job) {
  return {
    job_id: job.id,
    kind: job.kind,
    state: job.state,
    source: job.source,
    progress: job.progress,
    ...(job.result ? { result: job.result } : {}),
    ...(job.error ? { error: job.error } : {}),
  };
}
