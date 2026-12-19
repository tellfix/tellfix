import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";

export const SLACK_API = "https://slack.com/api";
const TIMEOUT_MS = 15_000;
/** A rate limit this short is waited out, once. A longer one fails the call:
 *  the caller's own retry is the better place to wait. */
const RETRY_AFTER_MAX_SECONDS = 5;

export interface SlackRequest {
  /** The Web API method, like `chat.postMessage`. */
  method: string;
  /** How the call is authenticated: `Bearer xoxb-...`, or Basic for the OAuth exchange. */
  authorization: string;
  /** Sent as JSON. Methods that write take it. */
  json?: unknown;
  /** Sent form-encoded, which every method takes. */
  form?: Record<string, string>;
  apiUrl?: string;
  fetch?: FetchLike;
  /** Waits out a short rate limit. Replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * What Slack answered. Slack reports most failures as HTTP 200 with
 * `ok: false` and an `error` code, so `status` is worked out from the code:
 * 401 when the token is dead, 404 for a channel that isn't there, 429 when
 * rate limited. `body` is the parsed JSON, whatever it was.
 */
type SlackResponse =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; code: string; error: string; body: unknown };

/** A Slack call that failed. `code` is Slack's own, like `channel_not_found`. */
export class SlackApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "SlackApiError";
    this.status = status;
    this.code = code;
  }
}

/** Resolves on any answer; throws only when fetch itself fails. */
export async function slackRequest(req: SlackRequest): Promise<SlackResponse> {
  const first = await send(req);
  if (first.ok || first.status !== 429 || first.retryAfter === null) return first.response;
  if (first.retryAfter > RETRY_AFTER_MAX_SECONDS) return first.response;
  await (req.sleep ?? sleep)(first.retryAfter * 1000);
  return (await send(req)).response;
}

/** The same call, throwing `SlackApiError` when Slack says no, and when
 *  Slack can't be reached at all (a 502, or a 504 when it timed out). */
export async function slackCall(req: SlackRequest): Promise<Record<string, unknown>> {
  let res: SlackResponse;
  try {
    res = await slackRequest(req);
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    throw new SlackApiError(
      timedOut ? 504 : 502,
      timedOut ? "timeout" : "unreachable",
      timedOut ? "Slack didn't answer in time; try again" : "Couldn't reach Slack; try again",
    );
  }
  if (!res.ok) throw new SlackApiError(res.status, res.code, res.error);
  return res.body;
}

async function send(
  req: SlackRequest,
): Promise<{ ok: boolean; status: number; retryAfter: number | null; response: SlackResponse }> {
  const doFetch = req.fetch ?? fetch;
  const res = await doFetch(`${req.apiUrl ?? SLACK_API}/${req.method}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      authorization: req.authorization,
      "content-type":
        req.json === undefined ? "application/x-www-form-urlencoded" : "application/json; charset=utf-8",
    },
    body: req.json === undefined ? new URLSearchParams(req.form).toString() : JSON.stringify(req.json),
    signal: AbortSignal.timeout(TIMEOUT_MS),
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
  if (res.ok && isRecord(body) && body.ok === true) {
    return { ok: true, status: res.status, retryAfter: null, response: { ok: true, body } };
  }
  const code = isRecord(body) && typeof body.error === "string" && body.error ? body.error : `http_${res.status}`;
  const status = statusOf(code, res.status);
  const seconds = Number(res.headers.get("retry-after"));
  return {
    ok: false,
    status,
    retryAfter: status === 429 && Number.isFinite(seconds) && seconds > 0 ? seconds : null,
    response: { ok: false, status, code, error: slackErrorMessage(code, body), body },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** The token no longer works: revoked, expired, or the app was removed. */
const DEAD_TOKEN = new Set(["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive"]);
const FORBIDDEN = new Set([
  "missing_scope",
  "not_allowed_token_type",
  "no_permission",
  "not_in_channel",
  "restricted_action",
  "restricted_action_read_only_channel",
  "restricted_action_thread_only_channel",
  "restricted_action_non_threadable_channel",
  "restricted_action_thread_locked",
  "posting_to_channel_denied",
  "posting_to_general_channel_denied",
  "ekm_access_denied",
  "access_denied",
  "team_access_not_granted",
]);
const NOT_FOUND = new Set(["channel_not_found", "team_not_found", "message_not_found"]);
const RATE_LIMITED = new Set(["ratelimited", "rate_limited"]);
/** Slack's own trouble, sent as a 200 like the rest: worth trying again. */
const TRANSIENT = new Set(["internal_error", "fatal_error", "service_unavailable", "request_timeout"]);

/** The HTTP status a Slack error code stands for. */
function statusOf(code: string, httpStatus: number): number {
  if (DEAD_TOKEN.has(code)) return 401;
  if (FORBIDDEN.has(code)) return 403;
  if (NOT_FOUND.has(code)) return 404;
  if (code === "is_archived") return 410;
  if (RATE_LIMITED.has(code) || httpStatus === 429) return 429;
  if (TRANSIENT.has(code)) return 503;
  // Slack said no in a 200: the request was the problem, not the transport.
  return Math.max(httpStatus, 400);
}

/** What a Slack error code means to someone setting a destination up. */
function slackErrorMessage(code: string, body?: unknown): string {
  if (DEAD_TOKEN.has(code)) return "Slack rejected the token";
  if (RATE_LIMITED.has(code) || code === "http_429") return "Slack is rate limiting requests; try again later";
  switch (code) {
    case "channel_not_found":
      return "Slack can't find that channel. It was deleted, or it is private and the app hasn't been invited to it.";
    case "not_in_channel":
      return "The app isn't in that Slack channel. Invite it to the channel first.";
    case "is_archived":
      return "That Slack channel is archived";
    case "missing_scope": {
      const needed = isRecord(body) && typeof body.needed === "string" && body.needed ? ` (${body.needed})` : "";
      return `The Slack app is missing a permission${needed}. Connect Slack again to grant it.`;
    }
    case "restricted_action":
    case "posting_to_channel_denied":
    case "posting_to_general_channel_denied":
      return "This Slack workspace doesn't let the app post in that channel";
    case "invalid_code":
      return "Slack didn't accept the sign-in code. It lasts ten minutes and works once.";
    case "bad_redirect_uri":
      return "The redirect URL isn't one the Slack app allows";
    case "invalid_client_id":
    case "bad_client_secret":
      return "Slack rejected the app's client id or secret";
    default:
      return `Slack responded ${code}`;
  }
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}
