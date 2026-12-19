import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";

// ClickUp's REST API v2 (https://developer.clickup.com). Tellfix signs in as
// our OAuth app: a Workspace member approves it for the Workspaces they pick,
// and the access token it hands back (which doesn't expire) goes as
// `Authorization: Bearer <token>`.

export const CLICKUP_API_URL = "https://api.clickup.com";
/** Where people approve the app and open tasks. */
export const CLICKUP_APP_URL = "https://app.clickup.com";
const TIMEOUT_MS = 15_000;
/** A 50 MB screen recording on a slow link. */
export const UPLOAD_TIMEOUT_MS = 120_000;

export interface ClickupRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** From the host on: `/api/v2/team`. */
  path: string;
  /** Absent only for the code exchange, which proves itself with the client secret. */
  token?: string;
  /** JSON, or a multipart form for an attachment. */
  body?: unknown;
  apiUrl?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface ClickupResponse {
  status: number;
  body: unknown;
}

export class ClickupApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    super(clickupErrorMessage(status, body));
    this.name = "ClickupApiError";
    this.status = status;
    this.body = body;
  }
}

/** Resolves on any status; throws only when fetch itself fails. */
export async function clickupRequest(req: ClickupRequest): Promise<ClickupResponse> {
  const doFetch = req.fetch ?? fetch;
  const form = req.body instanceof FormData;
  const res = await doFetch(`${req.apiUrl ?? CLICKUP_API_URL}${req.path}`, {
    method: req.method,
    headers: {
      accept: "application/json",
      ...(req.token !== undefined && { authorization: `Bearer ${req.token}` }),
      // A form sets its own, with the boundary.
      ...(req.body !== undefined && !form ? { "content-type": "application/json" } : {}),
    },
    body: req.body === undefined ? undefined : form ? (req.body as FormData) : JSON.stringify(req.body),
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

/** GET, throwing `ClickupApiError` on anything but a 200. */
export async function clickupGet(
  path: string,
  opts: { token: string; apiUrl?: string; fetch?: FetchLike },
): Promise<unknown> {
  const res = await clickupRequest({ method: "GET", path, ...opts });
  if (res.status !== 200) throw new ClickupApiError(res.status, res.body);
  return res.body;
}

/** ClickUp's own message when it gives one: errors come as `err`, with a
 *  code in `ECODE` (`OAUTH_025` and the like for a token it won't take). */
export function clickupErrorMessage(status: number, body: unknown): string {
  if (isRecord(body)) {
    const err = typeof body.err === "string" ? body.err : undefined;
    const code = typeof body.ECODE === "string" ? body.ECODE : undefined;
    if (err) return code ? `${err} (${code})` : err;
  }
  if (status === 401) return "ClickUp rejected the token";
  if (status === 403) return "The token's user can't do this in ClickUp";
  if (status === 404) return "Not found in ClickUp";
  if (status === 429) return "ClickUp is rate limiting requests; try again in a minute";
  return `ClickUp answered HTTP ${status}`;
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** An id ClickUp sends as a string or a number, as a string. */
export function idOf(v: unknown): string | undefined {
  if (typeof v === "string" && v) return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return String(v);
  return undefined;
}

export function arrayOf(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter(isRecord) : [];
}

/** A path segment from an id someone else supplied. */
export function seg(id: string): string {
  return encodeURIComponent(id);
}
