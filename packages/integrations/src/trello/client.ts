import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";

// Trello's REST API (https://developer.atlassian.com/cloud/trello/rest/).
// Tellfix signs in with OAuth 2.0 through Atlassian (oauth.ts): the access
// token goes as `Authorization: Bearer <token>`, with no API key beside it.
// Access tokens last an hour; the backend refreshes them.

export const TRELLO_API_URL = "https://api.trello.com";
/** Where people open boards and cards. */
export const TRELLO_APP_URL = "https://trello.com";
const TIMEOUT_MS = 15_000;
/** A 50 MB screen recording on a slow link. */
export const UPLOAD_TIMEOUT_MS = 120_000;

export interface TrelloRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** From the host on: `/1/members/me`. */
  path: string;
  token: string;
  /** JSON, or a multipart form for an attachment. */
  body?: unknown;
  apiUrl?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface TrelloResponse {
  status: number;
  body: unknown;
}

export class TrelloApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    super(trelloErrorMessage(status, body));
    this.name = "TrelloApiError";
    this.status = status;
    this.body = body;
  }
}

/** Resolves on any status; throws only when fetch itself fails. */
export async function trelloRequest(req: TrelloRequest): Promise<TrelloResponse> {
  const doFetch = req.fetch ?? fetch;
  const form = req.body instanceof FormData;
  const res = await doFetch(`${req.apiUrl ?? TRELLO_API_URL}${req.path}`, {
    method: req.method,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${req.token}`,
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
      // Trello answers many errors in plain text ("invalid token").
      body = text;
    }
  }
  return { status: res.status, body };
}

/** GET, throwing `TrelloApiError` on anything but a 200. */
export async function trelloGet(
  path: string,
  opts: { token: string; apiUrl?: string; fetch?: FetchLike },
): Promise<unknown> {
  const res = await trelloRequest({ method: "GET", path, ...opts });
  if (res.status !== 200) throw new TrelloApiError(res.status, res.body);
  return res.body;
}

/** Trello's own message when it gives one: plain text, or JSON with
 *  `message`. A revoked token is a 401 "invalid token". */
export function trelloErrorMessage(status: number, body: unknown): string {
  const own =
    typeof body === "string" ? body.trim() : isRecord(body) ? (str(body.message) ?? str(body.error)) : undefined;
  if (own && own.length <= 300) return status === 401 ? `Trello rejected the token (${own})` : own;
  if (status === 401) return "Trello rejected the token";
  if (status === 403) return "The token's user can't do this in Trello";
  if (status === 404) return "Not found in Trello";
  if (status === 429) return "Trello is rate limiting requests; try again in a minute";
  return `Trello answered HTTP ${status}`;
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

export function arrayOf(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter(isRecord) : [];
}

/** A path segment from an id someone else supplied. */
export function seg(id: string): string {
  return encodeURIComponent(id);
}
