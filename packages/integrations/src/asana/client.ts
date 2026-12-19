import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";

// Asana's REST API (https://developers.asana.com/reference). Tellfix signs in
// with OAuth 2.0 (oauth.ts): the access token goes as `Authorization: Bearer
// <token>`. Access tokens last an hour; the backend refreshes them. Every
// body, sent and received, is wrapped in `data`; errors come back as
// `{ errors: [{ message }] }`.

export const ASANA_API_URL = "https://app.asana.com/api/1.0";
/** Where people open tasks. */
export const ASANA_APP_URL = "https://app.asana.com";
const TIMEOUT_MS = 15_000;
/** A 50 MB screen recording on a slow link. */
export const UPLOAD_TIMEOUT_MS = 120_000;

export interface AsanaRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** From the API's base on: `/users/me`. */
  path: string;
  token: string;
  /** Sent as `{ data: body }`, or a multipart form for an attachment. */
  body?: unknown;
  apiUrl?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface AsanaResponse {
  status: number;
  /** The whole body: `data` is in it. */
  body: unknown;
}

export class AsanaApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    super(asanaErrorMessage(status, body));
    this.name = "AsanaApiError";
    this.status = status;
    this.body = body;
  }
}

/** Resolves on any status; throws only when fetch itself fails. */
export async function asanaRequest(req: AsanaRequest): Promise<AsanaResponse> {
  const doFetch = req.fetch ?? fetch;
  const form = req.body instanceof FormData;
  const res = await doFetch(`${req.apiUrl ?? ASANA_API_URL}${req.path}`, {
    method: req.method,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${req.token}`,
      // A form sets its own, with the boundary.
      ...(req.body !== undefined && !form ? { "content-type": "application/json" } : {}),
    },
    body: req.body === undefined ? undefined : form ? (req.body as FormData) : JSON.stringify({ data: req.body }),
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

/** `data` of a 2xx answer; throws `AsanaApiError` on anything else. */
export async function asanaData(req: AsanaRequest): Promise<unknown> {
  const res = await asanaRequest(req);
  if (res.status < 200 || res.status >= 300) throw new AsanaApiError(res.status, res.body);
  return dataOf(res.body);
}

export function dataOf(body: unknown): unknown {
  return isRecord(body) ? body.data : undefined;
}

/** Every page of a list, following `next_page.offset`. */
export async function asanaList(
  path: string,
  opts: { token: string; apiUrl?: string; fetch?: FetchLike },
  maxPages = 20,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let offset: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const res = await asanaRequest({
      method: "GET",
      path: `${path}${sep}limit=100${offset ? `&offset=${encodeURIComponent(offset)}` : ""}`,
      ...opts,
    });
    if (res.status !== 200) throw new AsanaApiError(res.status, res.body);
    out.push(...arrayOf(dataOf(res.body)));
    const next = isRecord(res.body) && isRecord(res.body.next_page) ? str(res.body.next_page.offset) : undefined;
    if (!next) break;
    offset = next;
  }
  return out;
}

/** Asana's own message when it gives one. A revoked token is a 401. */
export function asanaErrorMessage(status: number, body: unknown): string {
  const first = isRecord(body) && Array.isArray(body.errors) && isRecord(body.errors[0]) ? str(body.errors[0].message) : undefined;
  const own = first ?? (typeof body === "string" ? body.trim() : undefined);
  if (own && own.length <= 300) return status === 401 ? `Asana rejected the token (${own})` : own;
  if (status === 401) return "Asana rejected the token";
  if (status === 402) return "That needs a paid Asana plan";
  if (status === 403) return "The token's user can't do this in Asana";
  if (status === 404) return "Not found in Asana";
  if (status === 429) return "Asana is rate limiting requests; try again in a minute";
  return `Asana answered HTTP ${status}`;
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

export function arrayOf(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter(isRecord) : [];
}

/** A path segment from a gid someone else supplied. */
export function seg(id: string): string {
  return encodeURIComponent(id);
}
