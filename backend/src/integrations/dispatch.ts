import {
  AsanaApiError,
  type DeliveryResult,
  GitlabApiError,
  JiraApiError,
  LinearApiError,
  BasecampApiError,
  TeamworkApiError,
  WrikeApiError,
  MondayApiError,
  NotionApiError,
  TrelloApiError,
  type Ticket,
  type WebhookMessage,
  webhookEvents,
} from "@tellfix/integrations";
import type { IntegrationProvider } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { eventSteps } from "../lib/app-steps.ts";
import { publicFileUrl } from "../lib/public-files.ts";
import { toTicket } from "../lib/serialize.ts";
import { readStored } from "../storage/types.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import { nextAttemptAt } from "../store/delivery-rules.ts";
import type { ConnectionRecord, DeliveryRecord, DestinationRecord } from "../store/types.ts";
import { markConnectionRejected, PROVIDER_NAME, reportUnreadableToken, unreadableToken } from "./tokens.ts";
import type { ReporterEmails } from "./intercom.ts";
import { noteWebhookReport } from "./webhook-health.ts";

/**
 * Send one issue to its project's destinations and record each outcome. Never
 * throws: a store that fails is logged, and the destinations it failed for are
 * left out of the result. Sends nothing when the store has no integrations
 * module. Idempotent per (issue, destination) unless `force` (retry / manual
 * send, which also reaches paused destinations); even then a destination the
 * issue was already sent to, or is being sent to right now, is skipped
 * (`claimDelivery`). `provider` limits it to that one, and `destinationId`
 * to one destination (one webhook of several). A webhook that didn't pick
 * `issue.created` is never sent the report. `scheduled` is the retry job
 * (integrations/retry.ts): it only tries deliveries that are due, never
 * paused destinations, and never starts a new one. A failure that may pass
 * is put on the retry schedule (`nextAttemptAt`). A webhook's final outcomes
 * are counted (`noteWebhookReport`): enough failures in a row pause it.
 * Returns the deliveries this call attempted.
 */
