import type { IntegrationProvider, IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { deliveriesForIssues } from "../lib/collaboration.ts";
import type { DeliveryRecord, IssueRecord } from "../store/types.ts";
import { asanaSync } from "./asana-sync.ts";
import { intercomSync } from "./intercom-sync.ts";
import { zendeskSync } from "./zendesk-sync.ts";
import { azureDevopsSync } from "./azure-devops-sync.ts";
import { clickupSync } from "./clickup-sync.ts";
import { githubSync } from "./github-sync.ts";
import { gitlabSync } from "./gitlab-sync.ts";
import { jiraSync } from "./jira-sync.ts";
import { linearSync } from "./linear-sync.ts";
import { notionSync } from "./notion-sync.ts";
import { mondaySync } from "./monday-sync.ts";
import { basecampSync } from "./basecamp-sync.ts";
import { wrikeSync } from "./wrike-sync.ts";
import { teamworkSync } from "./teamwork-sync.ts";
import { shortcutSync } from "./shortcut-sync.ts";
import { trelloSync } from "./trello-sync.ts";
import { isDone, pushDeliveryStatus, syncing, type StatusSync, type SyncTarget } from "./status-sync.ts";
import { CONCURRENCY, pool, START_WITHIN_MS, type IssueStatusMove } from "./webhook-events.ts";

/** Every tracker with two-way status sync (status-sync.ts). */
const SYNCS: readonly StatusSync[] = [
  githubSync,
  azureDevopsSync,
  linearSync,
  shortcutSync,
  gitlabSync,
  jiraSync,
  clickupSync,
  trelloSync,
  asanaSync,
  zendeskSync,
  intercomSync,
  notionSync,
  mondaySync,
  basecampSync,
  wrikeSync,
  teamworkSync,
];

export interface PushStatusEverywhereOptions {
  /** The issue route also needs these deliveries to build its response. */
  deliveriesByIssue?: ReturnType<typeof deliveriesForIssues>;
}

/**
 * After a triage change: move what `issue` was sent as in every tracker
 * that syncs, except `except`, the one a pulled change came from (it is
 * already there). A report sent to GitHub, Linear, Shortcut, GitLab, Jira, ClickUp, Trello, Asana,
 * Notion, Zendesk, Intercom, Monday.com, Basecamp, Wrike and Teamwork stays in step with all of them, whichever side moves.
 *
 * Only a status that crossed between to do and done is sent, and a delivery
 * whose destination is gone or has sync off is skipped. The deliveries and
 * their destinations are read once for all of the trackers. Never throws: a
 * failure is logged, and one tracker's doesn't stop the others.
 */
export async function pushStatusEverywhere(
  deps: Deps,
  before: IssueStatus,
  issue: IssueRecord,
  except?: IntegrationProvider,
  opts: PushStatusEverywhereOptions = {},
): Promise<void> {
  try {
    const integrations = deps.store.integrations;
    if (!integrations) return;
    if (isDone(before) === isDone(issue.status)) return;
    const active = SYNCS.filter((s) => s.provider !== except && s.available(deps));
    if (active.length === 0) return;

    const allDeliveries = opts.deliveriesByIssue
      ? (await opts.deliveriesByIssue)?.get(issue.id)
      : await integrations.listDeliveries(issue.id);
    if (!allDeliveries) return;

    const syncByProvider = new Map<IntegrationProvider, StatusSync>(active.map((s) => [s.provider, s]));
    const sent = allDeliveries.filter(
      (d): d is DeliveryRecord & { destinationId: string } =>
        d.status === "sent" && d.destinationId !== null && syncByProvider.has(d.provider),
    );
    if (sent.length === 0) return;

    const byProvider = new Map<IntegrationProvider, Array<DeliveryRecord & { destinationId: string }>>();
    for (const delivery of sent) {
      const list = byProvider.get(delivery.provider);
      if (list) list.push(delivery);
      else byProvider.set(delivery.provider, [delivery]);
    }

    const targets = await integrations.deliveryTargets(issue.projectId, { includePaused: true });
    await Promise.all(
      [...byProvider.entries()].map(async ([provider, deliveries]) => {
        const sync = syncByProvider.get(provider);
        if (!sync) return;
        for (const delivery of deliveries) {
          const target = syncing(sync.provider, targets, delivery.destinationId);
          if (!target) continue;
          await pushDeliveryStatus(deps, sync, target, delivery, issue.id);
        }
      }),
    );
  } catch (err) {
    console.error(`[integrations] could not sync issue ${issue.id}'s status:`, err);
  }
}

export interface PushStatusBatchOptions {
  /** The bulk route also needs these deliveries to build its response. */
  deliveriesByIssue?: ReturnType<typeof deliveriesForIssues>;
  /** Skip this provider (for example, the one a pulled change came from). */
  except?: IntegrationProvider;
  /** Maximum concurrent outbound sync tasks (default: 6). */
  concurrency?: number;
  /** Do not start new sync tasks after this many ms (default: 12_000). */
  startWithinMs?: number;
}

/**
 * After a bulk triage change: move what each crossed issue was sent as across
 * every available tracker, deduplicating `deliveryTargets` per project and
 * batching delivery reads, and running outbound updates through a bounded
 * worker pool with a start deadline. Never throws.
 */
export async function pushStatusBatch(
  deps: Deps,
  moves: readonly IssueStatusMove[],
  opts: PushStatusBatchOptions = {},
): Promise<void> {
  try {
    const integrations = deps.store.integrations;
    if (!integrations) return;
    const crossed = moves.filter((m) => isDone(m.from) !== isDone(m.issue.status));
    if (crossed.length === 0) return;
    const active = SYNCS.filter((s) => s.provider !== opts.except && s.available(deps));
    if (active.length === 0) return;
    const syncByProvider = new Map<IntegrationProvider, StatusSync>(active.map((s) => [s.provider, s]));

    const startWithinMs = opts.startWithinMs ?? START_WITHIN_MS;
    const deadline = Date.now() + startWithinMs;
    const byProject = new Map<string, SyncTarget[]>();
    for (const projectId of new Set(crossed.map((m) => m.issue.projectId))) {
      try {
        const targets = await integrations.deliveryTargets(projectId, { includePaused: true });
        if (
          targets.some(
            ({ destination }) =>
              syncByProvider.has(destination.provider) && syncing(destination.provider, targets, destination.id),
          )
        )
          byProject.set(projectId, targets);
      } catch (err) {
        console.error(`[integrations] could not load targets for project ${projectId} during bulk status sync`, err);
      }
    }
    if (byProject.size === 0) return;

    const eligible = crossed.filter(({ issue }) => byProject.has(issue.projectId));
    const deliveries = await (opts.deliveriesByIssue ??
      deliveriesForIssues(
        deps.store,
        eligible.map(({ issue }) => issue.id),
      ));
    if (!deliveries) return;
    const tasks: Array<() => Promise<void>> = [];
    for (const { issue } of eligible) {
      const targets = byProject.get(issue.projectId) ?? [];
      for (const delivery of deliveries.get(issue.id) ?? []) {
        if (delivery.status !== "sent" || delivery.destinationId === null) continue;
        const sync = syncByProvider.get(delivery.provider);
        if (!sync) continue;
        const target = syncing(sync.provider, targets, delivery.destinationId);
        if (!target) continue;
        tasks.push(() => pushDeliveryStatus(deps, sync, target, delivery, issue.id));
      }
    }
    if (tasks.length === 0) return;

    const concurrency = opts.concurrency ?? CONCURRENCY;
    const skipped = await pool(tasks, concurrency, deadline);
    if (skipped > 0) {
      console.warn("[integrations] bulk status sync start deadline expired, skipping remaining tasks", {
        skipped,
        total: tasks.length,
        startWithinMs,
      });
    }
  } catch (err) {
    console.error("[integrations] could not sync bulk issue statuses:", err);
  }
}
