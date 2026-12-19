import { errorMessage, type FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";

// monday.com's GraphQL API (https://developer.monday.com/api-reference).
// Every call is a POST to /v2 with `{ query, variables }`, the OAuth access
// token as `Authorization: Bearer <token>`, and the API version pinned in
// `API-Version`. A file goes to /v2/file instead, as multipart. monday
// answers most errors with HTTP 200 and an `errors` list beside (or in
// place of) `data`; a bad token, a rate limit or an outage come with their
// own HTTP status.

export const MONDAY_API_URL = "https://api.monday.com/v2";
/**
 * The one API version Tellfix speaks, sent with every call. monday releases
 * a version a quarter and keeps each for about a year; 2026-10 is the
 * current stable one (https://developer.monday.com/api-reference/docs/api-versioning).
 */
export const MONDAY_API_VERSION = "2026-10";
const TIMEOUT_MS = 15_000;
/** A 50 MB screen recording on a slow link. */
export const UPLOAD_TIMEOUT_MS = 120_000;

export interface MondayRequest {
  /** A GraphQL document. Values from elsewhere go in `variables`, never in it. */
  query: string;
  variables?: Record<string, unknown>;
  token: string;
  /** `https://api.monday.com/v2` unless set, e.g. to the local fake's. */
  apiUrl?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

/** What monday answered: the HTTP status, `data`, and its errors, if any. */
export interface MondayResponse {
  status: number;
  data: Record<string, unknown> | null;
  errors: MondayError[];
}

export interface MondayError {
  message: string;
  /** `extensions.code`, such as `UserUnauthorizedException`. */
  code?: string;
  /** `extensions.status_code`: the HTTP status the error would have had. */
  statusCode?: number;
}

/** monday refused, or answered with errors. `status` is HTTP's, or the
 *  first error's own status code when monday answered 200. */
export class MondayApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "MondayApiError";
    this.status = status;
    this.code = code;
  }
}

/** Resolves on any answer; throws only when fetch itself fails. */
export async function mondayRequest(req: MondayRequest): Promise<MondayResponse> {
  return send(req.apiUrl ?? MONDAY_API_URL, req, JSON.stringify({ query: req.query, variables: req.variables ?? {} }));
}

/**
 * Uploads one file through /v2/file: the mutation in `query`, and the file
 * as the multipart field `variables[file]`, which fills its `$file`
 * variable. Resolves on any answer; throws only when fetch itself fails.
 */
export async function mondayUpload(
  req: Omit<MondayRequest, "variables"> & { file: { bytes: Uint8Array; name: string; contentType: string } },
): Promise<MondayResponse> {
  const form = new FormData();
  form.append("query", req.query);
  form.append("variables[file]", new Blob([req.file.bytes as Uint8Array<ArrayBuffer>], { type: req.file.contentType }), req.file.name);
  return send(`${req.apiUrl ?? MONDAY_API_URL}/file`, { ...req, timeoutMs: req.timeoutMs ?? UPLOAD_TIMEOUT_MS }, form);
}

async function send(url: string, req: Omit<MondayRequest, "query">, body: string | FormData): Promise<MondayResponse> {
  const doFetch = req.fetch ?? fetch;
  const res = await doFetch(url, {
    method: "POST",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${req.token}`,
      "api-version": MONDAY_API_VERSION,
      // A form sets its own, with the boundary.
      ...(typeof body === "string" && { "content-type": "application/json" }),
    },
    body,
    signal: AbortSignal.timeout(req.timeoutMs ?? TIMEOUT_MS),
  });
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return { status: res.status, data: isRecord(parsed) && isRecord(parsed.data) ? parsed.data : null, errors: errorsOf(parsed) };
}

/** The errors monday sent, in GraphQL's shape or its older `error_message`. */
function errorsOf(body: unknown): MondayError[] {
  if (typeof body === "string" && body.trim()) return [{ message: body.trim().slice(0, 300) }];
  if (!isRecord(body)) return [];
  const out: MondayError[] = [];
  if (Array.isArray(body.errors)) {
    for (const e of body.errors) {
      if (!isRecord(e)) continue;
      const ext = isRecord(e.extensions) ? e.extensions : {};
      out.push({
        message: str(e.message) ?? "monday.com answered with an error",
        ...(str(ext.code) && { code: str(ext.code) }),
        ...(typeof ext.status_code === "number" && { statusCode: ext.status_code }),
      });
    }
  }
  const legacy = str(body.error_message);
  if (legacy) out.push({ message: legacy, ...(str(body.error_code) && { code: str(body.error_code) }) });
  return out;
}

/** `data` of an answer without errors; throws `MondayApiError` otherwise. */
export async function mondayData(req: MondayRequest): Promise<Record<string, unknown>> {
  const res = await mondayRequest(req);
  return dataOrThrow(res);
}

export function dataOrThrow(res: MondayResponse): Record<string, unknown> {
  const failed = failure(res);
  if (failed) throw new MondayApiError(failed.status, failed.error, failed.code);
  return res.data ?? {};
}

/** Why an answer is a failure, or null for one that isn't. */
export function failure(res: MondayResponse): { status: number; error: string; code?: string } | null {
  const first = res.errors[0];
  if (res.status >= 200 && res.status < 300 && !first && res.data) return null;
  const status = res.status >= 200 && res.status < 300 ? (first?.statusCode ?? statusOfCode(first?.code)) : res.status;
  return { status, error: mondayErrorMessage(status, first), ...(first?.code && { code: first.code }) };
}

/** A status for an error monday sent without one: limits are a 429, and an
 *  error with no code, or one saying monday itself failed, a 500, so callers
 *  try again rather than giving up on what may pass. Other codes name a
 *  request monday won't take: a 400. */
function statusOfCode(code: string | undefined): number {
  if (code && /complexity|rate.?limit|concurrency/i.test(code)) return 429;
  if (!code || /internal|timeout|unavailable/i.test(code)) return 500;
  return 400;
}

/** monday's own message when it gives one. A revoked or expired token is a 401. */
export function mondayErrorMessage(status: number, error?: MondayError): string {
  const own = error?.message.trim();
  if (status === 401) return own && own.length <= 300 ? `monday.com rejected the token (${own})` : "monday.com rejected the token";
  if (own && own.length <= 300) return own;
  if (status === 403) return "The connected monday.com user can't do this";
  if (status === 404) return "Not found on monday.com";
  if (status === 429) return "monday.com is rate limiting requests; try again in a minute";
  return `monday.com answered HTTP ${status}`;
}

/** The `{ ok: false }` of a call that threw before monday answered. */
export function unreachable(err: unknown): { ok: false; error: string } {
  return { ok: false, error: errorMessage(err) };
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** An id monday sends as a string or (in webhook payloads) a number. */
export function idOf(v: unknown): string | undefined {
  if (typeof v === "string" && v) return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

export function arrayOf(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter(isRecord) : [];
}
