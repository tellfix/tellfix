import { resolveToken, type FetchLike, type TokenSource } from "../destination.ts";
import { isRecord } from "../github/client.ts";

/** Where Jira Cloud's REST API is reached with an OAuth 2.0 (3LO) token:
 *  `{api}/ex/jira/{cloudId}/rest/api/3/...`. */
export const JIRA_API_URL = "https://api.atlassian.com";
/** Atlassian's sign-in and token endpoints. */
export const JIRA_AUTH_URL = "https://auth.atlassian.com";
const TIMEOUT_MS = 15_000;
/** A screenshot on a slow link. */
export const UPLOAD_TIMEOUT_MS = 120_000;

/** A Jira or Atlassian answer other than the one asked for. `status` 401 is a
 *  token Atlassian no longer takes, including a refresh token it won't
 *  refresh: the connection has to be made again. */
export class JiraApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown, message?: string) {
    super(message ?? jiraErrorMessage(status, body));
    this.name = "JiraApiError";
    this.status = status;
    this.body = body;
  }
}

export interface JiraRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  url: string;
  token: TokenSource;
  /** JSON, or a form for an attachment upload. */
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface JiraResponse {
  status: number;
  body: unknown;
}

/** Resolves on any status; throws only when the token can't be had or fetch
 *  itself fails. */
export async function jiraRequest(req: JiraRequest): Promise<JiraResponse> {
  const token = await resolveToken(req.token);
  const doFetch = req.fetch ?? fetch;
  const form = req.body instanceof FormData;
  const res = await doFetch(req.url, {
    method: req.method,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${token}`,
      ...(req.body !== undefined && !form ? { "content-type": "application/json" } : {}),
      ...req.headers,
    },
    body: req.body === undefined ? undefined : form ? (req.body as FormData) : JSON.stringify(req.body),
    signal: AbortSignal.timeout(req.timeoutMs ?? TIMEOUT_MS),
  });
  return { status: res.status, body: await bodyOf(res) };
}

/** A call that must answer `ok` (200 by default), else `JiraApiError`. */
export async function jiraCall(req: JiraRequest, ok: number[] = [200]): Promise<unknown> {
  const res = await jiraRequest(req);
  if (!ok.includes(res.status)) throw new JiraApiError(res.status, res.body);
  return res.body;
}

export async function bodyOf(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Jira's own words when it has any: `errorMessages`, then the per-field
 *  `errors` ("customfield_10020: Sprint is required."), then OAuth's
 *  `error_description`. */
export function jiraErrorMessage(status: number, body: unknown): string {
  if (isRecord(body)) {
    const messages = Array.isArray(body.errorMessages) ? body.errorMessages.filter((m) => typeof m === "string") : [];
    const fields = isRecord(body.errors)
      ? Object.entries(body.errors).flatMap(([k, v]) => (typeof v === "string" ? [`${k}: ${v}`] : []))
      : [];
    const all = [...messages, ...fields];
    if (all.length > 0) return all.join(" ");
    if (typeof body.error_description === "string" && body.error_description) return body.error_description;
    if (typeof body.message === "string" && body.message) return body.message;
  }
  if (status === 401) return "Jira rejected the token";
  if (status === 403) return "The connected account can't do this in Jira";
  if (status === 404) return "Not found in Jira";
  if (status === 429) return "Jira is throttling requests; try again later";
  return `Jira responded ${status}`;
}

/** `{api}/ex/jira/{cloudId}/rest/api/3/{path}`, with the query. */
export function jiraUrl(
  apiUrl: string | undefined,
  cloudId: string,
  path: string,
  query: Record<string, string | undefined> = {},
): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, v);
  const qs = params.toString();
  return `${apiUrl ?? JIRA_API_URL}/ex/jira/${encodeURIComponent(cloudId)}/rest/api/3/${path}${qs ? `?${qs}` : ""}`;
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** An id Jira gives as a string or a number, as a string. */
export function idOf(v: unknown): string | undefined {
  if (typeof v === "string" && v) return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

export function records(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter(isRecord) : [];
}

export { isRecord };
