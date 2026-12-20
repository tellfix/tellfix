import type { IntegrationProvider, IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import type { IssueRecord } from "../store/types.ts";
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
import { isDone, pushDeliveryStatus, pushStatus, syncing, type StatusSync, type SyncTarget } from "./status-sync.ts";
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

/**
 * After a triage change: move what `issue` was sent as in every tracker
 * that syncs, except `except`, the one a pulled change came from (it is
 * already there). A report sent to GitHub, Linear, Shortcut, GitLab, Jira, ClickUp, Trello, Asana,
 * Notion, Zendesk, Intercom, Monday.com, Basecamp, Wrike and Teamwork stays in step with all of them, whichever side moves. Never throws.
 */
export function pushStatusEverywhere(
  deps: Deps,
  before: IssueStatus,
  issue: IssueRecord,
  except?: IntegrationProvider,
): Promise<unknown> {
  return Promise.all(SYNCS.filter((s) => s.provider !== except).map((s) => pushStatus(deps, s, before, issue)));
}

export interface PushStatusBatchOptions {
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
 * `listDeliveries` per issue, and running outbound updates through a bounded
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
    const syncByProvider = new Map(active.map((s) => [s.provider, s]));

    const byProject = new Map<string, SyncTarget[]>();
    const hasSyncingTarget = new Map<string, boolean>();
    for (const projectId of new Set(crossed.map((m) => m.issue.projectId))) {
      const targets = await integrations.deliveryTargets(projectId, { includePaused: true });
      byProject.set(projectId, targets);
      hasSyncingTarget.set(
        projectId,
        targets.some((t) => {
          const sync = syncByProvider.get(t.destination.provider);
          return sync !== undefined && syncing(sync.provider, targets, t.destination.id) !== undefined;
        }),
      );
    }
    if ([...hasSyncingTarget.values()].every((has) => !has)) return;

    const tasks: Array<() => Promise<void>> = [];
    for (const { issue } of crossed) {
      if (!hasSyncingTarget.get(issue.projectId)) continue;
      const targets = byProject.get(issue.projectId) ?? [];
      let deliveries: Awaited<ReturnType<typeof integrations.listDeliveries>>;
      try {
        deliveries = await integrations.listDeliveries(issue.id);
      } catch (err) {
        console.error(`[integrations] could not load deliveries for issue ${issue.id} during bulk status sync:`, err);
        continue;
      }
      for (const delivery of deliveries) {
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
    const startWithinMs = opts.startWithinMs ?? START_WITHIN_MS;
    const skipped = await pool(tasks, concurrency, Date.now() + startWithinMs);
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
