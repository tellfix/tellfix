import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";

/** Linear's API: GraphQL at `/graphql`, OAuth at `/oauth/*`. */
export const LINEAR_API = "https://api.linear.app";
const TIMEOUT_MS = 15_000;

/**
 * A Linear call that failed. `status` is HTTP-like whatever Linear sent: 401
 * when the token is dead, 403 when it may not do this, 404 for something that
 * isn't there, 429 when rate limited, 502 or 504 when Linear couldn't be
 * reached. `code` is Linear's own (`AUTHENTICATION_ERROR`, `RATELIMITED`, an
 * OAuth `invalid_grant`) when it sent one.
 */
export class LinearApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "LinearApiError";
    this.status = status;
    this.code = code;
  }
}

export interface LinearGraphqlRequest {
  query: string;
  variables?: Record<string, unknown>;
  /** An OAuth access token: sent as a Bearer token. */
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/**
 * One GraphQL request. Returns `data`; throws `LinearApiError` when Linear
 * answers with errors (even beside partial data: a mutation that half-worked
 * is a failure here) or can't be reached.
 */
export async function linearGraphql(req: LinearGraphqlRequest): Promise<Record<string, unknown>> {
  const doFetch = req.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`${req.apiUrl ?? LINEAR_API}/graphql`, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${req.token}`,
        "content-type": "application/json",
        "user-agent": "tellfix-integrations",
      },
      body: JSON.stringify({ query: req.query, ...(req.variables && { variables: req.variables }) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    throw new LinearApiError(
      timedOut ? 504 : 502,
      timedOut ? "Linear didn't answer in time; try again" : "Couldn't reach Linear; try again",
    );
  }
  const body = await readJson(res);
  const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors : [];
  if (errors.length > 0) throw errorFrom(res.status, errors);
  if (!res.ok || !isRecord(body) || !isRecord(body.data)) {
    throw new LinearApiError(res.ok ? 502 : res.status, `Linear responded ${res.status}`);
  }
  return body.data;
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

/** Linear's GraphQL errors carry their own status and code in `extensions`;
 *  the first error's say what went wrong. */
function errorFrom(httpStatus: number, errors: unknown[]): LinearApiError {
  const first = errors.find(isRecord) ?? {};
  const ext = isRecord(first.extensions) ? first.extensions : {};
  const code = typeof ext.code === "string" ? ext.code : undefined;
  const message =
    (typeof ext.userPresentableMessage === "string" && ext.userPresentableMessage) ||
    (typeof first.message === "string" && first.message) ||
    `Linear responded ${httpStatus}`;
  return new LinearApiError(statusOf(httpStatus, code, ext.statusCode, message), message, code);
}

function statusOf(httpStatus: number, code: string | undefined, extStatus: unknown, message: string): number {
  if (code === "AUTHENTICATION_ERROR" || httpStatus === 401) return 401;
  if (code === "RATELIMITED" || httpStatus === 429) return 429;
  if (code === "FORBIDDEN" || httpStatus === 403) return 403;
  if (typeof extStatus === "number" && extStatus >= 400 && extStatus < 600) return extStatus;
  if (/not found/i.test(message)) return 404;
  // A GraphQL error answered 200 is about the request: the caller's to fix.
  return Math.max(httpStatus, 400);
}

/** A string field, or undefined. */
export function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

/** `connection.nodes`, the records in it. */
export function nodes(v: unknown): Record<string, unknown>[] {
  return isRecord(v) && Array.isArray(v.nodes) ? v.nodes.filter(isRecord) : [];
}
