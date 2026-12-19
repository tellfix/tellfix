import type { FetchLike } from "../destination.ts";
import { jsonRequest, UPLOAD_TIMEOUT_MS } from "../http.ts";
import { int, isRecord, records as arrayOf, str } from "../json.ts";

// Shortcut's REST API v3 (https://developer.shortcut.com/api/rest/v3). One
// way in: an API token a member makes in their Shortcut settings, sent as
// the `Shortcut-Token` header. There is no OAuth app to install.

export const SHORTCUT_API_URL = "https://api.app.shortcut.com";
/** Where people open stories. */
export const SHORTCUT_APP_URL = "https://app.shortcut.com";

export interface ShortcutRequest {
  method: "GET" | "POST" | "PUT";
  /** From the host on: `/api/v3/stories`. */
  path: string;
  token: string;
  /** JSON, or a multipart form for a file upload. */
  body?: unknown;
  apiUrl?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface ShortcutResponse {
  status: number;
  body: unknown;
}

export class ShortcutApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    super(shortcutErrorMessage(status, body));
    this.name = "ShortcutApiError";
    this.status = status;
    this.body = body;
  }
}

/** Resolves on any status; throws only when fetch itself fails. */
export async function shortcutRequest(req: ShortcutRequest): Promise<ShortcutResponse> {
  return jsonRequest({
    method: req.method,
    url: `${req.apiUrl ?? SHORTCUT_API_URL}${req.path}`,
    headers: {
      accept: "application/json",
      "shortcut-token": req.token,
    },
    body: req.body,
    timeoutMs: req.timeoutMs,
    fetch: req.fetch,
  });
}

/** GET, throwing `ShortcutApiError` on anything but a 200. */
export async function shortcutGet(
  path: string,
  opts: { token: string; apiUrl?: string; fetch?: FetchLike },
): Promise<unknown> {
  const res = await shortcutRequest({ method: "GET", path, ...opts });
  if (res.status !== 200) throw new ShortcutApiError(res.status, res.body);
  return res.body;
}

/** Shortcut's own message when it gives one. Its errors come as `message`,
 *  sometimes with field-by-field `errors`. */
export function shortcutErrorMessage(status: number, body: unknown): string {
  if (isRecord(body)) {
    const message = typeof body.message === "string" ? body.message : undefined;
    const detail = isRecord(body.errors) ? JSON.stringify(body.errors) : undefined;
    if (message) return detail ? `${message} ${detail}` : message;
    if (typeof body.error === "string" && body.error) return body.error;
  }
  if (status === 401) return "Shortcut rejected the API token";
  if (status === 403) return "The token's member can't do this in Shortcut";
  if (status === 404) return "Not found in Shortcut";
  if (status === 429) return "Shortcut is rate limiting requests; try again in a minute";
  return `Shortcut answered HTTP ${status}`;
}

export { UPLOAD_TIMEOUT_MS, arrayOf, int, str };
