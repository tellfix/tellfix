import { TeamworkApiError, type TeamworkCatalog } from "@tellfix/integrations";

import type { Deps } from "../deps.ts";
import { sendResolutionEmailsForMoves } from "../lib/lifecycle-emails.ts";
import type { DestinationRecord } from "../store/types.ts";
import { pullStatus } from "./status-sync.ts";
import { pushStatusEverywhere } from "./syncs.ts";
import { teamworkCatalogFor, teamworkGrant } from "./teamwork.ts";
import { teamworkSync } from "./teamwork-sync.ts";
import { markConnectionRejected } from "./tokens.ts";
import { sendIssueStatusEvents } from "./webhook-events.ts";

// Overlap daily runs so a transient failure has another chance. The project
// list is a hint, just like a webhook. Only a matching sent delivery gets a
// task read, and only the current task state can change the report.
const LOOKBACK_MS = 48 * 60 * 60 * 1000;

/** Start no more destinations after this long: the Worker runs retention in
 *  the same 15-minute Cron Trigger once these jobs are done. */
const BUDGET_MS = 5 * 60 * 1000;

export async function recheckTeamworkTasks(deps: Deps): Promise<void> {
  const store = deps.store.integrations;
  const settings = deps.integrations.teamwork;
  if (!store || !deps.store.triage || !settings) return;
  const stopAt = Date.now() + BUDGET_MS;
  for (const conn of await store.listConnectionsByProvider("teamwork")) {
    if (conn.status === "needs_reauth") continue;
    const destinations = await store.listDestinationsByConnection(conn.id);
    for (const dest of destinations) {
      if (dest.provider !== "teamwork" || dest.config.syncStatus === false || !dest.config.webhook) continue;
      if (Date.now() >= stopAt) {
        console.error("[jobs] the Teamwork status check ran out of time and skipped the remaining destinations");
        return;
      }
      try {
        const catalog = teamworkCatalogFor(await teamworkGrant(settings, conn));
        await checkDestination(deps, dest, catalog);
      } catch (err) {
        console.error(`[jobs] could not check Teamwork destination ${dest.id}:`, err);
        if (err instanceof TeamworkApiError && err.status === 401) {
          await markConnectionRejected(store, conn);
          break;
        }
      }
    }
  }
}

async function checkDestination(
  deps: Deps,
  dest: Extract<DestinationRecord, { provider: "teamwork" }>,
  catalog: TeamworkCatalog,
) {
  const keyHash = dest.config.webhook?.keyHash;
  const projectId = dest.config.project.id;
  const tasks = await catalog.changedTasks(projectId, new Date(Date.now() - LOOKBACK_MS));
  for (const task of tasks) {
    try {
      const moved = await pullStatus(deps, teamworkSync, {
        externalId: task.id,
        destinationId: dest.id,
        recheck: task,
        from: (current, destination) =>
          current.id === dest.connectionId &&
          destination.provider === "teamwork" &&
          destination.config.project.id === projectId &&
          !!destination.config.webhook &&
          destination.config.webhook.keyHash === keyHash,
      });
      if (!moved) continue;
      await Promise.all([
        pushStatusEverywhere(deps, moved.from, moved.issue, "teamwork"),
        sendIssueStatusEvents(deps, [moved], { type: "teamwork" }),
        sendResolutionEmailsForMoves(deps, [moved]),
      ]);
    } catch (err) {
      console.error(`[jobs] could not recheck Teamwork task ${task.id}:`, err);
    }
  }
}
