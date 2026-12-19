import { errorMessage, type FetchLike } from "../destination.ts";
import { checkWebhookAddress, checkWebhookUrl, type HostResolver, type WebhookUrlCheck } from "../webhook/webhook.ts";

// What Microsoft Teams and Discord share: a URL a channel was given to post
// at, checked like a webhook's before each send (it is the Customer's input,
// and settings can change), then one JSON POST with a timeout and one retry.

export interface ChatPostOptions {
  /** "Microsoft Teams", "Discord": who answered, in errors. */
  name: string;
  fetch: FetchLike;
  timeoutMs: number;
  sleep: (ms: number) => Promise<void>;
}

export type ChatPostResult =
  | { ok: true; status: number; text: string }
  | { ok: false; status?: number; error: string; text?: string };

/** Short: a report's destinations share the little time a host such as
 *  Workers allows after the response. */
export const CHAT_TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 1_000;
/** The longest a 429's "try again in" is waited out before giving up. */
const RETRY_AFTER_MAX_MS = 5_000;
const ERROR_BODY_MAX = 200;

export function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * POSTs `body` as JSON. A network error or a 5xx is tried once more after a
 * second; a 429 once more after the wait it asks for (`Retry-After`, or
 * Discord's `retry_after`) when that is short. A timeout is not retried: a
 * second one would take as long again.
 */
export async function postChat(url: string, body: unknown, opts: ChatPostOptions): Promise<ChatPostResult> {
  const payload = JSON.stringify(body);
  let result = await attempt(url, payload, opts);
  if (!result.ok && result.retryInMs !== undefined) {
    await opts.sleep(result.retryInMs);
    result = await attempt(url, payload, opts);
  }
  if (result.ok) return result;
  const { retryInMs: _retry, ...failed } = result;
  return failed;
}

type Attempt =
  | { ok: true; status: number; text: string }
  | { ok: false; status?: number; error: string; text?: string; retryInMs?: number };

async function attempt(url: string, payload: string, opts: ChatPostOptions): Promise<Attempt> {
  let res: Response;
  try {
    res = await opts.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "Tellfix (+https://tellfix.app)" },
      body: payload,
      // A redirect could point anywhere, inside a private network too.
      redirect: "manual",
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      return { ok: false, error: `${opts.name} didn't answer within ${opts.timeoutMs / 1000} seconds` };
    }
    return { ok: false, retryInMs: RETRY_DELAY_MS, error: `Couldn't reach ${opts.name}: ${errorMessage(err)}` };
  }
  const text = await res.text().catch(() => "");
  if (res.ok) return { ok: true, status: res.status, text };
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
    return { ok: false, status: res.status, error: `${opts.name} redirected the request. Check the URL.` };
  }
  const said = errorText(text);
  const error = `${opts.name} answered HTTP ${res.status}${said ? `: ${said}` : ""}`;
  if (res.status === 429) {
    const wait = retryAfterMs(res, text);
    return wait !== null && wait <= RETRY_AFTER_MAX_MS
      ? { ok: false, status: 429, error, text, retryInMs: wait }
      : { ok: false, status: 429, error, text };
  }
  return { ok: false, status: res.status, error, text, ...(res.status >= 500 && { retryInMs: RETRY_DELAY_MS }) };
}

/** A JSON error's `message` (Discord, Power Automate's `error.message`),
 *  else the body itself, on one line and short. */
function errorText(text: string): string {
  let said = text;
  try {
    const parsed = JSON.parse(text) as { message?: unknown; error?: { message?: unknown } };
    const message = parsed.message ?? parsed.error?.message;
    if (typeof message === "string") said = message;
  } catch {
    // not JSON
  }
  return said.replace(/\s+/g, " ").trim().slice(0, ERROR_BODY_MAX);
}

/** How long a 429 asks to wait, in ms: `Retry-After` in seconds, or the
 *  `retry_after` (seconds, with a fraction) of Discord's body. */
function retryAfterMs(res: Response, text: string): number | null {
  const header = Number(res.headers.get("retry-after"));
  if (res.headers.has("retry-after") && Number.isFinite(header) && header >= 0) return Math.ceil(header * 1000);
  try {
    const value = (JSON.parse(text) as { retry_after?: unknown }).retry_after;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.ceil(value * 1000);
  } catch {
    // not JSON
  }
  return null;
}

/** A chat URL's own rule on top of `checkWebhookUrl`: the platform's host. */
export type ChatUrlRule = (url: URL) => string | null;

/**
 * `checkWebhookUrl`, then the platform's rule, so a card is only ever posted
 * where the platform takes it. `allowPrivate` (a self-hosted Tellfix sending
 * inside its own network, and the end-to-end tests) lifts the rule too.
 */
export function checkChatUrl(raw: string, rule: ChatUrlRule, opts: { allowPrivate?: boolean } = {}): WebhookUrlCheck {
  const checked = checkWebhookUrl(raw, opts);
  if (!checked.ok || opts.allowPrivate) return checked;
  const error = rule(new URL(checked.url));
  return error ? { ok: false, error } : checked;
}

/** `checkChatUrl`, then each address the host resolves to (`checkWebhookAddress`). */
export async function checkChatAddress(
  raw: string,
  rule: ChatUrlRule,
  opts: { allowPrivate?: boolean; resolveHost?: HostResolver } = {},
): Promise<WebhookUrlCheck> {
  const checked = checkChatUrl(raw, rule, opts);
  if (!checked.ok) return checked;
  return checkWebhookAddress(checked.url, opts);
}

/** Whether `host` is `domain` or one of its subdomains. */
export function hostIs(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return h === domain || h.endsWith(`.${domain}`);
}
