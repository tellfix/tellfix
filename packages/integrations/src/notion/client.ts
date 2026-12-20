import type { FetchLike } from "../destination.ts";
import { jsonRequest, seg, UPLOAD_TIMEOUT_MS } from "../http.ts";
import { isRecord, records as arrayOf, str } from "../json.ts";

// Notion's REST API (https://developers.notion.com/reference). Tellfix signs
// in as our public integration (oauth.ts): the access token goes as
// `Authorization: Bearer <token>`, and every request names the API version
// it was written for in `Notion-Version`. Errors come back as
// `{ object: "error", status, code, message }`.

export const NOTION_API_URL = "https://api.notion.com/v1";
/** Where people open pages. */
export const NOTION_APP_URL = "https://www.notion.so";

/**
 * The one API version Tellfix speaks, sent on every request. 2026-12-01 is
 * the latest Notion lists (with 2026-03-11): pages are made in a data source
 * (`parent.data_source_id`), not a database, appended blocks take
 * `position` rather than `after`, and trashed things say `in_trash`.
 * https://developers.notion.com/reference/versioning
 */
export const NOTION_VERSION = "2026-12-01";

export interface NotionRequest {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /** From the API's base on: `/users/me`. */
  path: string;
  token: string;
  /** Sent as JSON, or a multipart form for a file. */
  body?: unknown;
  apiUrl?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface NotionResponse {
  status: number;
  body: unknown;
}

export class NotionApiError extends Error {
  readonly status: number;
  /** Notion's `code`: `unauthorized`, `object_not_found`, `validation_error`… */
  readonly code: string;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    super(notionErrorMessage(status, body));
    this.name = "NotionApiError";
    this.status = status;
    this.code = notionErrorCode(body);
    this.body = body;
  }
}

/** Resolves on any status; throws only when fetch itself fails. */
export function notionRequest(req: NotionRequest): Promise<NotionResponse> {
  return jsonRequest({
    method: req.method,
    url: `${req.apiUrl ?? NOTION_API_URL}${req.path}`,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${req.token}`,
      "notion-version": NOTION_VERSION,
    },
    body: req.body,
    timeoutMs: req.timeoutMs,
    fetch: req.fetch,
  });
}

/** The body of a 2xx answer; throws `NotionApiError` on anything else. */
export async function notionData(req: NotionRequest): Promise<Record<string, unknown>> {
  const res = await notionRequest(req);
  if (res.status < 200 || res.status >= 300) throw new NotionApiError(res.status, res.body);
  return isRecord(res.body) ? res.body : {};
}

export function notionErrorCode(body: unknown): string {
  return isRecord(body) && typeof body.code === "string" ? body.code : "";
}

/** Notion's own message when it gives one. A revoked token is a 401. */
export function notionErrorMessage(status: number, body: unknown): string {
  const own =
    isRecord(body) && typeof body.message === "string"
      ? body.message.trim()
      : typeof body === "string"
        ? body.trim()
        : "";
  if (own && own.length <= 300) return status === 401 ? `Notion rejected the token (${own})` : own;
  if (status === 401) return "Notion rejected the token";
  if (status === 403) return "The integration can't do this in Notion";
  if (status === 404) return "Not found in Notion, or not shared with Tellfix";
  if (status === 429) return "Notion is rate limiting requests; try again in a minute";
  return `Notion answered HTTP ${status}`;
}

/** Rich text as plain text: the `plain_text` of each item. */
export function plainText(v: unknown): string {
  return arrayOf(v)
    .map((r) => str(r.plain_text) ?? (isRecord(r.text) ? (str(r.text.content) ?? "") : ""))
    .join("");
}

/** An id in Notion's dashed form, from one with or without dashes; null for
 *  anything that isn't 32 hex digits. */
export function notionId(raw: string): string | null {
  const hex = raw.replaceAll("-", "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export { UPLOAD_TIMEOUT_MS, arrayOf, seg, str };