export async function deliverIssue(
  deps: Deps,
  issueId: string,
  opts: {
    force?: boolean;
    scheduled?: boolean;
    provider?: IntegrationProvider;
    destinationId?: string;
    /** Optional rule-resolved destination allowlist for automatic delivery.
     *  An empty array suppresses automatic delivery; ignored when `force` is true. */
    allowedDestinationIds?: readonly string[];
    now?: () => Date;
  } = {},
): Promise<DeliveryRecord[]> {
  const { store, storage, options } = deps;
  const integrations = store.integrations;
  if (!integrations) return [];
  const scheduled = opts.scheduled ?? false;
  const force = !scheduled && (opts.force ?? false);
  const now = opts.now ?? (() => new Date());

  let targets: Array<{ destination: DestinationRecord; connection: ConnectionRecord }>;
  let ticket: Ticket;
  let project: ReporterEmails | null;
  try {
    const issue = await store.issues.get(issueId);
    if (!issue) return [];
    const allowed = !force && opts.allowedDestinationIds !== undefined ? new Set(opts.allowedDestinationIds) : null;
    if (allowed && allowed.size === 0) return [];
    targets = (await integrations.deliveryTargets(issue.projectId, { includePaused: force })).filter(
      ({ destination: d }) =>
        (!opts.provider || d.provider === opts.provider) &&
        (!opts.destinationId || d.id === opts.destinationId) &&
        (!allowed || allowed.has(d.id)) &&
        takesNewReports(d),
    );
    if (targets.length === 0) return [];
    const { eventsKey } = issue;
    const steps = eventsKey ? await eventSteps(() => readStored(storage, eventsKey), issue.crash) : null;
    const found = await store.projects.get(issue.projectId);
    project = found ?? null;
    let assigneeName: string | undefined;
    if (issue.assigneeId && found && store.teams) {
      const members = await store.teams.members(found.teamId);
      const assignee = members.find((m) => m.userId === issue.assigneeId);
      const name = assignee?.name?.trim();
      if (name) assigneeName = name;
    }
    ticket = toTicket(
      issue,
      {
        dashboardOrigin: options.dashboardOrigin,
        fileUrl: (key) => publicFileUrl(options, key),
        loadFile: (key) => readStored(storage, key),
        ...(steps && { steps }),
        ...(assigneeName && { assigneeName }),
      },
      found?.sentryOrg,
    );
  } catch (err) {
    console.error(`[integrations] could not look up where to deliver issue ${issueId}:`, err);
    return [];
  }

  const deliverTo = async ({ destination: dest, connection: conn }: (typeof targets)[number]) => {
    try {
      const row = await integrations.claimDelivery({
        issueId,
        destinationId: dest.id,
        provider: dest.provider,
        retry: force,
        ...(scheduled && { scheduled }),
        now: now(),
      });
      if (!row) return null;

      const result = await sendTicket(deps, dest, conn, ticket, project);
      const retryAt = result.ok ? null : nextAttemptAt(row.autoAttempts, result, now());
      if (!result.ok) {
        const next = retryAt ? `; trying again at ${retryAt.toISOString()}` : "";
        console.error(`[integrations] ${dest.provider} delivery failed for issue ${issueId}: ${result.error}${next}`);
      }
      const updated = await integrations.finishDelivery(
        row,
        result.ok
          ? { ok: true, externalId: result.externalId, url: result.url }
          : { ok: false, error: result.error, retryAt },
      );
      // A webhook counts each report's final outcome: sent, or failed with no
      // step of the schedule left. Enough failures in a row pause it, and
      // its Team's admins hear about them (webhook-health.ts).
      if (updated && dest.provider === "webhook" && (result.ok || !retryAt)) {
        await noteWebhookReport(deps, dest, conn, result.ok ? { ok: true } : { ok: false, error: result.error }, now());
      }
      if (!updated) {
        // Only after the lease ran out and another attempt claimed it.
        console.warn(
          `[integrations] ${dest.provider} delivery of issue ${issueId} was claimed again before it finished; ` +
            `its outcome (${result.ok ? `sent as ${result.url ?? result.externalId}` : result.error}) was not recorded`,
        );
      }
      return updated;
    } catch (err) {
      // A claimed delivery stays pending until its lease runs out, then a
      // retry can claim it (store/delivery-rules.ts).
      console.error(`[integrations] could not record the ${dest.provider} delivery of issue ${issueId}:`, err);
      return null;
    }
  };

  const out: DeliveryRecord[] = [];
  // Trackers first, one at a time. Webhooks after, all at once: a project
  // can have several, and a receiver that is slow to answer must not use up
  // the time the host allows after the response, for the trackers or for
  // the other webhooks.
  for (const target of targets) {
    if (target.destination.provider === "webhook") continue;
    const row = await deliverTo(target);
    if (row) out.push(row);
  }
  const hooks = await Promise.all(targets.filter((t) => t.destination.provider === "webhook").map(deliverTo));
  for (const row of hooks) if (row) out.push(row);
  return out;
}

/** Whether a destination is sent new reports: every tracker, and a webhook
 *  that picked `issue.created` (or never picked, as before there was a choice). */
export function takesNewReports(dest: DestinationRecord): boolean {
  return dest.provider !== "webhook" || webhookEvents(dest.config).includes("issue.created");
}

/**
 * What a pasted URL's receiver answers when the URL is gone for good, and
 * what to tell the admin then. A webhook: 410 (as Make does for a webhook not
 * connected to any scenario for 5 days). Discord: 404 for a deleted webhook,
 * 401 for one whose token was reset. Teams: 404 or 410 for a workflow that
 * was deleted or turned off, or went with the person who made it.
 */
const GONE: Partial<Record<IntegrationProvider, { statuses: number[]; error: string }>> = {
  webhook: {
    statuses: [410],
    error: "The webhook's URL is gone (it answered HTTP 410). Add its new URL in Settings.",
  },
  teams: {
    statuses: [404, 410],
    error: "The Teams workflow is gone: it was deleted or turned off. Add a new Workflows URL in Settings.",
  },
  discord: {
    statuses: [401, 404],
    error: "The Discord webhook is gone: it was deleted or its URL was reset. Add its new URL in Settings.",
  },
};

