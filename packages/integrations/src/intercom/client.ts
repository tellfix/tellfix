import type { FetchLike } from "../destination.ts";
import { jsonRequest, seg } from "../http.ts";
import { isRecord, nonEmptyStr as str, records as arrayOf } from "../json.ts";

// Intercom's REST API (https://developers.intercom.com/docs/references/rest-api/).
// Tellfix signs in with OAuth (oauth.ts): an app installed in the workspace,
// whose token goes as `Authorization: Bearer <token>` and doesn't expire
// until the app is uninstalled (a 401 then). Every request names the API
// version it was written against. Workspaces hosted in Intercom's US region
// only: EU and Australian ones have their own API address
// (api.eu.intercom.io, api.au.intercom.io), which their tokens need.

export const INTERCOM_API_URL = "https://api.intercom.io";
/** Where people approve the app and open conversations. */
export const INTERCOM_APP_URL = "https://app.intercom.com";
/** The API version every request is written against. */
export const INTERCOM_VERSION = "2.11";

export interface IntercomRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** From the host on: `/me`. */
  path: string;
  token: string;
  body?: unknown;
  apiUrl?: string;
  fetch?: FetchLike;
}

export interface IntercomResponse {
  status: number;
  body: unknown;
}

export class IntercomApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    super(intercomErrorMessage(status, body));
    this.name = "IntercomApiError";
    this.status = status;
    this.body = body;
  }
}

/** Resolves on any status; throws only when fetch itself fails. */
export function intercomRequest(req: IntercomRequest): Promise<IntercomResponse> {
  return jsonRequest({
    method: req.method,
    url: `${req.apiUrl ?? INTERCOM_API_URL}${req.path}`,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${req.token}`,
      "intercom-version": INTERCOM_VERSION,
    },
    body: req.body,
    fetch: req.fetch,
  });
}

/** GET, throwing `IntercomApiError` on anything but a 200. */
export async function intercomGet(
  path: string,
  opts: { token: string; apiUrl?: string; fetch?: FetchLike },
): Promise<unknown> {
  const res = await intercomRequest({ method: "GET", path, ...opts });
  if (res.status !== 200) throw new IntercomApiError(res.status, res.body);
  return res.body;
}

/** POST, throwing `IntercomApiError` on anything but a 200. */
export async function intercomPost(
  path: string,
  body: unknown,
  opts: { token: string; apiUrl?: string; fetch?: FetchLike },
): Promise<unknown> {
  const res = await intercomRequest({ method: "POST", path, body, ...opts });
  if (res.status !== 200) throw new IntercomApiError(res.status, res.body);
  return res.body;
}

/** Intercom's own message when it gives one: `{ type: "error.list",
 *  errors: [{ code, message }] }`. A revoked token is a 401 `unauthorized`. */
export function intercomErrorMessage(status: number, body: unknown): string {
  const first = isRecord(body) ? arrayOf(body.errors)[0] : undefined;
  const own = first ? (str(first.message) ?? str(first.code)) : undefined;
  if (own && own.length <= 300) return status === 401 ? `Intercom rejected the token (${own})` : own;
  if (status === 401) return "Intercom rejected the token";
  if (status === 403) return "The app can't do this in Intercom";
  if (status === 404) return "Not found in Intercom";
  if (status === 429) return "Intercom is rate limiting requests; try again in a minute";
  return `Intercom answered HTTP ${status}`;
}

/** An id Intercom sends as a string or a number, as a string. */
export function idOf(v: unknown): string | undefined {
  if (typeof v === "string" && v) return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return String(v);
  return undefined;
}

/** Whether a string is an id Intercom would have made (digits, or a
 *  workspace's letters and digits). Ids go into API paths and links. */
export function isIntercomId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

export { arrayOf, isRecord, seg, str };
