import type { Region } from "@tellfix/shared";

import { CROP_LIMITS, type CropLimits, cropRegionSync } from "./crop-core.ts";
import type { CropWorkerRequest, CropWorkerResponse } from "./crop-worker.ts";

export { CROP_LIMITS, type CropLimits } from "./crop-core.ts";

interface WorkerLike {
  postMessage(value: CropWorkerRequest, transferList?: readonly unknown[]): void;
  on(event: "message", listener: (msg: CropWorkerResponse) => void): void;
  on(event: "error", listener: (err: Error) => void): void;
  on(event: "exit", listener: (code: number) => void): void;
  ref(): void;
  unref(): void;
  terminate(): Promise<number>;
}

interface WorkerRuntime {
  Worker: new (url: URL) => WorkerLike;
  workerUrl: URL;
  defaultMaxWorkers: number;
}

interface CropJob {
  id: number;
  image: Uint8Array;
  region: Region;
  viewportWidth: number;
  limits: CropLimits;
  resolve: (result: Uint8Array | null) => void;
  reject: (err: Error) => void;
}

interface WorkerSlot {
  worker: WorkerLike;
  busy: CropJob | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

export interface CropPoolOptions {
  /** Maximum concurrent worker threads. Defaults to `clamp(cpus - 1, 1, 4)`. */
  maxWorkers?: number;
  /** Maximum queued jobs waiting for a free worker. Defaults to 32. */
  maxQueue?: number;
  /** Terminate idle workers after this many milliseconds. Defaults to 30s. */
  idleTimeoutMs?: number;
}

export interface CropPool {
  run(image: Uint8Array, region: Region, viewportWidth: number, limits?: CropLimits): Promise<Uint8Array | null>;
  close(): Promise<void>;
}

const DEFAULT_MAX_QUEUE = 32;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;

function isNodeRuntime(): boolean {
  return (
    typeof process !== "undefined" &&
    typeof process.versions === "object" &&
    typeof process.versions.node === "string" &&
    (typeof navigator === "undefined" || navigator.userAgent !== "Cloudflare-Workers")
  );
}

let runtimePromise: Promise<WorkerRuntime | null> | null = null;

/** Lazily loads `node:worker_threads` and locates the bundled or source worker
 *  entry. Uses indirect module specifiers so Cloudflare Workers / esbuild
 *  bundles never pull in static `node:worker_threads` imports. */
function loadWorkerRuntime(): Promise<WorkerRuntime | null> {
  if (runtimePromise) return runtimePromise;
  if (!isNodeRuntime()) {
    runtimePromise = Promise.resolve(null);
    return runtimePromise;
  }
  runtimePromise = (async () => {
    try {
      const wtSpec = "node:worker_threads";
      const fsSpec = "node:fs";
      const osSpec = "node:os";
      const urlSpec = "node:url";
      const [wt, fs, os, url] = await Promise.all([
        import(/* @vite-ignore */ wtSpec) as Promise<{ Worker: new (url: URL) => WorkerLike }>,
        import(/* @vite-ignore */ fsSpec) as Promise<{ existsSync: (path: string) => boolean }>,
        import(/* @vite-ignore */ osSpec) as Promise<{ availableParallelism?: () => number; cpus?: () => unknown[] }>,
        import(/* @vite-ignore */ urlSpec) as Promise<{ fileURLToPath: (url: URL) => string }>,
      ]);
      const candidates = [new URL("./crop-worker.js", import.meta.url), new URL("./crop-worker.ts", import.meta.url)];
      const workerUrl = candidates.find((candidate) => fs.existsSync(url.fileURLToPath(candidate)));
      if (!workerUrl) return null;
      const cpus = os.availableParallelism?.() ?? os.cpus?.().length ?? 2;
      return {
        Worker: wt.Worker,
        workerUrl,
        defaultMaxWorkers: Math.max(1, Math.min(4, cpus - 1)),
      };
    } catch {
      return null;
    }
  })();
  return runtimePromise;
}

/** Creates a bounded Node worker pool for PNG cropping, falling back to
 *  in-process execution on runtimes without `node:worker_threads` (such as
 *  Cloudflare Workers). */
export function createCropPool(opts: CropPoolOptions = {}): CropPool {
  const maxQueue = opts.maxQueue ?? DEFAULT_MAX_QUEUE;
  const idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const slots = new Set<WorkerSlot>();
  const queue: CropJob[] = [];
  let nextId = 1;
  let runtime: WorkerRuntime | null | undefined;
  let closed = false;

  const ensureOpen = () => {
    if (closed) throw new Error("crop worker pool closed");
  };

  const removeSlot = (slot: WorkerSlot) => {
    if (slot.idleTimer) clearTimeout(slot.idleTimer);
    slot.idleTimer = null;
    slots.delete(slot);
  };

  const scheduleIdle = (slot: WorkerSlot) => {
    slot.worker.unref();
    if (slot.idleTimer) clearTimeout(slot.idleTimer);
    if (idleTimeoutMs <= 0) return;
    slot.idleTimer = setTimeout(() => {
      if (slot.busy) return;
      removeSlot(slot);
      void slot.worker.terminate();
    }, idleTimeoutMs);
    slot.idleTimer.unref?.();
  };

  const dispatch = (slot: WorkerSlot, job: CropJob) => {
    if (slot.idleTimer) {
      clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
    slot.busy = job;
    slot.worker.ref();
    slot.worker.postMessage(
      {
        id: job.id,
        image: job.image,
        region: job.region,
        viewportWidth: job.viewportWidth,
        limits: job.limits,
      },
      [],
    );
  };

  const pump = () => {
    const rt = runtime;
    if (!rt || queue.length === 0) return;
    for (const slot of slots) {
      if (!slot.busy) {
        const job = queue.shift();
        if (job) dispatch(slot, job);
      }
    }
    const maxWorkers = opts.maxWorkers ?? rt.defaultMaxWorkers;
    while (slots.size < maxWorkers) {
      const job = queue.shift();
      if (!job) break;
      const slot = spawnSlot(rt);
      dispatch(slot, job);
    }
  };

  const spawnSlot = (rt: WorkerRuntime): WorkerSlot => {
    const worker = new rt.Worker(rt.workerUrl);
    const slot: WorkerSlot = { worker, busy: null, idleTimer: null };
    slots.add(slot);

    worker.on("message", (msg) => {
      const job = slot.busy;
      slot.busy = null;
      if (job && job.id === msg.id) {
        if (msg.ok) job.resolve(msg.result);
        else job.reject(new Error(msg.error));
      }
      const next = queue.shift();
      if (next) {
        dispatch(slot, next);
      } else {
        scheduleIdle(slot);
      }
    });

    const failSlot = (err: Error) => {
      const job = slot.busy;
      slot.busy = null;
      removeSlot(slot);
      if (job) job.reject(err);
      pump();
    };

    worker.on("error", (err) => failSlot(err));
    worker.on("exit", (code) => {
      if (slot.busy || slots.has(slot)) {
        failSlot(new Error(`crop worker exited unexpectedly with code ${code}`));
      }
    });

    return slot;
  };

  return {
    async run(
      image: Uint8Array,
      region: Region,
      viewportWidth: number,
      limits: CropLimits = CROP_LIMITS,
    ): Promise<Uint8Array | null> {
      ensureOpen();
      if (runtime === undefined) {
        runtime = await loadWorkerRuntime();
        ensureOpen();
      }
      const rt = runtime;
      if (!rt) {
        // Yield a full task. A microtask would run the decoder before the
        // Workers fetch handler has a chance to return its response.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        ensureOpen();
        return cropRegionSync(image, region, viewportWidth, limits);
      }
      const maxWorkers = opts.maxWorkers ?? rt.defaultMaxWorkers;
      const idleSlot = [...slots].find((slot) => !slot.busy);
      if (!idleSlot && slots.size >= maxWorkers && queue.length >= maxQueue) {
        throw new Error("crop worker queue is full");
      }
      return new Promise<Uint8Array | null>((resolve, reject) => {
        const job: CropJob = { id: nextId++, image, region, viewportWidth, limits, resolve, reject };
        if (idleSlot) {
          dispatch(idleSlot, job);
        } else if (slots.size < maxWorkers) {
          const slot = spawnSlot(rt);
          dispatch(slot, job);
        } else {
          queue.push(job);
        }
      });
    },

    async close(): Promise<void> {
      closed = true;
      const pending = queue.splice(0);
      for (const job of pending) job.reject(new Error("crop worker pool closed"));
      const current = [...slots];
      for (const slot of current) {
        const job = slot.busy;
        slot.busy = null;
        removeSlot(slot);
        if (job) job.reject(new Error("crop worker pool closed"));
      }
      await Promise.allSettled(current.map((slot) => slot.worker.terminate()));
    },
  };
}

const defaultPool = createCropPool();

/** Crop the highlighted region out of a screenshot into its own PNG. The region is
 *  in CSS pixels, scaled by the shot's width over the viewport width.
 *  Best-effort: returns null for a degenerate/out-of-bounds region, and throws on
 *  a malformed PNG or one too large to crop within `limits`, for the caller to
 *  log and store the report without the crop. Offloads PNG decoding and encoding
 *  to a bounded Node worker pool on Node.js runtimes, and falls back to in-process
 *  execution on Cloudflare Workers. */
export async function cropRegion(
  image: Uint8Array,
  region: Region,
  viewportWidth: number,
  limits: CropLimits = CROP_LIMITS,
): Promise<Uint8Array | null> {
  return defaultPool.run(image, region, viewportWidth, limits);
}
