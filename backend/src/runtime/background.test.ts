import { Hono, type ExecutionContext } from "hono";
import { describe, expect, it } from "vitest";

import { settleBeforeResponding, runInBackground, untilBodyEnds } from "./background.ts";

function streamed(text: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
  return new Response(body, { headers: { "x-kept": "yes" } });
}

describe("untilBodyEnds", () => {
  it("lets a host that settles background work first still answer with a streamed body", async () => {
    let worked = false;
    const app = new Hono().get("/", (c) => {
      const work = new Promise<void>((resolve) => setTimeout(resolve, 10)).then(() => {
        worked = true;
      });
      runInBackground(c, work);
      return untilBodyEnds(c, streamed("hello"));
    });
    const tasks: Promise<unknown>[] = [];
    const ctx = { waitUntil: (task: Promise<unknown>) => void tasks.push(task), passThroughOnException: () => {} };
    const res = await app.request("/", undefined, undefined, ctx as unknown as ExecutionContext);
    expect(tasks).toHaveLength(2);
    // as azure.ts does before it hands the response over
    await settleBeforeResponding(tasks);
    expect(worked).toBe(true);
    expect(await res.text()).toBe("hello");
    expect(res.headers.get("x-kept")).toBe("yes");
    await Promise.all(tasks);
  });

  it("changes nothing on a host with no execution context", async () => {
    const res = await new Hono().get("/", (c) => untilBodyEnds(c, streamed("hello"))).request("/");
    expect(await res.text()).toBe("hello");
  });
});
