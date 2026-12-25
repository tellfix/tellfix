import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../convex/_generated/api.js";
import { createConvexCaller } from "./convex-caller.ts";

// What a deployment answers when a mutation lost to others and Convex's own
// retries ran out (HTTP 503).
const CONFLICT = JSON.stringify({
  code: "OptimisticConcurrencyControlFailure",
  message: 'Documents read from or written to the "projects" table changed while this mutation was being run',
});
const saved = () => Response.json({ status: "success", value: null, logLines: [] });

function deployment(...answers: Array<() => Response>) {
  vi.useFakeTimers();
  const fetched = vi.fn(async () => (answers.length > 1 ? answers.shift() : answers[0])?.() ?? saved());
  vi.stubGlobal("fetch", fetched);
  const convex = createConvexCaller("https://test.convex.cloud", "secret");
  const send = async () => {
    const sent = convex.mutation(api.projects.remove, { id: "p1" });
    const settled = sent.then(
      () => "saved",
      (error: Error) => error.message,
    );
    await vi.runAllTimersAsync();
    return settled;
  };
  return { fetched, send };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a Convex mutation", () => {
  const conflict = () => new Response(CONFLICT, { status: 503 });

  it("is sent again when it lost to others", async () => {
    const { fetched, send } = deployment(conflict, conflict, saved);
    expect(await send()).toBe("saved");
    expect(fetched).toHaveBeenCalledTimes(3);
  });

  it("gives up after a few conflicts", async () => {
    const { fetched, send } = deployment(conflict);
    expect(await send()).toContain("OptimisticConcurrencyControlFailure");
    expect(fetched).toHaveBeenCalledTimes(9);
  });

  it("is sent once when it fails for another reason, as it may have been saved", async () => {
    const { fetched, send } = deployment(() => new Response("Bad gateway", { status: 502 }));
    expect(await send()).toBe("Bad gateway");
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});
