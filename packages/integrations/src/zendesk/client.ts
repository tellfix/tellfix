import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";

// Zendesk Support's REST API (https://developer.zendesk.com/api-reference/).
// Every account has its own address, `https://<subdomain>.zendesk.com`, which
// is where its OAuth pages and its API live. Tellfix signs in with OAuth
// (oauth.ts); the token goes as `Authorization: Bearer <token>` and doesn't
// expire until the account's admin revokes it.

const TIMEOUT_MS = 15_000;
/** A 50 MB screen recording on a slow link. */
export const UPLOAD_TIMEOUT_MS = 120_000;

/** A Zendesk subdomain: letters, digits and hyphens, as Zendesk allows. It
 *  goes into a host name, so nothing else is let through. */
export function isZendeskSubdomain(value: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
}

/** An account's address. `url` replaces it, e.g. with the local fake. */
export function zendeskBaseUrl(subdomain: string, url?: string): string {
  return url ?? `https://${subdomain}.zendesk.com`;
}

export interface ZendeskRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** From the host on: `/api/v2/users/me`. */
  path: string;
  /** Absent only for the code exchange, which proves itself with the client secret. */
  token?: string;
  /** JSON, or raw bytes (an upload) with `contentType`. */
  body?: unknown;
  contentType?: string;
  /** The account's address (`zendeskBaseUrl`). */
  baseUrl: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface ZendeskResponse {
  status: number;
  body: unknown;
}

export class ZendeskApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    super(zendeskErrorMessage(status, body));
    this.name = "ZendeskApiError";
    this.status = status;
    this.body = body;
  }
}

/** Resolves on any status; throws only when fetch itself fails. */
export async function zendeskRequest(req: ZendeskRequest): Promise<ZendeskResponse> {
  const doFetch = req.fetch ?? fetch;
  const raw = req.body instanceof Uint8Array;
  const res = await doFetch(`${req.baseUrl}${req.path}`, {
    method: req.method,
    headers: {
      accept: "application/json",
      ...(req.token !== undefined && { authorization: `Bearer ${req.token}` }),
      ...(req.body !== undefined && { "content-type": raw ? (req.contentType ?? "application/octet-stream") : "application/json" }),
    },
    body: req.body === undefined ? undefined : raw ? (req.body as Uint8Array<ArrayBuffer>) : JSON.stringify(req.body),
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
  return { status: res.status, body };
}

/** GET, throwing `ZendeskApiError` on anything but a 200. */
export async function zendeskGet(path: string, opts: { token: string; baseUrl: string; fetch?: FetchLike }): Promise<unknown> {
  const res = await zendeskRequest({ method: "GET", path, ...opts });
  if (res.status !== 200) throw new ZendeskApiError(res.status, res.body);
  return res.body;
}

/**
 * Zendesk's own message when it gives one. Errors come as `error` (a code
 * or a message) with a `description`, as `{ error: { title, message } }`,
 * or, for a record it won't save, with `details` per field.
 */
export function zendeskErrorMessage(status: number, body: unknown): string {
  if (isRecord(body)) {
    const error = body.error;
    const inner = isRecord(error) ? (str(error.message) ?? str(error.title)) : undefined;
    const description = str(body.description);
    const detail = firstDetail(body.details);
    const own = [inner ?? description ?? str(error), detail].filter(Boolean).join(": ");
    if (own && own.length <= 300) return status === 401 ? `Zendesk rejected the token (${own})` : own;
    const first = arrayOf(body.errors)[0];
    const fromList = first ? (str(first.title) ?? str(first.detail)) : undefined;
    if (fromList) return fromList;
  }
  if (status === 401) return "Zendesk rejected the token";
  if (status === 403) return "The person who connected Zendesk can't do this there";
  if (status === 404) return "Not found in Zendesk";
  if (status === 429) return "Zendesk is rate limiting requests; try again in a minute";
  return `Zendesk answered HTTP ${status}`;
}

/** The first field error a 422 names: `{ details: { requester: [{ description }] } }`. */
function firstDetail(details: unknown): string | undefined {
  if (!isRecord(details)) return undefined;
  for (const list of Object.values(details)) {
    const first = arrayOf(list)[0];
    const text = first ? str(first.description) : undefined;
    if (text) return text;
  }
  return undefined;
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

/** An id Zendesk sends as a number (or, in a webhook, a string), as a string. */
export function idOf(v: unknown): string | undefined {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v === "string" && /^\d{1,20}$/.test(v)) return v;
  return undefined;
}

export function arrayOf(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter(isRecord) : [];
}

/** Whether a string is an id Zendesk would have made: digits only. They go
 *  into API paths, so nothing that could step out of one is let through. */
export function isZendeskId(value: string): boolean {
  return /^\d{1,20}$/.test(value);
}
