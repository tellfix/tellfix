import { afterEach, describe, expect, it, vi } from "vitest";

import { checkRateLimit, memoryHitCounter, type HitCounter } from "./rate-limit.ts";

const at = (ms: number) => new Date(Date.UTC(2026, 11, 15) + ms);
const rule = { max: 2, windowMs: 60_000 };

describe("memoryHitCounter", () => {
  it("counts hits per key within a window, and starts over when it ends", async () => {
    const counter = memoryHitCounter();
    expect(await counter.hit("a", 60_000, at(0))).toEqual({ count: 1, resetAt: at(60_000) });
    expect(await counter.hit("a", 60_000, at(10_000))).toEqual({ count: 2, resetAt: at(60_000) });
    expect(await counter.hit("b", 60_000, at(10_000))).toEqual({ count: 1, resetAt: at(70_000) });
    // The window ends at resetAt exactly.
    expect(await counter.hit("a", 60_000, at(60_000))).toEqual({ count: 1, resetAt: at(120_000) });
  });
});

describe("checkRateLimit", () => {
  afterEach(() => vi.restoreAllMocks());

  it("lets `max` hits through, then limits until the window ends", async () => {
    const counter = memoryHitCounter();
    expect(await checkRateLimit(counter, "k", rule, at(0))).toEqual({ limited: false });
    expect(await checkRateLimit(counter, "k", rule, at(1_000))).toEqual({ limited: false });
    expect(await checkRateLimit(counter, "k", rule, at(1_500))).toEqual({ limited: true, retryAfterSeconds: 59 });
    expect(await checkRateLimit(counter, "k", rule, at(59_999))).toEqual({ limited: true, retryAfterSeconds: 1 });
    expect(await checkRateLimit(counter, "k", rule, at(60_000))).toEqual({ limited: false });
  });

  it("keeps keys apart", async () => {
    const counter = memoryHitCounter();
    for (let i = 0; i < 3; i++) await checkRateLimit(counter, "one", rule, at(0));
    expect(await checkRateLimit(counter, "one", rule, at(0))).toMatchObject({ limited: true });
    expect(await checkRateLimit(counter, "two", rule, at(0))).toEqual({ limited: false });
  });

  it("never says less than a second", async () => {
    const counter: HitCounter = { hit: () => Promise.resolve({ count: 9, resetAt: at(0) }) };
    expect(await checkRateLimit(counter, "k", rule, at(0))).toEqual({ limited: true, retryAfterSeconds: 1 });
  });

  it("lets the hit through when the counter fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const counter: HitCounter = { hit: () => Promise.reject(new Error("db down")) };
    expect(await checkRateLimit(counter, "k", rule, at(0))).toEqual({ limited: false });
    expect(error).toHaveBeenCalledOnce();
  });
});
