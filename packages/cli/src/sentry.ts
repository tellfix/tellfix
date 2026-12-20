import type { IssueSentry, SentryEventSummary } from "@tellfix/shared";

// A report's Sentry side as lines and links, for every place that shows a
// report: the dashboard, `tellfix issue`, the MCP server and the tickets
// destinations get. Like timeline.ts this needs no Node.

/** A Sentry organization slug as Sentry allows them: what comes before
 *  `.sentry.io` in the organization's own address. */
export const SENTRY_ORG_SLUG = /^[a-z0-9](?:[a-z0-9_-]{0,48}[a-z0-9])?$/;

export function isSentryOrgSlug(value: string): boolean {
  return SENTRY_ORG_SLUG.test(value);
}

/** Where the report's Sentry ids open in sentry.io. A link needs the
 *  organization's slug, which a DSN doesn't hold (only its number), so with
 *  no slug known there are none. Nor for a Sentry the customer runs on its own
 *  servers, whose address Tellfix doesn't know. */
export interface SentryLinks {
  event?: string;
  replay?: string;
  trace?: string;
}

export function sentryLinks(sentry: IssueSentry): SentryLinks {
  const issueUrl = safeSentryUrl(sentry.event?.issueUrl);
  const base = sentryBase(sentry);
  const links: SentryLinks = {};
  if (issueUrl) links.event = issueUrl;
  else if (base && sentry.eventId) {
    // Sentry's issue search takes an event id and opens that event.
    const project = sentry.projectId ? `&project=${sentry.projectId}` : "";
    links.event = `${base}/issues/?query=${sentry.eventId}${project}`;
  }
  if (base && sentry.replayId) links.replay = `${base}/replays/${sentry.replayId}/`;
  if (base && sentry.traceId) links.trace = `${base}/performance/trace/${sentry.traceId}/`;
  return links;
}

function sentryBase({ org, host }: IssueSentry): string | undefined {
  if (!org || !isSentryOrgSlug(org)) return undefined;
  // sentry.io's own ingest hosts: o1.ingest.sentry.io, o1.ingest.de.sentry.io.
  if (host && !(host === "sentry.io" || host.endsWith(".sentry.io"))) return undefined;
  return `https://${org}.sentry.io`;
}

/** Only an https link on sentry.io: the event summary comes from Sentry's
 *  API, but nothing from outside becomes a link without being checked. */
function safeSentryUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    return parsed.protocol === "https:" && (host === "sentry.io" || host.endsWith(".sentry.io")) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** One line of a report's Sentry side: a label, the id, and where it opens. */
export interface SentryRow {
  label: "Sentry event" | "Sentry replay" | "Sentry trace";
  id: string;
  url?: string;
}

/** The ids a report carries, each with its link when there is one. */
export function sentryRows(sentry: IssueSentry): SentryRow[] {
  const links = sentryLinks(sentry);
  const rows: SentryRow[] = [];
  if (sentry.eventId) rows.push({ label: "Sentry event", id: sentry.eventId, url: links.event });
  if (sentry.replayId) rows.push({ label: "Sentry replay", id: sentry.replayId, url: links.replay });
  if (sentry.traceId) rows.push({ label: "Sentry trace", id: sentry.traceId, url: links.trace });
  return rows;
}

/** `src/cart.ts:42:7 in loadCart`. */
export function frameLine(frame: SentryEventSummary["frames"][number]): string {
  const at = [frame.file, frame.line, frame.column].filter((p) => p !== undefined).join(":");
  return frame.function ? `${at} in ${frame.function}` : at;
}

/** The event as plain lines, for the CLI and the MCP server: what threw, in
 *  which release and environment, and the app's own frames. */
export function sentryEventLines(event: SentryEventSummary): string[] {
  const lines = [event.title];
  if (event.culprit) lines.push(`at ${event.culprit}`);
  const where = [
    event.release && `release ${event.release}`,
    event.environment && `environment ${event.environment}`,
    event.level && `level ${event.level}`,
  ].filter(Boolean);
  if (where.length > 0) lines.push(where.join(", "));
  for (const frame of event.frames) lines.push(`  ${frameLine(frame)}`);
  return lines;
}

/** A report's Sentry side as indented lines under a "Sentry:" heading, for
 *  `tellfix issue view` and the MCP server: the ids with their links, then
 *  the event when the Team's Sentry connection read it, which is what an
 *  agent needs to find the file and line. Empty without Sentry ids. */
export function sentrySection(issue: { sentry?: IssueSentry; metadata: { sentry?: IssueSentry } }): string[] {
  const sentry = issue.sentry ?? issue.metadata.sentry;
  if (!sentry) return [];
  const rows = sentryRows(sentry).map((row) => [
    row.label.replace("Sentry ", ""),
    row.url ? `${row.id} ${row.url}` : row.id,
  ]);
  const width = Math.max(0, ...rows.map(([label = ""]) => label.length)) + 1;
  const lines = rows.map(([label = "", value]) => `${`${label}:`.padEnd(width)}  ${value}`);
  if (sentry.event) lines.push(...sentryEventLines(sentry.event));
  if (lines.length === 0) return [];
  return ["", "Sentry:", ...lines.map((line) => `  ${line}`)];
}

/** The ids a report's metadata carries plus what the backend knows. */
export function issueSentry(
  metadata: { sentry?: IssueSentry },
  org?: string | null,
  event?: SentryEventSummary | null,
): IssueSentry | undefined {
  const ids = metadata.sentry;
  if (!ids && !event) return undefined;
  return { ...ids, ...(org && { org }), ...(event && { event }) };
}
