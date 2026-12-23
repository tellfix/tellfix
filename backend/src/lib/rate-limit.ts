import type { RateLimitStore } from "../store/types.ts";

// Rate limits for public endpoints. Two kinds:
//
// - `createRateLimit`: in memory, per app instance. A speed bump, not a
//   defence: several replicas, or Workers isolates, each get their own budget.
// - `HitCounter` + `checkRateLimit`: counts kept wherever the counter keeps
//   them. The store's `rateLimits` module keeps them in the database, so every
//   instance shares one count and the limit holds however many there are.

export const DEFAULT_MAX_RATE_LIMIT_ENTRIES = 10_000;

/** How `clientIp()` finds who is asking.
 *  - `none` (default): ignore proxy headers and use the socket peer address.
 *  - `cloudflare`: trust `CF-Connecting-IP` (set by Cloudflare's edge).
 *  - `forwarded`: trust the rightmost `hops` reverse proxies in `X-Forwarded-For`. */
export type ProxyTrust = { mode: "none" } | { mode: "cloudflare" } | { mode: "forwarded"; hops: number };

export interface RateLimit {
  /** Counts a request from `ip` at `now`; true when it is one too many. */
  limited(ip: string, now: number): boolean;
}

export function createRateLimit(max: number, windowMs: number, maxEntries = DEFAULT_MAX_RATE_LIMIT_ENTRIES): RateLimit {
  const cap = Math.max(1, Math.floor(maxEntries));
  const hits = new Map<string, { count: number; resetAt: number }>();
  return {
    limited(ip, now) {
      const entry = hits.get(ip);
      if (entry && now <= entry.resetAt) {
        entry.count += 1;
        return entry.count > max;
      }
      if (entry) {
        // Delete before re-inserting so the refreshed window moves to the
        // newest end of Map insertion order in O(1).
        hits.delete(ip);
      } else if (hits.size >= cap) {
        // Evict the oldest entry in O(1) using Map insertion order.
        const oldest = hits.keys().next().value;
        if (oldest !== undefined) hits.delete(oldest);
      }
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      return max < 1;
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
export function memoryHitCounter(maxEntries = DEFAULT_MAX_RATE_LIMIT_ENTRIES): HitCounter {
  const cap = Math.max(1, Math.floor(maxEntries));
  const windows = new Map<string, { count: number; resetAt: number }>();
  return {
    hit(key, windowMs, now, amount = 1) {
      const n = Math.max(1, Math.floor(amount));
      const t = now.getTime();
      let entry = windows.get(key);
      if (entry && t < entry.resetAt) {
        entry.count += n;
        return Promise.resolve({ count: entry.count, resetAt: new Date(entry.resetAt) });
      }
      if (entry) {
        windows.delete(key);
      } else if (windows.size >= cap) {
        const oldest = windows.keys().next().value;
        if (oldest !== undefined) windows.delete(oldest);
      }
      entry = { count: n, resetAt: t + windowMs };
      windows.set(key, entry);
      return Promise.resolve({ count: entry.count, resetAt: new Date(entry.resetAt) });
    },
  };
}

export type RateCheck = { limited: false } | { limited: true; retryAfterSeconds: number };

export type BatchRateClaim =
  | { allowed: number; limited: false }
  | { allowed: number; limited: true; retryAfterSeconds: number };

/** Counts a hit on `key` against `rule`. Limited once the window has seen
 *  more than `rule.max`; `retryAfterSeconds` is when it ends, for a
 *  `Retry-After` header. A counter that fails lets the hit through (and logs
 *  it): a broken counter must not turn every report away. */
export async function checkRateLimit(counter: HitCounter, key: string, rule: RateRule, now: Date): Promise<RateCheck> {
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

/** Claims `amount` hits on `key` against `rule` in one counter round-trip and
 *  reports how many fit within `rule.max`. A counter that fails lets the whole
 *  batch through (and logs it). */
export async function claimRateLimitBatch(
  counter: HitCounter,
  key: string,
  rule: RateRule,
  now: Date,
  amount: number,
): Promise<BatchRateClaim> {
  const requested = Math.floor(amount);
  if (requested <= 0) return { allowed: 0, limited: false };
  let window: { count: number; resetAt: Date };
  try {
    window = await counter.hit(key, rule.windowMs, now, requested);
  } catch (err) {
    console.error(`[rate-limit] counting ${key} failed, letting it through:`, err);
    return { allowed: requested, limited: false };
  }
  if (window.count <= rule.max) return { allowed: requested, limited: false };
  const previous = Math.max(0, window.count - requested);
  const allowed = Math.max(0, Math.min(requested, rule.max - previous));
  return {
    allowed,
    limited: true,
    retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt.getTime() - now.getTime()) / 1000)),
  };
}

export interface ClientIpContext {
  req: { header: (name: string) => string | undefined };
  env?: unknown;
  get?: (key: "deps") => { options: { proxyTrust: ProxyTrust } } | undefined;
}

function normalizeIp(ip: string): string {
  let trimmed = ip.trim();
  // Some proxies (Azure's front end among them) send `ip:port`. The port
  // changes with every connection, so keep only the address: `a.b.c.d:port`
  // and `[v6]:port`. A bare IPv6 address keeps its colons.
  const v4Port = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(trimmed);
  if (v4Port?.[1]) return v4Port[1];
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(trimmed);
  if (bracketed?.[1]) trimmed = bracketed[1];
  if (trimmed.startsWith("::ffff:")) {
    const v4 = trimmed.slice(7);
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(v4)) return v4;
  }
  return trimmed;
}

