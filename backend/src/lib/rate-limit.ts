import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

import type { RateLimitStore } from "../store/types.ts";

// Rate limits for public endpoints. Two kinds:
//
// - `createRateLimit`: in memory, per app instance. A speed bump, not a
//   defence: several replicas, or Workers isolates, each get their own budget.
// - `HitCounter` + `checkRateLimit`: counts kept wherever the counter keeps
//   them. The store's `rateLimits` module keeps them in the database, so every
//   instance shares one count and the limit holds however many there are.

export interface RateLimit {
  /** Counts a request from `ip` at `now`; true when it is one too many. */
  limited(ip: string, now: number): boolean;
}

export function createRateLimit(max: number, windowMs: number): RateLimit {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return {
    limited(ip, now) {
      // Opportunistic prune so the map can't grow without bound.
      if (hits.size > 10_000) {
        for (const [key, entry] of hits) if (now > entry.resetAt) hits.delete(key);
      }
      const entry = hits.get(ip);
      if (!entry || now > entry.resetAt) {
        hits.set(ip, { count: 1, resetAt: now + windowMs });
        return false;
      }
      entry.count += 1;
      return entry.count > max;
    },
  };
}

/** At most `max` hits per `windowMs`. */
export interface RateRule {
  max: number;
  windowMs: number;
}

/** Where hits are counted: the store's `rateLimits`, or memory. */
export type HitCounter = RateLimitStore;

/** Counts in this process only: for a store without a `rateLimits` module
 *  (one instance, or a limit per instance). */
export function memoryHitCounter(): HitCounter {
  const windows = new Map<string, { count: number; resetAt: number }>();
  return {
    hit(key, windowMs, now) {
      const t = now.getTime();
      // Opportunistic prune so the map can't grow without bound.
      if (windows.size > 10_000) {
        for (const [k, entry] of windows) if (t >= entry.resetAt) windows.delete(k);
      }
      let entry = windows.get(key);
      if (!entry || t >= entry.resetAt) {
        entry = { count: 0, resetAt: t + windowMs };
        windows.set(key, entry);
      }
      entry.count += 1;
      return Promise.resolve({ count: entry.count, resetAt: new Date(entry.resetAt) });
    },
  };
}

export type RateCheck = { limited: false } | { limited: true; retryAfterSeconds: number };

/** Counts a hit on `key` against `rule`. Limited once the window has seen
 *  more than `rule.max`; `retryAfterSeconds` is when it ends, for a
 *  `Retry-After` header. A counter that fails lets the hit through (and logs
 *  it): a broken counter must not turn every report away. */
export async function checkRateLimit(
  counter: HitCounter,
  key: string,
  rule: RateRule,
  now: Date,
): Promise<RateCheck> {
  let window: { count: number; resetAt: Date };
  try {
    window = await counter.hit(key, rule.windowMs, now);
  } catch (err) {
    console.error(`[rate-limit] counting ${key} failed, letting it through:`, err);
    return { limited: false };
  }
  if (window.count <= rule.max) return { limited: false };
  return {
    limited: true,
    retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt.getTime() - now.getTime()) / 1000)),
  };
}

/** How `clientIp` extracts the caller's address:
 *  - `"none"` (default): ignore proxy headers; use the direct socket peer IP.
 *  - `"cloudflare"`: trust `CF-Connecting-IP` (Cloudflare edge / Workers).
 *  - positive integer `N`: trust `N` reverse proxies in front and pick the
 *    `N`-th entry from the right of `X-Forwarded-For` (the address added by
 *    the outermost trusted proxy), ignoring client-prepended leftmost entries
 *    and `CF-Connecting-IP`. */
export type TrustedProxy = "none" | "cloudflare" | number;

/** Minimal Hono-compatible context `clientIp` reads headers, proxy config, and
 *  (on Node) socket peer info from. */
export interface ClientIpContext {
  req: { header: (name: string) => string | undefined };
  get?: (key: "deps") => { options: { trustedProxy: TrustedProxy } } | undefined;
  env?: unknown;
}

const IPV4_MAPPED_IPV6 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

function normalizeIp(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const mapped = IPV4_MAPPED_IPV6.exec(trimmed);
  return mapped ? mapped[1] : trimmed;
}

function peerIp(c: ClientIpContext): string | undefined {
  try {
    return normalizeIp(getConnInfo(c as Context).remote.address);
  } catch {
    return undefined;
  }
}

/** Who is asking, according to `options.trustedProxy` (default `"none"`). */
export function clientIp(c: ClientIpContext, trustedProxy?: TrustedProxy): string {
  const mode = trustedProxy ?? c.get?.("deps")?.options.trustedProxy ?? "none";

  if (mode === "cloudflare") {
    return normalizeIp(c.req.header("cf-connecting-ip")) ?? peerIp(c) ?? "unknown";
  }

  if (typeof mode === "number" && Number.isInteger(mode) && mode >= 1) {
    const fwd = c.req.header("x-forwarded-for");
    if (fwd) {
      const entries = fwd
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      if (entries.length >= mode) {
        const ip = normalizeIp(entries[entries.length - mode]);
        if (ip) return ip;
      }
    }
    return peerIp(c) ?? "unknown";
  }

  return peerIp(c) ?? "unknown";
}
