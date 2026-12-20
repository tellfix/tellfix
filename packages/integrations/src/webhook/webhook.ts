import { sentryLinks } from "@tellfix/cli/src/sentry.ts";
import type {
  AppInfo,
  ConsoleEntry,
  CrashSummary,
  DeviceInfo,
  FeatureStatus,
  Importance,
  IssueCloseReason,
  IssueKind,
  IssueStatus,
  ReportPlatform,
  RequestEntry,
  SentryEventSummary,
  SlowInteraction,
  WebhookEventType,
} from "@tellfix/shared";

import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { fromBase64, utf8 } from "../encoding.ts";
import { renderTicket, type Ticket, type TicketStep } from "../ticket.ts";

// A report POSTed as JSON to a URL the Customer gave: Zapier's, n8n's, Make's
// or their own. Signed the way Standard Webhooks (standardwebhooks.com) says,
// so any of its libraries verifies it: `webhook-id`, `webhook-timestamp` and
// `webhook-signature` headers, HMAC-SHA256 over "id.timestamp.body".

export type { WebhookEventType };

/** Every event, in the order the dashboard lists them. */
export const WEBHOOK_EVENT_TYPES: readonly WebhookEventType[] = [
  "issue.created",
  "issue.status_changed",
  "feature.status_changed",
];

/** What a webhook saved without a choice of events is sent: new reports only,
 *  as every webhook was before there was a choice. */
export const DEFAULT_WEBHOOK_EVENTS: readonly WebhookEventType[] = ["issue.created"];

/** The events a webhook destination's config says it takes. */
export function webhookEvents(config: { events?: readonly WebhookEventType[] }): readonly WebhookEventType[] {
  return config.events ?? DEFAULT_WEBHOOK_EVENTS;
}

/** What is POSTed for a new report: Standard Webhooks' envelope around it. */
export interface WebhookPayload {
  type: "issue.created";
  /** When it was sent, ISO 8601. */
  timestamp: string;
  data: WebhookIssue;
}

/** Who made a change. `user`: a member of the Team, in the dashboard, the
 *  CLI or through MCP. A tracker (`github`, `azure-devops`, `linear`, `shortcut`, `gitlab`,
 *  `jira`, `clickup`, `trello`, `asana`, `notion`, `zendesk`, `intercom`, `monday`, `basecamp`, `wrike`, `teamwork`): the item the report was filed as was closed or reopened there,
 *  and two-way sync followed it. */
export interface WebhookActor {
  type:
    | "user"
    | "github"
    | "azure-devops"
    | "linear"
    | "shortcut"
    | "gitlab"
    | "jira"
    | "clickup"
    | "trello"
    | "asana"
    | "notion"
    | "zendesk"
    | "intercom"
    | "monday"
    | "basecamp"
    | "wrike"
    | "teamwork";
  /** The member's Tellfix id; null for a tracker, or an Account since deleted. */
  id: string | null;
  name: string | null;
}

export interface IssueStatusChange {
  from: IssueStatus;
  to: IssueStatus;
  /** Why it was closed; null unless `to` is `closed`. */
  closeReason: IssueCloseReason | null;
  actor: WebhookActor;
}

/** A report moved to another status: the report as `issue.created` sends
 *  it (now, not as it was when it arrived), plus the change. */
export interface IssueStatusChangedPayload {
  type: "issue.status_changed";
  timestamp: string;
  data: WebhookIssue & { change: IssueStatusChange };
}

/** A feature on the project's board, as a webhook gets it. */
export interface WebhookFeature {
  id: string;
  projectId: string;
  title: string;
  /** Null when it has none. */
  description: string | null;
  status: FeatureStatus;
  /** How many feature requests are attached: the demand for it. */
  requestCount: number;
  createdAt: string;
  updatedAt: string;
  links: { dashboard: string };
}

export interface FeatureStatusChange {
  from: FeatureStatus;
  to: FeatureStatus;
  actor: WebhookActor;
}

export interface FeatureStatusChangedPayload {
  type: "feature.status_changed";
  timestamp: string;
  data: WebhookFeature & { change: FeatureStatusChange };
}

