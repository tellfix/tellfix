import type { FetchLike } from "./destination.ts";

export const DEFAULT_TIMEOUT_MS = 15_000;
/** A 50 MB screen recording on a slow link. */
export const UPLOAD_TIMEOUT_MS = 120_000;

/** A path segment from an id someone else supplied. */
export function seg(id: string): string {
  return encodeURIComponent(id);
}

/** Read a response body as JSON, returning null when empty and raw text on parse error. */
export async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export interface JsonRequestOptions {
  method: string;
  url: string;
  headers?: Record<string, string>;
  /** JSON-encoded unless a FormData instance (which sets its own
   *  content-type), URLSearchParams (sent as a urlencoded form), or raw
   *  bytes, sent as they are with `contentType`. */
  body?: unknown;
  /** A raw body's type: application/octet-stream unless set. */
  contentType?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface JsonResponse {
  status: number;
  body: unknown;
}

/** Resolves on any status; throws only when fetch itself fails. */
export async function jsonRequest(opts: JsonRequestOptions): Promise<JsonResponse> {
  const { status, body } = await jsonRequestWithHeaders(opts);
  return { status, body };
}

/** `jsonRequest`, with the answer's headers too: for a tool that pages
 *  (`Link`) or asks for a wait (`Retry-After`). */
export async function jsonRequestWithHeaders(opts: JsonRequestOptions): Promise<JsonResponse & { headers: Headers }> {
  const doFetch = opts.fetch ?? fetch;
  const form = opts.body instanceof FormData;
  const raw = opts.body instanceof Uint8Array;
  const urlencoded = opts.body instanceof URLSearchParams;
  const contentType = raw
    ? (opts.contentType ?? "application/octet-stream")
    : urlencoded
      ? "application/x-www-form-urlencoded"
      : "application/json";
  const res = await doFetch(opts.url, {
    method: opts.method,
    headers: {
      // A form sets its own, with the boundary.
      ...(opts.body !== undefined && !form ? { "content-type": contentType } : {}),
      ...opts.headers,
    },
    body:
      opts.body === undefined
        ? undefined
        : form
          ? (opts.body as FormData)
          : raw
            ? (opts.body as Uint8Array<ArrayBuffer>)
            : urlencoded
              ? (opts.body as URLSearchParams).toString()
              : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
  return { status: res.status, body: await readJson(res), headers: res.headers };
}
