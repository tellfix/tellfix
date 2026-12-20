import {
  featureStatusChangedPayload,
  issueStatusChangedPayload,
  webhookEvents,
  webhookPayload,
  type WebhookActor,
  type WebhookEventType,
  type WebhookMessage,
} from "@tellfix/integrations";
import type { Feature, FeatureStatus, IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { publicFileUrl } from "../lib/public-files.ts";
import { toTicket } from "../lib/serialize.ts";
import { readStored } from "../storage/types.ts";
import type { ConnectionRecord, DestinationRecord, IssueRecord } from "../store/types.ts";
import { sendWebhookMessage, testTicket } from "./dispatch.ts";
import { noteWebhookReport } from "./webhook-health.ts";

// Webhook events other than a new report: a report's status changing, and a
// feature on the board changing status. Each goes to the project's webhooks
// that picked it, paused ones aside, whether or not the report itself was
// ever sent there (one added later still hears that it was resolved). Each
// event has one message id, `msg_<eventId>`, the same at every endpoint.
//
// They are sent once, with the in-place retry every webhook request gets
// (a network error, a 429 or a 5xx is tried again after a second), and not
// stored: a failure is logged. Scheduled retries are deliveries' (#327).
// That one send is final, so it counts toward the endpoint's failures in a
// row like a report's last attempt (#419, `noteWebhookReport`): a failure
// adds one, a success starts over, and enough in a row pause the endpoint.
// A send still queued for an endpoint that is paused by then (by this call's
// failures, another's, or a person) is dropped.

/** Who made a change, as the caller knows it. */
type ChangeActor =
  | { type: "user"; id: string | null }
  | { type: "github" }
  | { type: "azure-devops" }
  | { type: "linear" }
  | { type: "shortcut" }
  | { type: "gitlab" }
  | { type: "jira" }
  | { type: "clickup" }
  | { type: "trello" }
  | { type: "asana" }
  | { type: "notion" }
  | { type: "zendesk" }
  | { type: "intercom" }
  | { type: "monday" }
  | { type: "basecamp" }
  | { type: "wrike" }
  | { type: "teamwork" };

/** A report's status as it was, and the report after the change. */
export interface IssueStatusMove {
  from: IssueStatus;
  issue: IssueRecord;
}

/** At most this many requests at once: Workers lets a request have six
 *  connections open, and a bulk change can make hundreds of events. */
export const CONCURRENCY = 6;

/** No send starts later than this after the change. Workers keeps work
 *  going for about 30 seconds after the response, and one send can take 17
 *  (8 s, a second, 8 s again), so one started by then still finishes. What
 *  hasn't started is logged as not sent. */
export const START_WITHIN_MS = 12_000;

type WebhookTarget = { destination: DestinationRecord & { provider: "webhook" }; connection: ConnectionRecord };

/** After a triage change: `issue.status_changed` for each report whose
 *  status moved, to every webhook of its project that takes it. One event
 *  per report, so a bulk change of ten sends ten. Never throws. */
export async function sendIssueStatusEvents(
  deps: Deps,
  moves: readonly IssueStatusMove[],
  actor: ChangeActor,
): Promise<void> {
  try {
    const moved = moves.filter((m) => m.from !== m.issue.status);
    if (moved.length === 0 || !deps.store.integrations) return;
    const byProject = new Map<string, WebhookTarget[]>();
    for (const projectId of new Set(moved.map((m) => m.issue.projectId))) {
      byProject.set(projectId, await webhookTargets(deps, projectId, "issue.status_changed"));
    }
    if ([...byProject.values()].every((t) => t.length === 0)) return;
    const who = await resolveActor(deps, actor);
    const now = new Date();
    const paused = new Set<string>();
    const sends: Array<() => Promise<void>> = [];
    for (const { from, issue } of moved) {
      const targets = byProject.get(issue.projectId) ?? [];
      if (targets.length === 0) continue;
      const ticket = toTicket(issue, {
        dashboardOrigin: deps.options.dashboardOrigin,
        fileUrl: (key) => publicFileUrl(deps.options, key),
        loadFile: (key) => readStored(deps.storage, key),
      });
      const change = {
        from,
        to: issue.status,
        closeReason: issue.status === "closed" ? issue.closeReason : null,
        actor: who,
      };
      const id = `msg_${crypto.randomUUID()}`;
      for (const target of targets) {
        const message = issueStatusChangedPayload(ticket, issue.projectId, change, now);
        sends.push(() => send(deps, target, id, message, `issue ${issue.id}`, paused));
      }
    }
    const skipped = await pool(sends, CONCURRENCY, Date.now() + START_WITHIN_MS);
    if (skipped > 0) {
      console.error(
        `[integrations] ${skipped} issue.status_changed webhooks were not sent: out of time after the change`,
      );
    }
  } catch (err) {
    console.error("[integrations] could not send issue.status_changed webhooks:", err);
  }
}

/** After a feature's status changed: `feature.status_changed` to every
 *  webhook of its project that takes it. Never throws. */
export async function sendFeatureStatusEvent(
  deps: Deps,
  from: FeatureStatus,
  feature: Feature,
  actor: ChangeActor,
): Promise<void> {
  try {
    if (from === feature.status || !deps.store.integrations) return;
    const targets = await webhookTargets(deps, feature.projectId, "feature.status_changed");
    if (targets.length === 0) return;
    const message = featureStatusChangedPayload(
      {
        id: feature.id,
        projectId: feature.projectId,
        title: feature.title,
        description: feature.description ?? null,
        status: feature.status,
        requestCount: feature.requestCount,
        createdAt: feature.createdAt,
        updatedAt: feature.updatedAt,
        links: { dashboard: `${deps.options.dashboardOrigin}/projects/${feature.projectId}/features/${feature.id}` },
      },
      { from, to: feature.status, actor: await resolveActor(deps, actor) },
      new Date(),
    );
    const id = `msg_${crypto.randomUUID()}`;
    const paused = new Set<string>();
    // At most five: one round, never out of time.
    await pool(
      targets.map((target) => () => send(deps, target, id, message, `feature ${feature.id}`, paused)),
      CONCURRENCY,
      Number.POSITIVE_INFINITY,
    );
  } catch (err) {
    console.error("[integrations] could not send feature.status_changed webhooks:", err);
  }
}

/**
 * What "Send a test report" sends a webhook: the first event it picked, made
 * up, so an automation learns the fields of what it will actually get. A
 * report's says `"test": true`; a feature's has the id `test`. The message
 * id is new every time.
 */
export async function testWebhookMessage(
  deps: Deps,
  dest: DestinationRecord & { provider: "webhook" },
  project: { id: string; name: string },
  actorId: string | null,
): Promise<{ id: string; message: WebhookMessage }> {
  const id = `msg_test_${crypto.randomUUID()}`;
  const now = new Date();
  const [first = "issue.created"] = webhookEvents(dest.config);
  const actor = () => resolveActor(deps, { type: "user", id: actorId });
  const ticket = testTicket(deps.options.dashboardOrigin, project);
  switch (first) {
    case "issue.created":
      return { id, message: webhookPayload(ticket, project.id, now) };
    case "issue.status_changed":
      return {
        id,
        message: issueStatusChangedPayload(
          ticket,
          project.id,
          { from: "new", to: "resolved", closeReason: null, actor: await actor() },
          now,
        ),
      };
    case "feature.status_changed":
      return {
        id,
        message: featureStatusChangedPayload(
          {
            id: "test",
            projectId: project.id,
            title: "Test feature from Tellfix",
            description: `This is how feature status changes from ${project.name} will arrive. It's safe to ignore.`,
            status: "planned",
            requestCount: 0,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
            links: { dashboard: `${deps.options.dashboardOrigin}/projects/${project.id}/features` },
          },
          { from: "under_review", to: "planned", actor: await actor() },
          now,
        ),
      };
  }
}

/** The project's webhooks that are sending (not paused) and picked `event`. */
async function webhookTargets(deps: Deps, projectId: string, event: WebhookEventType): Promise<WebhookTarget[]> {
  if (!deps.integrations.configured("webhook")) return [];
  const targets = (await deps.store.integrations?.deliveryTargets(projectId, { includePaused: false })) ?? [];
  return targets.filter(
    (t): t is WebhookTarget =>
      t.destination.provider === "webhook" && webhookEvents(t.destination.config).includes(event),
  );
}

/** Send one event to one endpoint and count the outcome. `paused` holds the
 *  endpoints found paused since this round started: what is still queued for
 *  them isn't sent. */
async function send(
  deps: Deps,
  target: WebhookTarget,
  id: string,
  message: WebhookMessage,
  about: string,
  paused: Set<string>,
) {
  const { destination, connection } = target;
  if (paused.has(destination.id)) return;
  const result = await sendWebhookMessage(deps, destination, connection, id, message);
  if (!result.ok) {
    console.error(
      `[integrations] ${message.type} webhook ${id} for ${about} to ${connection.label} failed: ${result.error}`,
    );
  }
  const outcome = result.ok ? ({ ok: true } as const) : ({ ok: false, error: result.error } as const);
  if (await noteWebhookReport(deps, destination, connection, outcome, new Date())) paused.add(destination.id);
}

/** A member's name (or email, as the activity log shows them); a tracker's
 *  own. Null for an Account that is gone. */
async function resolveActor(deps: Deps, actor: ChangeActor): Promise<WebhookActor> {
  if (actor.type === "github") return { type: "github", id: null, name: "GitHub" };
  if (actor.type === "azure-devops") return { type: "azure-devops", id: null, name: "Azure DevOps" };
  if (actor.type === "linear") return { type: "linear", id: null, name: "Linear" };
  if (actor.type === "shortcut") return { type: "shortcut", id: null, name: "Shortcut" };
  if (actor.type === "gitlab") return { type: "gitlab", id: null, name: "GitLab" };
  if (actor.type === "jira") return { type: "jira", id: null, name: "Jira" };
  if (actor.type === "clickup") return { type: "clickup", id: null, name: "ClickUp" };
  if (actor.type === "trello") return { type: "trello", id: null, name: "Trello" };
  if (actor.type === "asana") return { type: "asana", id: null, name: "Asana" };
  if (actor.type === "zendesk") return { type: "zendesk", id: null, name: "Zendesk" };
  if (actor.type === "intercom") return { type: "intercom", id: null, name: "Intercom" };
  if (actor.type === "notion") return { type: "notion", id: null, name: "Notion" };
  if (actor.type === "monday") return { type: "monday", id: null, name: "Monday.com" };
  if (actor.type === "basecamp") return { type: "basecamp", id: null, name: "Basecamp" };
  if (actor.type === "wrike") return { type: "wrike", id: null, name: "Wrike" };
  if (actor.type === "teamwork") return { type: "teamwork", id: null, name: "Teamwork" };
  if (!actor.id) return { type: "user", id: null, name: null };
  try {
    const user = await deps.store.auth?.adapter().getUser?.(actor.id);
    return { type: "user", id: actor.id, name: user?.name ?? user?.email ?? null };
  } catch {
    return { type: "user", id: actor.id, name: null };
  }
}

/** Runs `tasks`, at most `limit` at a time, starting none after `deadline`
 *  (epoch ms). Each handles its own errors. Returns how many never started. */
export async function pool(
  tasks: ReadonlyArray<() => Promise<void>>,
  limit: number,
  deadline: number,
): Promise<number> {
  const queue = [...tasks];
  const worker = async () => {
    while (queue.length > 0 && Date.now() < deadline) await queue.shift()?.();
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return queue.length;
}