/** Any event a webhook is sent. */
export type WebhookMessage = WebhookPayload | IssueStatusChangedPayload | FeatureStatusChangedPayload;

/**
 * A report, shaped for automation tools: every field is always there (null
 * when the report has no value), objects rather than arrays of objects, and
 * `title` and `markdown` ready to paste into a ticket elsewhere.
 */
export interface WebhookIssue {
  id: string;
  /** True for "Send a test report" from Settings. */
  test: boolean;
  projectId: string;
  kind: IssueKind;
  importance: Importance | null;
  title: string;
  /** What the person typed. Empty when they only spoke or recorded. */
  text: string;
  transcript: string | null;
  /** The whole report as Markdown, as Tellfix files it in GitHub. */
  markdown: string;
  createdAt: string;
  /** `web`, `ios` or `android`. */
  platform: ReportPlatform;
  /** For a report from an app: the page is its screen (`url` a deep link,
   *  or empty), and `browser` holds the SDK's own user agent line. */
  page: { url: string; title: string };
  reporter: { id: string | null; name: string | null; email: string | null; phone: string | null };
  /** The host app's own details (`Tellfix.setFields()`), label to value. */
  fields: Record<string, string>;
  browser: {
    userAgent: string;
    language: string;
    timezone: string;
    viewport: { width: number; height: number };
    devicePixelRatio: number;
  };
  /** The app it came from; null on a web report. */
  app: { id: string; name: string | null; version: string; build: string } | null;
  /** The phone or tablet it came from; null on a web report. */
  device: {
    model: string;
    manufacturer: string | null;
    osName: string;
    osVersion: string;
    orientation: NonNullable<DeviceInfo["orientation"]> | null;
    network: NonNullable<DeviceInfo["network"]> | null;
  } | null;
  /** The CSS selector under the highlighted region. */
  selector: string | null;
  consoleErrors: string[];
  /** The page's recent console messages, timed (epoch ms), oldest first.
   *  Empty for a report from a widget older than it. */
  console: ConsoleEntry[];
  /** The page's recent requests (method, address, status, time), oldest
   *  first. Empty for a report from a widget older than it, or with request
   *  capture turned off. */
  requests: RequestEntry[];
  /** The clicks and key presses the page took 200 ms or more to answer
   *  (kind, element's CSS path, ms, epoch `at`), oldest first. Empty for a
   *  report from a widget older than it, a browser that can't time them
   *  (Safari), or with it turned off. */
  slowInteractions: SlowInteraction[];
  /** What the user did before the report, from a native app, oldest first:
   *  `at` in ms from the first step, `text` as `tellfix issue view` says it.
   *  Empty on a web report. */
  steps: TicketStep[];
  /** From a native app after a crash, ANR or hang: what the system recorded,
   *  with the stack's first lines (`stackHead`); null otherwise. */
  crash: CrashSummary | null;
  /** The page's Sentry ids when it ran Sentry, with links into sentry.io
   *  once the Sentry organization is known, and the event Sentry recorded
   *  once the Team's Sentry connection read it. Null when the page had no
   *  Sentry ids. */
  sentry: WebhookSentry | null;
  /** The report in the dashboard (needs sign-in) and its files, as links
   *  that need none. The session replay has no link: it stays behind the
   *  sign-in, read with the API or `tellfix issue view`. */
  links: {
    dashboard: string;
    screenshot: string | null;
    crop: string | null;
    audio: string | null;
    video: string | null;
  };
}

/** A report's Sentry side. Every key is always there, null when unknown. */
export interface WebhookSentry {
  eventId: string | null;
  replayId: string | null;
  traceId: string | null;
  /** The Sentry organization's slug, when Tellfix knows it. */
  org: string | null;
  /** The numeric organization and project ids from the page's DSN. */
  orgId: string | null;
  projectId: string | null;
  links: { event: string | null; replay: string | null; trace: string | null };
  event: SentryEventSummary | null;
}