/**
 * One ticket to one destination. Never throws. A connection whose credentials
 * were rejected isn't called until someone connects it again; a rejection now
 * (a revoked or expired token) marks it so, unless the connection has been
 * given new credentials since. A token that can't be opened fails the
 * delivery but marks nothing: it is most likely the deployment's encryption
 * key, and putting the right key back must be enough. GitHub App installs
 * mint their own tokens, so a 401 there is ours to fix, not the Customer's.
 * A pasted URL (a webhook, Teams, Discord) has no token to reject: its
 * receiver saying the URL is gone (`GONE`) stops it the same way, until
 * someone adds the new URL.
 */
export function sendTicket(
  deps: Deps,
  dest: DestinationRecord,
  conn: ConnectionRecord,
  ticket: Ticket,
  /** The destination's project, for its reporter-email opt-in (Intercom). */
  project: ReporterEmails | null,
): Promise<DeliveryResult> {
  return sendThrough(deps, dest, conn, async () => {
    const store = deps.store.integrations;
    if (!store) throw new Error("Integrations are not available on this deployment");
    const { destination, credentials } = await deps.integrations.destinationFor(dest, conn, store, project);
    return { credentials, send: () => destination.deliver(ticket) };
  });
}

/** One event other than a new report to one webhook, as `sendTicket` sends
 *  a report: not while its URL is gone, and a 410 stops it. */
export function sendWebhookMessage(
  deps: Deps,
  dest: DestinationRecord & { provider: "webhook" },
  conn: ConnectionRecord,
  messageId: string,
  message: WebhookMessage,
): Promise<DeliveryResult> {
  return sendThrough(deps, dest, conn, async () => {
    const webhook = await deps.integrations.webhookFor(dest, conn);
    return { credentials: conn.credentials, send: () => webhook.send(messageId, message) };
  });
}

async function sendThrough(
  deps: Deps,
  dest: DestinationRecord,
  conn: ConnectionRecord,
  prepare: () => Promise<{ credentials: ConnectionRecord["credentials"]; send: () => Promise<DeliveryResult> }>,
): Promise<DeliveryResult> {
  const name = PROVIDER_NAME[dest.provider];
  const gone = GONE[dest.provider];
  const reconnect = gone?.error ?? `${name} rejected the token. Connect ${name} again in Settings.`;
  const stopStatuses = gone?.statuses ?? [401];
  if (conn.status === "needs_reauth") return { ok: false, status: stopStatuses[0], error: reconnect };

  // A refused refresh rejects the original credentials. After preparation,
  // a rejection applies to the token actually sent.
  let credentials = conn.credentials;
  let result: DeliveryResult;
  try {
    const prepared = await prepare();
    credentials = prepared.credentials;
    result = await prepared.send();
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(conn, err);
      return { ok: false, error: unreadableToken(conn.provider) };
    }
    // A refused refresh token or a Teamwork site this server won't send
    // a token to counts as a rejected token too.
    const status =
      err instanceof LinearApiError ||
      err instanceof GitlabApiError ||
      err instanceof JiraApiError ||
      err instanceof TrelloApiError ||
      err instanceof AsanaApiError ||
      err instanceof NotionApiError ||
      err instanceof MondayApiError ||
      err instanceof BasecampApiError ||
      err instanceof WrikeApiError ||
      err instanceof TeamworkApiError
        ? err.status
        : undefined;
    result = {
      ok: false,
      ...(status !== undefined && { status }),
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (result.ok || result.status === undefined || !stopStatuses.includes(result.status) || conn.auth === "app") {
    return result;
  }
  await markConnectionRejected(deps.store.integrations, conn, credentials);
  return { ok: false, status: result.status, error: reconnect };
}

/** What "Send a test report" sends: a made-up report, so the Customer sees
 *  what a real one will look like where it lands. */
export function testTicket(dashboardOrigin: string, project: { id: string; name: string }): Ticket {
  const settings = `${dashboardOrigin}/projects/${project.id}/settings`;
  return {
    id: "test",
    test: true,
    createdAt: new Date().toISOString(),
    text: `Test report from Tellfix\n\nThis is how reports from ${project.name} will arrive. It's safe to close.`,
    metadata: {
      url: settings,
      title: `${project.name} settings`,
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 1,
      userAgent: "Tellfix test report",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
      identity: { name: "Tellfix" },
    },
    links: { dashboard: settings },
  };
}
