import { describe, expect, it, vi } from "vitest";

import { ApiError, createApi } from "./api.ts";

const answering = (answer: () => Promise<Response>) =>
  vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => answer());
const apiWith = (fetcher: ReturnType<typeof answering>) =>
  createApi("https://api.tellfix.test", fetcher as unknown as typeof fetch);

describe("the reads the popup waits on", () => {
  it("give up in time, and say what to do about it", async () => {
    const fetcher = answering(() => Promise.reject(new DOMException("signal timed out", "TimeoutError")));
    const api = apiWith(fetcher);
    await expect(api.account("tfx_1")).rejects.toThrow("Couldn't reach Tellfix. Check your connection and try again.");
    await expect(api.projects("tfx_1")).rejects.toThrow("Couldn't reach Tellfix.");
    for (const [, init] of fetcher.mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("keep what Tellfix itself answered", async () => {
    const api = apiWith(
      answering(async () => new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 })),
    );
    const err = await api.projects("tfx_1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401, message: "Unauthorized" });
  });

  it("don't put a time limit on sending a report", async () => {
    const fetcher = answering(async () => Response.json({ id: "issue-1" }));
    await apiWith(fetcher).sendReport("tfx_1", new FormData());
    expect(fetcher.mock.calls[0]![1]?.signal).toBeUndefined();
  });
});