export interface WebhookOptions {
  url: string;
  /** `whsec_` and a base64 key, as `newWebhookSecret()` makes. */
  secret: string;
  /** The secret a "Roll secret" replaced: until `until`, every request is
   *  signed with it too, a second signature in `webhook-signature`. */
  previousSecret?: { secret: string; until: Date };
  /** The project the reports come from, so one endpoint can take several. */
  projectId: string;
  /** Checked again before each send: settings can change after a save. */
  allowPrivateUrls?: boolean;
  /** The addresses a host name resolves to, checked like an IP in the URL so
   *  a public name pointing at a private address is refused too. Absent
   *  where nothing can be resolved first (Cloudflare Workers, whose requests
   *  leave over the public internet). */
  resolveHost?: HostResolver;
  fetch?: FetchLike;
  /** Per attempt. Default 8 seconds. */
  timeoutMs?: number;
  /** Before the one retry of a send that failed in passing. Replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

// Short: a report's destinations share the little time a host such as
// Workers allows after the response, so a slow receiver mustn't use it up.
const TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 1_000;
const ERROR_BODY_MAX = 200;
export const WEBHOOK_URL_MAX = 2000;

/** A webhook: `deliver` sends a ticket as `issue.created`; `send` sends any
 *  event under the message id given. */
export interface WebhookDestination extends Destination {
  send(messageId: string, message: WebhookMessage): Promise<DeliveryResult>;
}

/**
 * Sends each ticket as one `issue.created` POST. `externalId` is the message
 * id (`webhook-id`), the same on every attempt at one report, so a receiver
 * can drop a repeat. There is no `url`: the receiver keeps no page for it.
 * A network error, a 429 or a 5xx is tried once more; a timeout is not, as
 * a second one would take as long again.
 */
export function webhook(options: WebhookOptions): WebhookDestination {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  return {
    kind: "webhook",
    deliver(ticket: Ticket): Promise<DeliveryResult> {
      // A test is its own message every time; a report is one message
      // however often it is retried.
      const id = ticket.test ? `msg_test_${crypto.randomUUID()}` : `msg_${ticket.id}`;
      return send(id, webhookPayload(ticket, options.projectId, now()));
    },
    send,
  };

  async function send(id: string, message: WebhookMessage): Promise<DeliveryResult> {
    const checked = await checkWebhookAddress(options.url, {
      allowPrivate: options.allowPrivateUrls,
      resolveHost: options.resolveHost,
    });
    if (!checked.ok) return { ok: false, error: checked.error };
    const body = JSON.stringify(message);
    try {
      // Proves the secrets are usable before anything is sent.
      await signatures(id, 0, "");
    } catch (err) {
      return { ok: false, error: `Tellfix couldn't sign the request with this webhook's secret: ${errorMessage(err)}` };
    }

    let result = await attempt(id, body);
    if (!result.ok && result.retry) {
      await sleep(RETRY_DELAY_MS);
      result = await attempt(id, body);
    }
    if (result.ok) return { ok: true, externalId: id };
    return {
      ok: false,
      ...(result.status !== undefined && { status: result.status }),
      error: result.error,
      ...(result.retryAfterMs !== undefined && { retryAfterMs: result.retryAfterMs }),
    };
  }

  /** `v1,<new>`, then ` v1,<old>` while a rolled secret's overlap lasts:
   *  Standard Webhooks puts several signatures in one header, space-separated,
   *  and a receiver accepts the request when any of them checks out. */
  async function signatures(id: string, timestamp: number, body: string): Promise<string> {
    const previous = options.previousSecret;
    const secrets = [options.secret, ...(previous && now() < previous.until ? [previous.secret] : [])];
    return (await Promise.all(secrets.map((secret) => signWebhook(secret, id, timestamp, body)))).join(" ");
  }

  async function attempt(
    id: string,
    body: string,
  ): Promise<{ ok: true } | { ok: false; retry: boolean; status?: number; error: string; retryAfterMs?: number }> {
    const timestamp = Math.floor(now().getTime() / 1000);
    const signature = await signatures(id, timestamp, body);
    let res: Response;
    try {
      res = await doFetch(options.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "Tellfix-Webhooks/1.0 (+https://tellfix.app)",
          "webhook-id": id,
          "webhook-timestamp": String(timestamp),
          "webhook-signature": signature,
        },
        body,
        // A redirect could point anywhere, inside a private network too.
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "TimeoutError") {
        return { ok: false, retry: false, error: `The webhook didn't answer within ${timeoutMs / 1000} seconds` };
      }
      return { ok: false, retry: true, error: `Couldn't reach the webhook: ${errorMessage(err)}` };
    }
    if (res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: true };
    }
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
      await res.body?.cancel().catch(() => {});
      const to = res.headers.get("location");
      return {
        ok: false,
        retry: false,
        status: res.status,
        error: `The webhook redirected${to ? ` to ${to.slice(0, ERROR_BODY_MAX)}` : ""}. Use the address it redirects to.`,
      };
    }
    const said = (await res.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, ERROR_BODY_MAX);
    const retryAfterMs =
      res.status === 429 || res.status === 503 ? parseRetryAfter(res.headers.get("retry-after"), now()) : null;
    return {
      ok: false,
      retry: res.status === 429 || res.status >= 500,
      status: res.status,
      error: `The webhook answered HTTP ${res.status}${said ? `: ${said}` : ""}`,
      ...(retryAfterMs !== null && { retryAfterMs }),
    };
  }
}

