import type { Deps } from "../deps.ts";
import { webhookFailingEmail } from "../email/templates/webhook-failing.ts";
import type { ConnectionRecord, DestinationRecord } from "../store/types.ts";
import { DEFAULT_WEBHOOK_AUTO_PAUSE_AFTER, type WebhookReportOutcome } from "../store/webhook-health.ts";
import { openEndpoint } from "./webhook.ts";

/**
 * Count an event's final outcome at a webhook (sent, or failed for good: a
 * report after the retry schedule, a status event after its one send), which
 * pauses the endpoint after WEBHOOK_AUTO_PAUSE_AFTER failures in a row of any
 * event (store/webhook-health.ts). On a failure, email the Team's owners and
 * admins: at most once a day per endpoint, and always when this failure
 * paused it. True when the endpoint isn't sending any more: paused by this
 * call, by another at the same time or by a person, or removed. Never throws.
 */
export async function noteWebhookReport(
  deps: Deps,
  dest: DestinationRecord,
  conn: ConnectionRecord,
  outcome: WebhookReportOutcome,
  now: Date,
): Promise<boolean> {
  const integrations = deps.store.integrations;
  if (!integrations || dest.provider !== "webhook") return false;
  let stopped = false;
  try {
    const pauseAfter = deps.integrations.webhook?.autoPauseAfter ?? DEFAULT_WEBHOOK_AUTO_PAUSE_AFTER;
    const health = await integrations.recordWebhookOutcome(dest.id, outcome, { pauseAfter, now });
    stopped = !health || !health.enabled;
    if (!health || outcome.ok) return stopped;
    if (health.paused) {
      console.warn(
        `[integrations] paused webhook ${dest.id} of project ${dest.projectId} after ${health.failureStreak} failed deliveries in a row`,
      );
    }
    // A pause is always told; the stamp then also holds back the daily email.
    const claimed = await integrations.claimFailureAlert(dest.id, now);
    if (claimed || health.paused) {
      await emailAdmins(deps, dest, conn, {
        failures: health.failureStreak,
        lastError: outcome.error,
        paused: health.paused,
      });
    }
  } catch (err) {
    console.error(`[integrations] could not count the outcome of webhook ${dest.id}:`, err);
  }
  return stopped;
}

async function emailAdmins(
  deps: Deps,
  dest: DestinationRecord,
  conn: ConnectionRecord,
  failure: { failures: number; lastError: string; paused: boolean },
): Promise<void> {
  const { store, options, emailer } = deps;
  const project = await store.projects.get(dest.projectId);
  if (!project) return;
  // A store without Teams has nobody to tell.
  const members = store.teams ? await store.teams.members(project.teamId) : [];
  const to = [...new Set(members.filter((m) => m.role === "owner" || m.role === "admin").map((m) => m.email))];
  if (to.length === 0) return;
  const rendered = webhookFailingEmail({
    projectName: project.name,
    host: await endpointHost(deps, conn),
    ...failure,
    settingsUrl: `${options.dashboardOrigin}/projects/${project.id}/settings`,
  });
  for (const address of to) {
    try {
      await emailer.send({ to: address, ...rendered, ...(options.replyTo ? { replyTo: options.replyTo } : {}) });
    } catch (err) {
      console.error(`[integrations] could not email ${address} that webhook ${dest.id} is failing:`, err);
    }
  }
}

/** The endpoint URL's host, else the connection's label (which starts with it). */
async function endpointHost(deps: Deps, conn: ConnectionRecord): Promise<string> {
  const key = deps.integrations.webhook?.encryptionKey;
  if (key) {
    try {
      return new URL((await openEndpoint(key, conn)).url).host;
    } catch {
      // falls through to the label
    }
  }
  return conn.label.split("/")[0] ?? conn.label;
}
