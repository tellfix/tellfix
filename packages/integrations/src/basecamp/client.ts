import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";

// Basecamp's API (https://github.com/basecamp/bc3-api), for Basecamp 4
// accounts (Launchpad's product "bc3"). Each account has its own base:
// https://3.basecampapi.com/<account id>, and every path ends in `.json`.
// Tellfix signs in with OAuth 2.0 through 37signals Launchpad (oauth.ts):
// the access token goes as `Authorization: Bearer <token>`, and lasts two
// weeks; the backend refreshes it. Every request must name the app and a way
// to reach its makers in `User-Agent`, or Basecamp answers 400. A busy
// account is answered 429 with `Retry-After` (seconds). Lists come a page at
// a time, the next page's URL in a `Link: <…>; rel="next"` header.

export const BASECAMP_API_URL = "https://3.basecampapi.com";
/** Where people open to-dos: https://3.basecamp.com/<account id>/… */
export const BASECAMP_APP_URL = "https://3.basecamp.com";
/** Who is calling, as Basecamp asks every request to say. */
export const BASECAMP_USER_AGENT = "Tellfix (https://tellfix.app/support)";
const TIMEOUT_MS = 15_000;
/** A screenshot on a slow link. */
export const UPLOAD_TIMEOUT_MS = 120_000;
/** A 429 asking for a wait up to this long is waited out; longer is a failure. */
const RETRY_AFTER_MAX_S = 10;
/** How many times one request waits out a 429. */
const RETRIES = 2;

export interface BasecampRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** From the account's base on (`/projects.json`), or a whole URL on the
   *  same host (a `Link` header's next page). */
  path: string;
  token: string;
  accountId: string;
  /** Sent as JSON, or as it is for bytes (an attachment). */
  body?: unknown;
  /** For bytes: their type. */
  contentType?: string;
  apiUrl?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
  /** Waits for a 429's `Retry-After`; real time unless set (tests). */
  sleep?: (ms: number) => Promise<void>;
}

export interface BasecampResponse {
  status: number;
  body: unknown;
  headers: Headers;
}

export class BasecampApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    super(basecampErrorMessage(status, body));
    this.name = "BasecampApiError";
    this.status = status;
    this.body = body;
  }
}

/** The account's API base: `https://3.basecampapi.com/<account id>`. */
export function accountBase(accountId: string, apiUrl = BASECAMP_API_URL): string {
  return `${apiUrl}/${seg(accountId)}`;
}

/** Resolves on any status; throws only when fetch itself fails. A 429 with
 *  a short `Retry-After` is waited out and sent again, twice at most. */
export async function basecampRequest(req: BasecampRequest): Promise<BasecampResponse> {
  const doFetch = req.fetch ?? fetch;
  const sleep = req.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const base = accountBase(req.accountId, req.apiUrl);
  const url = /^https?:\/\//.test(req.path) ? req.path : `${base}${req.path}`;
  // The token goes only to the account's own API.
  if (!url.startsWith(`${base}/`)) throw new Error(`Refusing to send a Basecamp token to ${new URL(url).origin}`);
  const bytes = req.body instanceof Uint8Array;
  for (let attempt = 0; ; attempt++) {
    const res = await doFetch(url, {
      method: req.method,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${req.token}`,
        "user-agent": BASECAMP_USER_AGENT,
        ...(bytes
          ? { "content-type": req.contentType ?? "application/octet-stream", "content-length": String((req.body as Uint8Array).byteLength) }
          : req.body !== undefined
            ? { "content-type": "application/json; charset=utf-8" }
            : {}),
      },
      body: req.body === undefined ? undefined : bytes ? (req.body as Uint8Array<ArrayBuffer>) : JSON.stringify(req.body),
      signal: AbortSignal.timeout(req.timeoutMs ?? TIMEOUT_MS),
    });
    const text = await res.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    const wait = res.status === 429 ? retryAfter(res.headers.get("retry-after")) : null;
    if (wait === null || attempt >= RETRIES) return { status: res.status, body, headers: res.headers };
    await sleep(wait * 1000);
  }
}

/** Seconds to wait from a `Retry-After`, when it is short enough to wait. */
function retryAfter(header: string | null): number | null {
  if (header === null || !/^\d+$/.test(header.trim())) return null;
  const s = Number(header.trim());
  return s <= RETRY_AFTER_MAX_S ? s : null;
}

/** The body of a 2xx answer; throws `BasecampApiError` on anything else. */
export async function basecampData(req: BasecampRequest): Promise<unknown> {
  const res = await basecampRequest(req);
  if (res.status < 200 || res.status >= 300) throw new BasecampApiError(res.status, res.body);
  return res.body;
}

/** Every page of a list, following `Link: <…>; rel="next"`. */
export async function basecampList(
  path: string,
  opts: Omit<BasecampRequest, "method" | "path" | "body">,
  maxPages = 20,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let next: string | null = path;
  for (let page = 0; next && page < maxPages; page++) {
    const res = await basecampRequest({ ...opts, method: "GET", path: next });
    if (res.status !== 200) throw new BasecampApiError(res.status, res.body);
    out.push(...arrayOf(res.body));
    next = nextPage(res.headers.get("link"));
  }
  return out;
}

/** The `rel="next"` URL of a `Link` header; null on the last page. */
export function nextPage(link: string | null): string | null {
  if (!link) return null;
  for (const part of link.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(part);
    if (match?.[1]) return match[1];
  }
  return null;
}

/** Basecamp's own message when it gives one. A revoked token is a 401. */
export function basecampErrorMessage(status: number, body: unknown): string {
  const own = isRecord(body) ? (str(body.error) ?? str(body.message)) : typeof body === "string" && !body.trimStart().startsWith("<") ? body.trim() : undefined;
  if (own && own.length <= 300) return status === 401 ? `Basecamp rejected the token (${own})` : own;
  if (status === 401) return "Basecamp rejected the token";
  if (status === 403) return "The connected Basecamp person can't do this";
  if (status === 404) return "Not found in Basecamp";
  if (status === 429) return "Basecamp is rate limiting requests; try again in a minute";
  if (status === 507) return "The Basecamp account is out of storage or at a limit";
  return `Basecamp answered HTTP ${status}`;
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** A Basecamp id, which the API gives as a number, as a string. */
export function idOf(v: unknown): string | undefined {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v === "string" && /^\d+$/.test(v)) return v;
  return undefined;
}

export function arrayOf(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter(isRecord) : [];
}

/** A path segment from an id someone else supplied. */
export function seg(id: string): string {
  return encodeURIComponent(id);
}