/** A `Retry-After` header in milliseconds from `now`: seconds, or an HTTP
 *  date. Null when absent, unreadable or not in the future. */
export function parseRetryAfter(value: string | null, now: Date): number | null {
  if (value === null) return null;
  const text = value.trim();
  const ms = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now.getTime();
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/** The JSON a ticket is sent as. */
export function webhookPayload(ticket: Ticket, projectId: string, sentAt: Date): WebhookPayload {
  const { title, body } = renderTicket(ticket);
  const m = ticket.metadata;
  // fromEntries, so a label like "__proto__" is a field like any other.
  const fields: Record<string, string> = Object.fromEntries((m.fields ?? []).map((f) => [f.label, f.value]));
  return {
    type: "issue.created",
    timestamp: sentAt.toISOString(),
    data: {
      id: ticket.id,
      test: ticket.test === true,
      projectId,
      kind: ticket.kind ?? "bug",
      importance: ticket.importance ?? null,
      title,
      text: ticket.text ?? "",
      transcript: ticket.transcript ?? null,
      markdown: body,
      createdAt: ticket.createdAt,
      platform: m.platform ?? "web",
      page: { url: m.url, title: m.title },
      reporter: {
        id: m.identity?.id ?? null,
        name: m.identity?.name ?? null,
        email: m.identity?.email ?? null,
        phone: m.identity?.phone ?? null,
      },
      fields,
      browser: {
        userAgent: m.userAgent,
        language: m.language,
        timezone: m.timezone,
        viewport: m.viewport,
        devicePixelRatio: m.devicePixelRatio,
      },
      app: m.app ? webhookApp(m.app) : null,
      device: m.device ? webhookDevice(m.device) : null,
      selector: m.selector ?? ticket.region?.selector ?? null,
      consoleErrors: m.consoleErrors,
      console: m.console ?? [],
      requests: m.requests ?? [],
      slowInteractions: m.slowInteractions ?? [],
      steps: ticket.steps ?? [],
      crash: ticket.crash ?? null,
      sentry: webhookSentry(ticket),
      links: {
        dashboard: ticket.links.dashboard,
        screenshot: ticket.links.screenshot ?? null,
        crop: ticket.links.crop ?? null,
        audio: ticket.links.audio ?? null,
        video: ticket.links.video ?? null,
      },
    },
  };
}

// Every key always there, null when the SDK left it out.
function webhookApp(app: AppInfo): NonNullable<WebhookIssue["app"]> {
  return { id: app.id, name: app.name ?? null, version: app.version, build: app.build };
}

function webhookDevice(device: DeviceInfo): NonNullable<WebhookIssue["device"]> {
  return {
    model: device.model,
    manufacturer: device.manufacturer ?? null,
    osName: device.osName,
    osVersion: device.osVersion,
    orientation: device.orientation ?? null,
    network: device.network ?? null,
  };
}

function webhookSentry(ticket: Ticket): WebhookSentry | null {
  const sentry = ticket.sentry ?? ticket.metadata.sentry;
  if (!sentry) return null;
  const links = sentryLinks(sentry);
  return {
    eventId: sentry.eventId ?? null,
    replayId: sentry.replayId ?? null,
    traceId: sentry.traceId ?? null,
    org: ticket.sentry?.org ?? null,
    orgId: sentry.orgId ?? null,
    projectId: sentry.projectId ?? null,
    links: { event: links.event ?? null, replay: links.replay ?? null, trace: links.trace ?? null },
    event: ticket.sentry?.event ?? null,
  };
}

/** `issue.status_changed`: the ticket as `webhookPayload` makes it, plus
 *  the change. */
export function issueStatusChangedPayload(
  ticket: Ticket,
  projectId: string,
  change: IssueStatusChange,
  sentAt: Date,
): IssueStatusChangedPayload {
  const { data } = webhookPayload(ticket, projectId, sentAt);
  return { type: "issue.status_changed", timestamp: sentAt.toISOString(), data: { ...data, change } };
}

/** `feature.status_changed`: the feature, plus the change. */
export function featureStatusChangedPayload(
  feature: WebhookFeature,
  change: FeatureStatusChange,
  sentAt: Date,
): FeatureStatusChangedPayload {
  return { type: "feature.status_changed", timestamp: sentAt.toISOString(), data: { ...feature, change } };
}

/** How long a rolled secret keeps signing beside the new one. */
export const SECRET_OVERLAP_MS = 24 * 60 * 60_000;

/** A signing secret and, for a while after a roll, the one it replaced. */
export interface WebhookSecrets {
  secret: string;
  previousSecret?: string;
  /** ISO 8601. */
  previousSecretUntil?: string;
}

/**
 * The secrets after "Roll secret" at `now`: a new one, and the current one
 * kept for `SECRET_OVERLAP_MS` so receivers have a day to switch. A roll
 * during an overlap drops the oldest: only the secret in use now is kept.
 */
export function rollWebhookSecret(current: WebhookSecrets, now: Date): Required<WebhookSecrets> {
  return {
    secret: newWebhookSecret(),
    previousSecret: current.secret,
    previousSecretUntil: new Date(now.getTime() + SECRET_OVERLAP_MS).toISOString(),
  };
}

/** The previous secret while it still signs at `now`; null once its overlap
 *  is over, or when there is none. */
export function previousSecretAt(secrets: WebhookSecrets, now: Date): { secret: string; until: Date } | null {
  if (!secrets.previousSecret || !secrets.previousSecretUntil) return null;
  const until = new Date(secrets.previousSecretUntil);
  return Number.isNaN(until.getTime()) || until <= now ? null : { secret: secrets.previousSecret, until };
}

const SECRET_PREFIX = "whsec_";

/** A new signing secret: `whsec_` and 32 random bytes, base64. */
export function newWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return SECRET_PREFIX + btoa(bin);
}

