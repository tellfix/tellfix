import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";

/** gitlab.com. A GitLab server of a customer's own has its own address. */
export const GITLAB_URL = "https://gitlab.com";
const TIMEOUT_MS = 15_000;

/**
 * A GitLab call that failed. `status` is GitLab's HTTP status: 401 when the
 * token is dead (expired, revoked, or without the `api` scope), 403 when it
 * may not do this, 404 for something that isn't there or that it can't see,
 * 429 when rate limited; 502 or 504 when GitLab couldn't be reached.
 */
export class GitlabApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GitlabApiError";
    this.status = status;
  }
}

export interface GitlabRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** The server's address, without `/api/v4`: https://gitlab.com, or a
   *  customer's own (https://gitlab.acme.com, or with a path under it). */
  baseUrl: string;
  /** Under `/api/v4`, with any query string. */
  path: string;
  /** An OAuth access token, or a personal, project or group access token:
   *  GitLab takes each as a Bearer token. */
  token: string;
  /** Sent as JSON. */
  json?: unknown;
  /** Sent as it is, with its content type (a multipart upload). */
  raw?: { body: Uint8Array<ArrayBuffer>; contentType: string };
  timeoutMs?: number;
  fetch?: FetchLike;
}

/** One REST call. Returns the parsed body of a 2xx answer; throws
 *  `GitlabApiError` for any other, or when GitLab can't be reached. */
export async function gitlabRequest(req: GitlabRequest): Promise<unknown> {
  const doFetch = req.fetch ?? fetch;
  const headers: Record<string, string> = {
    accept: "application/json",
    authorization: `Bearer ${req.token}`,
    "user-agent": "tellfix-integrations",
  };
  let body: string | Uint8Array<ArrayBuffer> | undefined;
  if (req.raw) {
    headers["content-type"] = req.raw.contentType;
    body = req.raw.body;
  } else if (req.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(req.json);
  }
  let res: Response;
  try {
    res = await doFetch(`${req.baseUrl}/api/v4${req.path}`, {
      method: req.method,
      headers,
      body,
      // A server that redirects the API somewhere else isn't followed there.
      redirect: "manual",
      signal: AbortSignal.timeout(req.timeoutMs ?? TIMEOUT_MS),
    });
  } catch (err) {
    throw unreachable(err);
  }
  const parsed = await readJson(res);
  if (res.status >= 200 && res.status < 300) return parsed;
  throw new GitlabApiError(res.status, gitlabErrorMessage(res.status, parsed));
}

/** What a failed fetch to GitLab is reported as. */
export function unreachable(err: unknown): GitlabApiError {
  const timedOut = err instanceof Error && err.name === "TimeoutError";
  return new GitlabApiError(
    timedOut ? 504 : 502,
    timedOut ? "GitLab didn't answer in time; try again" : "Couldn't reach GitLab; try again",
  );
}

export async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * GitLab's reason, from the shapes it answers with: `{ message: "..." }`,
 * `{ message: { field: ["..."] } }` for a request it won't take, and
 * `{ error, error_description }` from OAuth and some 401s.
 */
export function gitlabErrorMessage(status: number, body: unknown): string {
  if (isRecord(body)) {
    const { message } = body;
    if (typeof message === "string" && message) return message;
    if (isRecord(message)) {
      const parts = Object.entries(message).map(([field, v]) => `${field} ${[v].flat().join(", ")}`);
      if (parts.length > 0) return parts.join("; ");
    }
    if (typeof body.error_description === "string" && body.error_description) return body.error_description;
    if (typeof body.error === "string" && body.error) return body.error;
  }
  return `GitLab responded ${status}`;
}

/** A project as GitLab's API takes it in a path: its id, or its full path
 *  (`group/sub/project`) escaped. */
export function projectRef(project: number | string): string {
  return encodeURIComponent(String(project));
}

/** A string field, or undefined. */
export function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

/** A whole number field, or undefined. */
export function int(v: unknown): number | undefined {
  return typeof v === "number" && Number.isInteger(v) ? v : undefined;
}

export { isRecord };