/** What a per-address limit on writes counts by: an IPv4 address as it is, an
 *  IPv6 one by its /64, since one connection is handed at least that many
 *  addresses and could send each request from a new one. */
export function ipNetwork(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail] = (ip.split("%")[0] ?? "").toLowerCase().split("::");
  const groups = (part: string) => (part ? part.split(":") : []);
  const start = groups(head);
  const end = groups(tail ?? "");
  // an IPv4 address written at the end stands for two groups
  const endLength = end.length + (end.at(-1)?.includes(".") ? 1 : 0);
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - start.length - endLength);
  const all = [...start, ...Array.from({ length: zeros }, () => "0"), ...end];
  return `${all
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

/** Socket peer address from `@hono/node-server`'s `c.env`, if present. */
function socketRemoteAddress(env: unknown): string | undefined {
  if (typeof env !== "object" || env === null) return undefined;
  const record = env as Record<string, unknown>;
  const bindings =
    typeof record.server === "object" && record.server !== null ? (record.server as Record<string, unknown>) : record;
  const incoming = bindings.incoming;
  if (typeof incoming !== "object" || incoming === null) return undefined;
  const socket = (incoming as Record<string, unknown>).socket;
  if (typeof socket !== "object" || socket === null) return undefined;
  const address = (socket as Record<string, unknown>).remoteAddress;
  if (typeof address !== "string") return undefined;
  const normalized = normalizeIp(address);
  return normalized || undefined;
}

let warnedUntrustedHeaders = false;

/** Who is asking, honoring only the configured proxy trust boundary and
 *  falling back to the socket peer address when available. */
export function clientIp(c: ClientIpContext, proxyTrust?: ProxyTrust): string {
  const trust = proxyTrust ?? c.get?.("deps")?.options.proxyTrust ?? { mode: "none" };
  if (trust.mode === "none") {
    // Upgrading from a version that read these headers unconditionally: say
    // once that they are ignored, so a deployment behind a proxy (where every
    // client now looks like the proxy) finds TRUSTED_PROXY.
    if (!warnedUntrustedHeaders && (c.req.header("x-forwarded-for") || c.req.header("cf-connecting-ip"))) {
      warnedUntrustedHeaders = true;
      console.warn(
        "[rate-limit] TRUSTED_PROXY is none, so X-Forwarded-For / CF-Connecting-IP are ignored and the socket peer is the client IP; behind a proxy, set TRUSTED_PROXY (docs/self-hosting.md)",
      );
    }
  } else if (trust.mode === "cloudflare") {
    const cf = c.req.header("cf-connecting-ip");
    if (cf) {
      const normalized = normalizeIp(cf);
      if (normalized) return normalized;
    }
  } else if (trust.mode === "forwarded" && trust.hops >= 1) {
    const fwd = c.req.header("x-forwarded-for");
    if (fwd) {
      const parts = fwd
        .split(",")
        .map((part) => normalizeIp(part))
        .filter(Boolean);
      if (parts.length >= trust.hops) {
        const ip = parts[parts.length - trust.hops];
        if (ip) return ip;
      }
    }
  }
  return socketRemoteAddress(c.env) ?? "unknown";
}