/** The `webhook-signature` header for one message: `v1,` and the HMAC-SHA256
 *  of "id.timestamp.body" under the secret's key, base64. */
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    fromBase64(secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(`${id}.${timestamp}.${body}`)));
  let bin = "";
  for (const b of mac) bin += String.fromCharCode(b);
  return `v1,${btoa(bin)}`;
}

export type WebhookUrlCheck = { ok: true; url: string } | { ok: false; error: string };

/** A host name's addresses, IPv4 dotted or IPv6 as text. */
export type HostResolver = (hostname: string) => Promise<string[]>;

/** Why a webhook address was refused. */
export const WEBHOOK_NOT_PUBLIC = "The webhook URL has to be a public address, not a local or private one.";

/**
 * `checkWebhookUrl`, then, given a resolver, the same check on every address
 * the host name resolves to. A name that won't resolve passes: the request
 * would fail anyway, and saying so is the receiver's error to show.
 */
export async function checkWebhookAddress(
  raw: string,
  opts: { allowPrivate?: boolean; resolveHost?: HostResolver } = {},
): Promise<WebhookUrlCheck> {
  const checked = checkWebhookUrl(raw, opts);
  if (!checked.ok || opts.allowPrivate || !opts.resolveHost) return checked;
  const host = new URL(checked.url).hostname;
  if (host.startsWith("[") || ipv4(host)) return checked;
  let addresses: string[];
  try {
    addresses = await opts.resolveHost(host);
  } catch {
    return checked;
  }
  return addresses.some(isPrivateAddress) ? { ok: false, error: WEBHOOK_NOT_PUBLIC } : checked;
}

