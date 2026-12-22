import type { Context } from "hono";

/**
 * Run work that must not hold up the response, such as transcription and
 * ticket delivery. A host that freezes an instance once it has responded
 * (Azure Functions, Workers) passes an execution context, and its entry keeps
 * the invocation alive until the work settles. A long-running Node process
 * passes none and simply keeps going. `task` must handle its own errors.
 */
export function runInBackground(c: Context, task: Promise<unknown>): void {
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    // No execution context (Hono throws on access): the process outlives the
    // response, so the already-running task needs nothing more.
  }
}

/** The tasks that end only once the response has been read. */
const bodies = new WeakSet<Promise<unknown>>();

/**
 * A response whose body is still being made as it is sent (it reads the store,
 * or runs a tool). A host that frees the request's resources once it has the
 * Response (the Worker closes its database connection: runtime/workers.ts) is
 * told, through waitUntil, to wait for the body's end too.
 */
export function untilBodyEnds(c: Context, res: Response): Response {
  if (!res.body) return res;
  let executionCtx: Context["executionCtx"];
  try {
    executionCtx = c.executionCtx;
  } catch {
    return res;
  }
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const sent = res.body.pipeTo(writable).catch(() => undefined);
  bodies.add(sent);
  executionCtx.waitUntil(sent);
  return new Response(readable, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** Waits for a request's background work before its response goes out, for a
 *  host that may freeze after it (Azure). Not for the body: it ends only once
 *  it is read, which waits for the response. */
export async function settleBeforeResponding(tasks: readonly Promise<unknown>[]): Promise<void> {
  await Promise.allSettled(tasks.filter((task) => !bodies.has(task)));
}
