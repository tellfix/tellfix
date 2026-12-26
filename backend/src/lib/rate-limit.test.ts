import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkRateLimit,
  claimRateLimitBatch,
  clientIp,
  createRateLimit,
  ipNetwork,
  memoryHitCounter,
  type HitCounter,
  type ProxyTrust,
} from "./rate-limit.ts";

const at = (ms: number) => new Date(Date.UTC(2026, 11, 15) + ms);
const rule = { max: 2, windowMs: 60_000 };

function reqContext(
  headers: Record<string, string>,
  options: { remoteAddress?: string; proxyTrust?: ProxyTrust } = {},
) {
  const lowered = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    req: { header: (name: string) => lowered[name.toLowerCase()] },
    ...(options.remoteAddress !== undefined && {
      env: { incoming: { socket: { remoteAddress: options.remoteAddress } } },
    }),
    ...(options.proxyTrust !== undefined && {
      get: () => ({ options: { proxyTrust: options.proxyTrust as ProxyTrust } }),
    }),
  };
}

describe("ipNetwork", () => {
  it("keeps an IPv4 address and counts an IPv6 one by its /64", () => {
    expect(ipNetwork("203.0.113.9")).toBe("203.0.113.9");
    expect(ipNetwork("unknown")).toBe("unknown");
    const network = "2001:db8:1:2::/64";
    expect(ipNetwork("2001:db8:1:2::1")).toBe(network);
    expect(ipNetwork("2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd")).toBe(network);
    expect(ipNetwork("2001:db8:1:3::1")).not.toBe(network);
    expect(ipNetwork("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipNetwork("fe80::1%en0")).toBe("fe80:0:0:0::/64");
    expect(ipNetwork("::1")).toBe("0:0:0:0::/64");
    expect(ipNetwork("64:ff9b:1:2:3:4:192.0.2.1")).toBe("64:ff9b:1:2::/64");
  });
});

describe("createRateLimit", () => {
  it("allows up to max hits per window and resets after windowMs", () => {
    const limit = createRateLimit(2, 60_000);
    expect(limit.limited("1.1.1.1", 0)).toBe(false);
    expect(limit.limited("1.1.1.1", 1_000)).toBe(false);
    expect(limit.limited("1.1.1.1", 2_000)).toBe(true);
    expect(limit.limited("1.1.1.1", 60_000)).toBe(true);
    expect(limit.limited("1.1.1.1", 60_001)).toBe(false);
  });

  it("caps active entries and evicts the oldest entry in O(1)", () => {
    const limit = createRateLimit(1, 60_000, 3);
    expect(limit.limited("ip-1", 0)).toBe(false);
    expect(limit.limited("ip-2", 1)).toBe(false);
    expect(limit.limited("ip-3", 2)).toBe(false);
    // All three are currently tracked and limited on a second hit.
    expect(limit.limited("ip-2", 3)).toBe(true);
    // Inserting ip-4 evicts the oldest entry (ip-1), keeping ip-2 and ip-3.
    expect(limit.limited("ip-4", 4)).toBe(false);
    expect(limit.limited("ip-2", 5)).toBe(true);
    expect(limit.limited("ip-3", 6)).toBe(true);
    expect(limit.limited("ip-4", 7)).toBe(true);
    // ip-1 was evicted, so it starts a fresh window (and evicts ip-2).
    expect(limit.limited("ip-1", 8)).toBe(false);
    expect(limit.limited("ip-2", 9)).toBe(false);
  });

  it("moves refreshed expired entries to the newest position", () => {
    const limit = createRateLimit(1, 100, 2);
    expect(limit.limited("ip-1", 0)).toBe(false);
    expect(limit.limited("ip-2", 50)).toBe(false);
    // ip-1 expires at 101 and is refreshed, becoming newer than ip-2.
    expect(limit.limited("ip-1", 101)).toBe(false);
    // Inserting ip-3 should evict ip-2 (oldest), keeping ip-1.
    expect(limit.limited("ip-3", 102)).toBe(false);
    expect(limit.limited("ip-1", 103)).toBe(true);
    expect(limit.limited("ip-3", 104)).toBe(true);
  });

  it("handles large floods of unexpired keys without scanning", () => {
    const limit = createRateLimit(5, 60_000, 100);
    for (let i = 0; i < 20_000; i++) {
      expect(limit.limited(`spoof-${i}`, 1_000)).toBe(false);
    }
    // The most recent 100 keys are still tracked.
    for (let i = 0; i < 4; i++) expect(limit.limited("spoof-19999", 1_000)).toBe(false);
    expect(limit.limited("spoof-19999", 1_000)).toBe(true);
  });
});

describe("memoryHitCounter", () => {
  it("counts hits per key within a window, and starts over when it ends", async () => {
    const counter = memoryHitCounter();
    expect(await counter.hit("a", 60_000, at(0))).toEqual({ count: 1, resetAt: at(60_000) });
    expect(await counter.hit("a", 60_000, at(10_000))).toEqual({ count: 2, resetAt: at(60_000) });
    expect(await counter.hit("b", 60_000, at(10_000))).toEqual({ count: 1, resetAt: at(70_000) });
    // The window ends at resetAt exactly.
    expect(await counter.hit("a", 60_000, at(60_000))).toEqual({ count: 1, resetAt: at(120_000) });
  });

  it("evicts the oldest key once maxEntries is reached", async () => {
    const counter = memoryHitCounter(2);
    expect(await counter.hit("a", 60_000, at(0))).toEqual({ count: 1, resetAt: at(60_000) });
    expect(await counter.hit("b", 60_000, at(1_000))).toEqual({ count: 1, resetAt: at(61_000) });
    expect(await counter.hit("c", 60_000, at(2_000))).toEqual({ count: 1, resetAt: at(62_000) });
    // "b" and "c" remain; "a" was evicted.
    expect(await counter.hit("b", 60_000, at(3_000))).toEqual({ count: 2, resetAt: at(61_000) });
    expect(await counter.hit("a", 60_000, at(4_000))).toEqual({ count: 1, resetAt: at(64_000) });
  });

  it("increments by a batched amount within a window and resets when it ends", async () => {
    const counter = memoryHitCounter();
    expect(await counter.hit("a", 60_000, at(0), 3)).toEqual({ count: 3, resetAt: at(60_000) });
    expect(await counter.hit("a", 60_000, at(10_000), 4)).toEqual({ count: 7, resetAt: at(60_000) });
    expect(await counter.hit("a", 60_000, at(60_000), 2)).toEqual({ count: 2, resetAt: at(120_000) });
  });
});

describe("clientIp", () => {
  it("ignores CF-Connecting-IP and X-Forwarded-For by default (mode: none) and uses socket peer", () => {
    const c = reqContext(
      { "cf-connecting-ip": "198.51.100.1", "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
      { remoteAddress: "::ffff:127.0.0.1" },
    );
    expect(clientIp(c)).toBe("127.0.0.1");
    expect(clientIp(reqContext({ "cf-connecting-ip": "198.51.100.1" }))).toBe("unknown");
  });

  it("reads CF-Connecting-IP only in cloudflare mode and falls back to socket peer", () => {
    const c = reqContext(
      { "cf-connecting-ip": "198.51.100.42", "x-forwarded-for": "203.0.113.1" },
      { remoteAddress: "127.0.0.1", proxyTrust: { mode: "cloudflare" } },
    );
    expect(clientIp(c)).toBe("198.51.100.42");

    // Without CF-Connecting-IP, never falls back to untrusted X-Forwarded-For.
    const noCf = reqContext(
      { "x-forwarded-for": "203.0.113.1" },
      { remoteAddress: "127.0.0.1", proxyTrust: { mode: "cloudflare" } },
    );
    expect(clientIp(noCf)).toBe("127.0.0.1");
  });

  it("extracts the rightmost untrusted hop from X-Forwarded-For in forwarded mode", () => {
    const oneHop: ProxyTrust = { mode: "forwarded", hops: 1 };
    const twoHops: ProxyTrust = { mode: "forwarded", hops: 2 };

    // Ignores CF-Connecting-IP and leftmost spoofed XFF entry.
    const spoofed = reqContext(
      { "cf-connecting-ip": "198.51.100.99", "x-forwarded-for": "203.0.113.5, 127.0.0.1" },
      { remoteAddress: "10.0.0.2", proxyTrust: oneHop },
    );
    expect(clientIp(spoofed)).toBe("127.0.0.1");

    // Two trusted proxies: [spoofed, real-client, edge-proxy] -> real-client.
    const multi = reqContext(
      { "x-forwarded-for": "1.2.3.4, 198.51.100.7, 10.0.0.5" },
      { remoteAddress: "10.0.0.6", proxyTrust: twoHops },
    );
    expect(clientIp(multi)).toBe("198.51.100.7");

    // Fewer hops than configured falls back to socket remote address.
    const shortChain = reqContext(
      { "x-forwarded-for": "203.0.113.5" },
      { remoteAddress: "10.0.0.6", proxyTrust: twoHops },
    );
    expect(clientIp(shortChain)).toBe("10.0.0.6");
  });

  it("drops the port some proxies add, so one client keeps one key", () => {
    const oneHop: ProxyTrust = { mode: "forwarded", hops: 1 };
    const ip = (xff: string) => clientIp(reqContext({ "x-forwarded-for": xff }, { proxyTrust: oneHop }));
    expect(ip("198.51.100.7:51234")).toBe("198.51.100.7");
    expect(ip("spoofed, 198.51.100.7:40000")).toBe("198.51.100.7");
    expect(ip("[2001:db8::1]:51234")).toBe("2001:db8::1");
    // A bare IPv6 address is not mistaken for one with a port.
    expect(ip("2001:db8::1")).toBe("2001:db8::1");
    expect(ip("::ffff:198.51.100.7")).toBe("198.51.100.7");
  });

  it("warns once when proxy headers arrive in none mode", async () => {
    vi.resetModules();
    const fresh = await import("./rate-limit.ts");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const none: ProxyTrust = { mode: "none" };
    fresh.clientIp(reqContext({}, { proxyTrust: none }));
    expect(warn).not.toHaveBeenCalled();
    fresh.clientIp(reqContext({ "x-forwarded-for": "203.0.113.9" }, { proxyTrust: none }));
    fresh.clientIp(reqContext({ "cf-connecting-ip": "203.0.113.9" }, { proxyTrust: none }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("TRUSTED_PROXY");
    warn.mockRestore();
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

describe("claimRateLimitBatch", () => {
  afterEach(() => vi.restoreAllMocks());

  it("allows a full batch when within max and splits partial quota when crossing max", async () => {
    const counter = memoryHitCounter();
    const batchRule = { max: 5, windowMs: 60_000 };

    expect(await claimRateLimitBatch(counter, "k", batchRule, at(0), 3)).toEqual({ allowed: 3, limited: false });
    expect(await claimRateLimitBatch(counter, "k", batchRule, at(1_500), 4)).toEqual({
      allowed: 2,
      limited: true,
      retryAfterSeconds: 59,
    });
    expect(await claimRateLimitBatch(counter, "k", batchRule, at(2_000), 3)).toEqual({
      allowed: 0,
      limited: true,
      retryAfterSeconds: 58,
    });
    // Window reset starts fresh.
    expect(await claimRateLimitBatch(counter, "k", batchRule, at(60_000), 5)).toEqual({ allowed: 5, limited: false });
  });

  it("does not hit the counter when amount is zero or negative", async () => {
    const hit = vi.fn();
    const counter: HitCounter = { hit };
    expect(await claimRateLimitBatch(counter, "k", rule, at(0), 0)).toEqual({ allowed: 0, limited: false });
    expect(await claimRateLimitBatch(counter, "k", rule, at(0), -2)).toEqual({ allowed: 0, limited: false });
    expect(hit).not.toHaveBeenCalled();
  });

  it("fails open and allows the full batch when the counter fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const counter: HitCounter = { hit: () => Promise.reject(new Error("db down")) };
    expect(await claimRateLimitBatch(counter, "k", rule, at(0), 5)).toEqual({ allowed: 5, limited: false });
    expect(error).toHaveBeenCalledOnce();
  });
});
