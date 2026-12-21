import { errorMessage, type FetchLike } from "../destination.ts";
import { jsonRequestWithHeaders, seg, UPLOAD_TIMEOUT_MS } from "../http.ts";
import { isRecord, records, str } from "../json.ts";

// Wrike's API v4 (https://developers.wrike.com). Tellfix signs in with OAuth
// 2.0 (oauth.ts); the token response names the `host` of the account's data
// centre (www.wrike.com, app-eu.wrike.com, app-us2.wrike.com, …) and the API
// is at https://<host>/api/v4, so the host is kept with each connection's
// tokens. The access token goes as `Authorization: bearer <token>` and lasts
// an hour. Writes take their parameters as a form (arrays and objects as
// JSON in a field), and every answer is `{ kind, data: [...] }`; an error is
// `{ error, errorDescription }`: `not_authorized` (401) for a token Wrike
// no longer takes, `too_many_requests` or `rate_limit_exceeded` (429) past
// 400 requests a minute. Wrike doesn't document `Retry-After`, so a 429
// waits it out when it says, and a couple of seconds when it doesn't.

/** The data centre a token names when it doesn't say (Wrike's US one). */
export const WRIKE_DEFAULT_HOST = "www.wrike.com";
/** A 429 asking for a wait up to this long is waited out; longer is a failure. */
const RETRY_AFTER_MAX_S = 10;
/** The wait after a 429 that names none. */
const RETRY_DEFAULT_S = 2;
/** How many times one request waits out a 429. */
const RETRIES = 2;

/** Whether `host` is one of Wrike's data centres: `www.wrike.com` (US) or
 *  `app-<region>.wrike.com` (app-eu, app-us2, …), with no port or path. The
 *  only hosts a token, a refresh token or our client secret go to; any other
 *  name under wrike.com is refused too. */
export function isWrikeHost(host: string): boolean {
  return /^(www|app-[a-z0-9]{1,20})\.wrike\.com$/.test(host);
}

/**
 * The API base for a token's `host`: `https://<host>/api/v4`. With `baseUrl`
 * (a local fake), only that server's own host is taken, over its scheme.
 * Throws for any other host, so a token is never sent where Wrike didn't say.
 */
export function wrikeApiBase(host: string, baseUrl?: string): string {
  if (baseUrl) {
    const own = new URL(baseUrl);
    if (host !== own.host) throw new Error(`Refusing a Wrike host that isn't ${own.host}`);
    return `${own.protocol}//${host}/api/v4`;
  }
  if (!isWrikeHost(host)) throw new Error("Refusing a Wrike host that isn't one of its data centres");
  return `https://${host}/api/v4`;
}

export interface WrikeRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** From the API base on (`/spaces`), with its query. */
  path: string;
  token: string;
  /** `https://<host>/api/v4`: `wrikeApiBase`. */
  apiBase: string;
  /** Sent as a form; a value that isn't a string as JSON. */
  form?: Record<string, unknown>;
  /** Sent as they are: a file. */
  file?: { bytes: Uint8Array; name: string; contentType: string };
  timeoutMs?: number;
  fetch?: FetchLike;
  /** Waits for a 429; real time unless set (tests). */
  sleep?: (ms: number) => Promise<void>;
}

export interface WrikeResponse {
  status: number;
  body: unknown;
}

export class WrikeApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    super(wrikeErrorMessage(status, body));
    this.name = "WrikeApiError";
    this.status = status;
    this.body = body;
  }
  /** Wrike's error code (`not_authorized`, `resource_not_found`, …). */
  get code(): string | undefined {
    return isRecord(this.body) ? str(this.body.error) : undefined;
  }
}

/** Resolves on any status. A 429 is waited out and sent again, twice at
 *  most. Throws `WrikeApiError` (502) when Wrike can't be reached or doesn't
 *  answer in time (15 s; an upload's own `timeoutMs`). */
export async function wrikeRequest(req: WrikeRequest): Promise<WrikeResponse> {
  const sleep = req.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (!req.path.startsWith("/")) throw new Error("A Wrike path starts with /");
  const url = `${req.apiBase}${req.path}`;
  const headers: Record<string, string> = { accept: "application/json", authorization: `bearer ${req.token}` };
  let body: URLSearchParams | Uint8Array | undefined;
  let contentType: string | undefined;
  if (req.file) {
    // The file as the body, its name in X-File-Name, as Wrike's uploads take it.
    headers["x-file-name"] = encodeURIComponent(req.file.name);
    headers["x-requested-with"] = "XMLHttpRequest";
    body = req.file.bytes;
    contentType = "application/octet-stream";
  } else if (req.form) {
    body = formOf(req.form);
  }
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await jsonRequestWithHeaders({
        method: req.method,
        url,
        headers,
        ...(body !== undefined && { body }),
        ...(contentType && { contentType }),
        ...(req.timeoutMs !== undefined && { timeoutMs: req.timeoutMs }),
        ...(req.fetch && { fetch: req.fetch }),
      });
    } catch (err) {
      throw new WrikeApiError(502, `Wrike could not be reached: ${errorMessage(err)}`);
    }
    const wait = res.status === 429 ? retryAfter(res.headers.get("retry-after")) : null;
    if (wait === null || attempt >= RETRIES) return { status: res.status, body: res.body };
    await sleep(wait * 1000);
  }
}

/** A form body: strings as they are, anything else as JSON (Wrike's arrays). */
export function formOf(fields: Record<string, unknown>): URLSearchParams {
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    form.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  return form;
}

/** Seconds to wait after a 429, when short enough to wait. */
function retryAfter(header: string | null): number | null {
  if (header === null) return RETRY_DEFAULT_S;
  if (!/^\d+$/.test(header.trim())) return null;
  const s = Number(header.trim());
  return s <= RETRY_AFTER_MAX_S ? s : null;
}

/** The `data` of a 2xx answer; throws `WrikeApiError` on anything else. */
export async function wrikeData(req: WrikeRequest): Promise<Record<string, unknown>[]> {
  const res = await wrikeRequest(req);
  if (res.status < 200 || res.status >= 300) throw new WrikeApiError(res.status, res.body);
  return dataOf(res.body);
}

/** The `data` array of an answer. */
export function dataOf(body: unknown): Record<string, unknown>[] {
  return isRecord(body) ? records(body.data) : [];
}

/** Wrike's own message when it gives one. */
export function wrikeErrorMessage(status: number, body: unknown): string {
  const own = isRecord(body)
    ? (str(body.errorDescription) ?? str(body.error))
    : typeof body === "string" && !body.trimStart().startsWith("<")
      ? body.trim()
      : undefined;
  if (status === 401)
    return own && own.length <= 300 ? `Wrike rejected the token (${own})` : "Wrike rejected the token";
  if (status === 429) return "Wrike is rate limiting requests; try again in a minute";
  if (own && own.length <= 300) return own;
  if (status === 403) return "The connected Wrike user can't do this";
  if (status === 404) return "Not found in Wrike";
  return `Wrike answered HTTP ${status}`;
}

/** Wrike's v4 IDs are opaque. Exclude standalone dot segments because
 *  encodeURIComponent leaves them unchanged in an API path.
 *  https://developers.wrike.com/docs/new-changes-in-api-ids-internal-structure-v4 */
export function isWrikeId(value: string): boolean {
  return value !== "." && value !== ".." && /^[A-Za-z0-9_:.=-]{1,256}$/.test(value);
}

export function idOf(v: unknown): string | undefined {
  return typeof v === "string" && isWrikeId(v) ? v : undefined;
}

export { UPLOAD_TIMEOUT_MS, seg, str };
