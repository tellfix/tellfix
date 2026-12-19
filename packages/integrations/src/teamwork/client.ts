import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";

// Teamwork.com's Projects API (https://apidocs.teamwork.com). Tellfix signs
// in with Teamwork's App Login Flow (oauth.ts); the token response names the
// installation (the customer's site) and its `apiEndPoint`, such as
// https://acme.teamwork.com/, https://acme.eu.teamwork.com/ or a custom
// domain. Every call goes there, so the API base is kept with each
// connection's token, and checked before any token is sent to it. The token
// goes as `Authorization: Bearer <token>`. Bodies are JSON; v3 errors are
// `{ errors: [{ title, detail }] }`, v1's `{ MESSAGE }` or `{ message }`.
// Teamwork allows 150 (or, on Scale, 300) requests a minute for a whole site
// and answers 429 past that, for up to a minute; a short wait is taken
// (Retry-After, else X-Rate-Limit-Reset when it is near, else 2 seconds)
// and the request sent again, twice at most.

const TIMEOUT_MS = 15_000;
/** A screenshot on a slow link. */
export const UPLOAD_TIMEOUT_MS = 120_000;
/** A 429 asking for a wait up to this long is waited out; longer is a failure. */
const RETRY_MAX_S = 10;
/** The wait after a 429 that names none. */
const RETRY_DEFAULT_S = 2;
/** How many times one request waits out a 429. */
const RETRIES = 2;

/**
 * The origin of an installation's `apiEndPoint`, which every API path is
 * put after: HTTPS, a host name (not an address, not localhost), no
 * credentials, nothing after the `/`. With `baseUrl` (a local fake), only
 * that server's own origin is taken. Throws for anything else, so a token is
 * never sent where Teamwork's sign-in didn't say.
 */
export function teamworkApiBase(apiEndPoint: string, baseUrl?: string): string {
  let url: URL;
  try {
    url = new URL(apiEndPoint.trim());
  } catch {
    throw new Error("Refusing a Teamwork site that isn't a URL");
  }
  if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    throw new Error("Refusing a Teamwork site with more than an origin");
  }
  if (baseUrl) {
    const own = new URL(baseUrl);
    if (url.origin !== own.origin) throw new Error(`Refusing a Teamwork site that isn't ${own.origin}`);
    return own.origin;
  }
  if (url.protocol !== "https:") throw new Error("Refusing a Teamwork site that isn't HTTPS");
  if (!isPublicHostName(url.hostname)) throw new Error("Refusing a Teamwork site that isn't a public host name");
  return url.origin;
}

/** A name in DNS with a dot in it, not an IP address and not a local name. */
function isPublicHostName(host: string): boolean {
  const h = host.toLowerCase();
  if (h.startsWith("[") || /^[0-9.]+$/.test(h) || !h.includes(".")) return false;
  if (!/^[a-z0-9.-]+$/.test(h)) return false;
  return !/(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/.test(h);
}

export interface TeamworkRequest {
  method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  /** From the site's origin on (`/projects/api/v3/projects.json`), with its query. */
  path: string;
  token: string;
  /** The installation's origin: `teamworkApiBase`. */
  apiBase: string;
  /** Sent as JSON. */
  json?: unknown;
  timeoutMs?: number;
  fetch?: FetchLike;
  /** Waits for a 429; real time unless set (tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Now, in epoch ms, for reading X-Rate-Limit-Reset (tests). */
  now?: () => number;
}

export interface TeamworkResponse {
  status: number;
  body: unknown;
}

export class TeamworkApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    super(teamworkErrorMessage(status, body));
    this.name = "TeamworkApiError";
    this.status = status;
    this.body = body;
  }
}

/** Resolves on any status; throws only when fetch itself fails. A 429 is
 *  waited out and sent again, twice at most, when the wait is short. */
