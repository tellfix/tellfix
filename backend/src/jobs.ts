import type { Deps } from "./deps.ts";
import { refreshJiraWebhooks } from "./integrations/jira.ts";
import { pollTrelloPrivacy } from "./integrations/trello-privacy.ts";

// Integration upkeep no request starts, run once a day by each host's
// scheduler: the Worker's daily Cron Trigger (wrangler.jsonc, src/worker.ts),
// a timer on Azure Functions (src/azure.ts), and runDaily in the Node server
// (src/index.ts) for Docker and the like. Every job here is safe to run twice,
// so two servers each running it is no harm.

/** Everything the daily run does. Never throws. */
export async function runDailyJobs(deps: Deps): Promise<void> {
  try {
    // Jira drops a webhook not refreshed in 30 days.
    const jira = await refreshJiraWebhooks(deps);
    if (jira.refreshed + jira.registered + jira.failed > 0) {
      console.log(
        `[jobs] Jira webhooks: ${jira.refreshed} refreshed, ${jira.registered} registered, ${jira.failed} failed`,
      );
    }
  } catch (err) {
    console.error("[jobs] the daily run failed:", err);
  }
  try {
    await pollTrelloPrivacy(deps);
  } catch {
    // Trello's privacy API requires the secret in the URL. Never log a fetch error.
    console.error("[jobs] Trello privacy check failed. Check the Power-Up ID and Trello Auth secret.");
  }
}