/** Whether a resolved address (IPv4 dotted, or IPv6) is one a webhook mustn't
 *  reach: private, loopback, link-local, metadata and the like. */
export function isPrivateAddress(address: string): boolean {
  return address.includes(":") ? isPrivateIpv6(address.toLowerCase()) : isPrivateIpv4(ipv4(address) ?? [0]);
}

/**
 * Whether reports may be sent to this address. HTTPS on a public host only:
 * not localhost, not a private, loopback, link-local or metadata address, not
 * a bare name like `db` that only resolves inside a network, so a webhook
 * can't be used to reach what sits beside Tellfix. `allowPrivate` lifts all
 * of that (and allows http), for a self-hosted Tellfix sending to n8n on its
 * own network. A name that resolves to a private address is caught by
 * `checkWebhookAddress`, given a resolver.
 */
export function checkWebhookUrl(raw: string, opts: { allowPrivate?: boolean } = {}): WebhookUrlCheck {
  const value = raw.trim();
  if (value.length > WEBHOOK_URL_MAX)
    return { ok: false, error: `The URL is longer than ${WEBHOOK_URL_MAX} characters.` };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: "Enter the webhook's full URL, starting with https://" };
  }
  if (url.protocol !== "https:" && !(opts.allowPrivate && url.protocol === "http:")) {
    return { ok: false, error: "The webhook URL has to start with https://" };
  }
  if (url.username || url.password) {
    return { ok: false, error: "Put no user name or password in the URL." };
  }
  if (!opts.allowPrivate && isPrivateHost(url.hostname)) return { ok: false, error: WEBHOOK_NOT_PUBLIC };
  return { ok: true, url: url.toString() };
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) return isPrivateIpv6(host.slice(1, -1));
  const v4 = ipv4(host);
  if (v4) return isPrivateIpv4(v4);
  if (!host.includes(".")) return true;
  return [".localhost", ".local", ".internal", ".home.arpa", ".lan"].some((end) => `.${host}`.endsWith(end));
}

/** The URL parser has already turned every IPv4 spelling into dotted decimal. */
function ipv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return null;
  const nums = parts.map(Number);
  return nums.every((n) => n <= 255) ? nums : null;
}

function isPrivateIpv4([a = 0, b = 0, c = 0]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIpv6(host: string): boolean {
  const groups = ipv6Groups(host);
  // Not an address we can read: refuse rather than guess.
  if (!groups) return true;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const v4 = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  const zeroTo = (n: number) => groups.slice(0, n).every((g) => g === 0);
  // ::, ::1 and IPv4-compatible ::a.b.c.d; IPv4-mapped ::ffff:a.b.c.d;
  // NAT64 64:ff9b::a.b.c.d; 6to4 2002:aabb:ccdd::. Each holds an IPv4
  // address that is what gets reached.
  if (zeroTo(6)) return g6 === 0 && g7 <= 1 ? true : isPrivateIpv4(v4(g6, g7));
  if (zeroTo(5) && g5 === 0xffff) return isPrivateIpv4(v4(g6, g7));
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPrivateIpv4(v4(g6, g7));
  if (g0 === 0x2002) return isPrivateIpv4(v4(g1, g2));
  // fc00::/7 unique local, fe80::/10 link-local, ff00::/8 multicast.
  return (g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xff00) === 0xff00;
}

/** The eight 16-bit groups of an IPv6 address, `::` expanded and a dotted
 *  IPv4 tail turned into two groups; null when it isn't one. */
function ipv6Groups(host: string): number[] | null {
  let text = host.split("%")[0] ?? "";
  const last = text.slice(text.lastIndexOf(":") + 1);
  if (last.includes(".")) {
    const v4 = ipv4(last);
    if (!v4) return null;
    const [a = 0, b = 0, c = 0, d = 0] = v4;
    text = text.slice(0, -last.length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const part = (h: string | undefined) => (h ? h.split(":") : []);
  const head = part(halves[0]);
  const rest = part(halves[1]);
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"), ...rest];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return all.map((g) => Number.parseInt(g, 16));
}