export async function teamworkRequest(req: TeamworkRequest): Promise<TeamworkResponse> {
  if (!req.path.startsWith("/")) throw new Error("A Teamwork path starts with /");
  const doFetch = req.fetch ?? fetch;
  const sleep = req.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const url = `${req.apiBase}${req.path}`;
  const headers: Record<string, string> = { accept: "application/json", authorization: `Bearer ${req.token}` };
  let body: string | undefined;
  if (req.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(req.json);
  }
  for (let attempt = 0; ; attempt++) {
    const res = await doFetch(url, { method: req.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(req.timeoutMs ?? TIMEOUT_MS) });
    const parsed = parse(await res.text());
    const wait = res.status === 429 ? retryWait(res.headers, (req.now ?? Date.now)()) : null;
    if (wait === null || attempt >= RETRIES) return { status: res.status, body: parsed };
    await sleep(wait * 1000);
  }
}

function parse(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Seconds to wait after a 429, when short enough to wait; null when not. */
export function retryWait(headers: Headers, now: number): number | null {
  const after = headers.get("retry-after")?.trim();
  if (after !== undefined) {
    if (!/^\d+$/.test(after)) return null;
    const s = Number(after);
    return s <= RETRY_MAX_S ? s : null;
  }
  // Teamwork documents X-Rate-Limit-Reset (and X-RateLimit-Reset on another
  // page) as epoch seconds, while calling it the window left: either reading
  // is taken, and a wait longer than a few seconds is a failure.
  const reset = (headers.get("x-rate-limit-reset") ?? headers.get("x-ratelimit-reset"))?.trim();
  if (reset && /^\d+$/.test(reset)) {
    const n = Number(reset);
    const s = n > 1_000_000_000 ? Math.max(0, Math.ceil(n - now / 1000)) : n;
    return s <= RETRY_MAX_S ? s : null;
  }
  return RETRY_DEFAULT_S;
}

/** The body of a 2xx answer; throws `TeamworkApiError` on anything else. */
export async function teamworkJson(req: TeamworkRequest): Promise<Record<string, unknown>> {
  const res = await teamworkRequest(req);
  if (res.status < 200 || res.status >= 300) throw new TeamworkApiError(res.status, res.body);
  return isRecord(res.body) ? res.body : {};
}

/** Teamwork's own message when it gives one. */
export function teamworkErrorMessage(status: number, body: unknown): string {
  const own = ownMessage(body);
  if (status === 401) return own && own.length <= 300 ? `Teamwork rejected the token (${own})` : "Teamwork rejected the token";
  if (status === 429) return "Teamwork is rate limiting requests; try again in a minute";
  if (own && own.length <= 300) return own;
  if (status === 403) return "The connected Teamwork user can't do this";
  if (status === 404) return "Not found in Teamwork";
  return `Teamwork answered HTTP ${status}`;
}

function ownMessage(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  if (Array.isArray(body.errors)) {
    const first: unknown = body.errors[0];
    if (isRecord(first)) return str(first.detail) || str(first.title);
    if (typeof first === "string") return first;
  }
  return str(body.MESSAGE) || str(body.message) || str(body.error);
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** A Teamwork id: a positive whole number, as JSON gives it (a number, or
 *  a string in v1), kept as a string. */
export function idOf(v: unknown): string | undefined {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v === "string" && /^[1-9][0-9]{0,15}$/.test(v)) return v;
  return undefined;
}

/** A path segment from an id someone else supplied. */
export function seg(id: string): string {
  return encodeURIComponent(id);
}

/** Whether a v3 list answer says there are more pages. */
export function hasMore(body: Record<string, unknown>): boolean {
  const meta = body.meta;
  const page = isRecord(meta) ? meta.page : undefined;
  return isRecord(page) && page.hasMore === true;
}

export function via(ref: { token: string; apiBase: string; fetch?: FetchLike; sleep?: (ms: number) => Promise<void> }) {
  return {
    token: ref.token,
    apiBase: ref.apiBase,
    ...(ref.fetch && { fetch: ref.fetch }),
    ...(ref.sleep && { sleep: ref.sleep }),
  };
}
