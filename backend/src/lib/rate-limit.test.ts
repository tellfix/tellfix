import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkRateLimit,
  clientIp,
  memoryHitCounter,
  type ClientIpContext,
  type HitCounter,
  type TrustedProxy,
} from "./rate-limit.ts";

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

function ctx(
  headers: Record<string, string> = {},
  opts: { trustedProxy?: TrustedProxy; remoteAddress?: string } = {},
): ClientIpContext {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    req: { header: (name) => lower[name.toLowerCase()] },
    ...(opts.trustedProxy !== undefined && {
      get: () => ({ options: { trustedProxy: opts.trustedProxy! } }),
    }),
    ...(opts.remoteAddress !== undefined && {
      env: { incoming: { socket: { remoteAddress: opts.remoteAddress } } },
    }),
  };
}

describe("clientIp", () => {
  it("defaults to none: ignores proxy headers and reads the socket peer address", () => {
    const spoofed = { "cf-connecting-ip": "198.51.100.1", "x-forwarded-for": "203.0.113.1, 198.51.100.50" };
    expect(clientIp(ctx(spoofed, { remoteAddress: "127.0.0.1" }))).toBe("127.0.0.1");
    expect(clientIp(ctx(spoofed, { trustedProxy: "none", remoteAddress: "::ffff:127.0.0.1" }))).toBe("127.0.0.1");
    expect(clientIp(ctx(spoofed, { remoteAddress: "::1" }))).toBe("::1");
    expect(clientIp(ctx(spoofed))).toBe("unknown");
  });

  it("in cloudflare mode, trusts CF-Connecting-IP only and ignores X-Forwarded-For", () => {
    expect(
      clientIp(
        ctx(
          { "cf-connecting-ip": " 198.51.100.9 ", "x-forwarded-for": "203.0.113.1" },
          { trustedProxy: "cloudflare", remoteAddress: "127.0.0.1" },
        ),
      ),
    ).toBe("198.51.100.9");
    expect(
      clientIp(ctx({ "x-forwarded-for": "203.0.113.1" }, { trustedProxy: "cloudflare", remoteAddress: "127.0.0.1" })),
    ).toBe("127.0.0.1");
    expect(clientIp(ctx({ "x-forwarded-for": "203.0.113.1" }, { trustedProxy: "cloudflare" }))).toBe("unknown");
  });

  it("with a positive hop count, picks the N-th rightmost X-Forwarded-For entry and ignores CF-Connecting-IP", () => {
    const headers = {
      "cf-connecting-ip": "192.0.2.1",
      "x-forwarded-for": "203.0.113.1, 198.51.100.50, 10.0.0.5",
    };
    expect(clientIp(ctx(headers, { trustedProxy: 1 }))).toBe("10.0.0.5");
    expect(clientIp(ctx(headers, { trustedProxy: 2 }))).toBe("198.51.100.50");
    expect(clientIp(ctx(headers, { trustedProxy: 3 }))).toBe("203.0.113.1");
    // Fewer entries than trusted hops falls back to socket peer / unknown.
    expect(clientIp(ctx(headers, { trustedProxy: 4, remoteAddress: "::ffff:127.0.0.1" }))).toBe("127.0.0.1");
    expect(clientIp(ctx(headers, { trustedProxy: 4 }))).toBe("unknown");
    // Client-spoofed leftmost entry is ignored when 1 proxy appended the real IP.
    expect(clientIp(ctx({ "x-forwarded-for": "203.0.113.9, 198.51.100.50" }, { trustedProxy: 1 }))).toBe("198.51.100.50");
  });

  it("accepts an explicit trustedProxy override parameter", () => {
    const c = ctx({ "cf-connecting-ip": "198.51.100.2" }, { trustedProxy: "none" });
    expect(clientIp(c)).toBe("unknown");
    expect(clientIp(c, "cloudflare")).toBe("198.51.100.2");
  });
});
