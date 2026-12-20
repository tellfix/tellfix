import type { Identity, SentryContext } from "@tellfix/shared";

// The page's Sentry ids, read through the Sentry browser SDK's public API so a
// report can link to the error, replay and trace Sentry recorded. Only ids are
// read, never an event's contents, and never the SDK's internal carrier
// (`window.__SENTRY__`), whose layout changes between SDK versions.

/** The parts of the Sentry browser SDK (`@sentry/browser`, `@sentry/react`,
 *  the Loader Script's `window.Sentry`...) Tellfix calls. All optional: an
 *  older SDK lacks some, and each one missing just leaves its id out. */
export interface SentrySdk {
  lastEventId?(): string | undefined;
  getReplay?(): { getReplayId?(): string | undefined } | undefined;
  getTraceData?(): Record<string, string | undefined> | undefined;
  getClient?():
    | {
        getDsn?(): { host?: string; projectId?: string } | undefined;
        getOptions?(): { dsn?: string } | undefined;
      }
    | undefined;
  captureFeedback?(feedback: SentryFeedback): unknown;
}

/** What `Sentry.captureFeedback()` takes, as far as Tellfix fills it in. */
export interface SentryFeedback {
  message: string;
  name?: string;
  email?: string;
  url?: string;
  source?: string;
  associatedEventId?: string;
  tags?: Record<string, string>;
}

/** Ids passed by hand, for a Sentry SDK Tellfix can't call (another
 *  platform, a wrapper) or a host that picks the event itself. Ids are 32 hex
 *  characters; dashes and capitals are fine. `dsn` is the project's Sentry DSN,
 *  which says which organization and project the ids belong to. */
export interface SentryIds {
  eventId?: string;
  replayId?: string;
  traceId?: string;
  dsn?: string;
}

/** Where a report's Sentry ids come from: the SDK itself, or ids passed by
 *  hand. `true` reads `window.Sentry` when the page has one (the default);
 *  `false` reads nothing. */
export type SentrySource = SentrySdk | SentryIds | boolean;

const HEX32 = /^[0-9a-f]{32}$/;

/** A Sentry id as stored: 32 lower-case hex characters, without the dashes of
 *  its UUID form. Anything else is dropped, so a stray value can't sink the
 *  report at the server's validation. */
export function sentryId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.replace(/-/g, "").toLowerCase();
  return HEX32.test(id) ? id : undefined;
}

/** The organization id, project id and host a Sentry DSN names, e.g.
 *  `https://key@o123.ingest.us.sentry.io/456`. */
export function parseDsn(dsn: string): Pick<SentryContext, "orgId" | "projectId" | "host"> {
  try {
    const url = new URL(dsn);
    return dsnParts(url.hostname, url.pathname.split("/").findLast(Boolean));
  } catch {
    return {};
  }
}

function dsnParts(host: string | undefined, projectId: string | undefined) {
  const out: Pick<SentryContext, "orgId" | "projectId" | "host"> = {};
  const cleanHost = host?.toLowerCase();
  if (cleanHost && /^[a-z0-9.-]{1,253}$/.test(cleanHost)) {
    out.host = cleanHost;
    const org = /^o(\d{1,20})\.ingest\./.exec(cleanHost)?.[1];
    if (org) out.orgId = org;
  }
  if (projectId && /^\d{1,20}$/.test(projectId)) out.projectId = projectId;
  return out;
}

function isSdk(source: object): source is SentrySdk {
  const s = source as Record<string, unknown>;
  return typeof s.lastEventId === "function" || typeof s.getClient === "function";
}

/** `window.Sentry`, when the page put a Sentry SDK there (the Loader Script
 *  and the CDN bundles do). */
function pageSentry(): SentrySdk | undefined {
  if (typeof window === "undefined") return undefined;
  const candidate: unknown = Reflect.get(window, "Sentry");
  return candidate && typeof candidate === "object" && isSdk(candidate) ? candidate : undefined;
}

/** The SDK `source` stands for, if any: itself, or `window.Sentry` for `true`. */
export function sentrySdk(source: SentrySource): SentrySdk | undefined {
  if (source === true) return pageSentry();
  if (source === false || !isSdk(source)) return undefined;
  return source;
}

/** Calls `read`, treating a throw as nothing: the host's SDK must never break
 *  a report. */
function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** The page's Sentry ids now, or undefined when there are none to read. */
export function readSentry(source: SentrySource): SentryContext | undefined {
  if (source === false) return undefined;
  const sdk = sentrySdk(source);
  let found: SentryContext;
  if (sdk) {
    const client = attempt(() => sdk.getClient?.());
    const dsn = attempt(() => client?.getDsn?.());
    const dsnString = dsn ? undefined : attempt(() => client?.getOptions?.()?.dsn);
    const traceHeader = attempt(() => sdk.getTraceData?.()?.["sentry-trace"]);
    found = {
      eventId: sentryId(attempt(() => sdk.lastEventId?.())),
      replayId: sentryId(attempt(() => sdk.getReplay?.()?.getReplayId?.())),
      // `sentry-trace` is `<trace id>-<span id>[-<sampled>]`.
      traceId: sentryId(typeof traceHeader === "string" ? traceHeader.split("-")[0] : undefined),
      ...(dsn
        ? dsnParts(stringOrUndefined(dsn.host), stringOrUndefined(dsn.projectId))
        : typeof dsnString === "string"
          ? parseDsn(dsnString)
          : {}),
    };
  } else if (typeof source === "object") {
    const ids = source as SentryIds;
    found = {
      eventId: sentryId(ids.eventId),
      replayId: sentryId(ids.replayId),
      traceId: sentryId(ids.traceId),
      ...(typeof ids.dsn === "string" ? parseDsn(ids.dsn) : {}),
    };
  } else {
    return undefined;
  }
  const out = Object.fromEntries(
    Object.entries(found).filter(([, v]) => v !== undefined),
  ) as SentryContext;
  // Where the ids would point, with no id, says nothing about this report.
  return out.eventId || out.replayId || out.traceId ? out : undefined;
}

function stringOrUndefined(v: unknown): string | undefined {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined;
}

/** Files the report in Sentry's own User Feedback too, beside the error it
 *  points at, through the page's SDK. Only with the host's say-so
 *  (`sentryFeedback: true`): it sends the user's words to Sentry. Does nothing
 *  without words to send or an SDK that has `captureFeedback`. */
export function sendSentryFeedback(
  source: SentrySource,
  report: { text?: string; metadata: { url: string; identity?: Identity; sentry?: SentryContext } },
  reportId: string | undefined,
): void {
  const sdk = sentrySdk(source);
  const message = report.text?.trim();
  if (!sdk?.captureFeedback || !message) return;
  const { identity, sentry, url } = report.metadata;
  const feedback: SentryFeedback = {
    message,
    url,
    source: "tellfix",
    ...(identity?.name && { name: identity.name }),
    ...(identity?.email && { email: identity.email }),
    ...(sentry?.eventId && { associatedEventId: sentry.eventId }),
    ...(reportId && { tags: { tellfix_report: reportId } }),
  };
  attempt(() => sdk.captureFeedback?.(feedback));
}
