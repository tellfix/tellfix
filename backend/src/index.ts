import { serve } from "@hono/node-server";

import { app, dailyJobs, deps, retryDeliveries } from "./app.ts";
import { env } from "./env.ts";
import { retentionFromEnv } from "./from-env.ts";
import { retentionEnabled, runRetention } from "./lib/retention.ts";
import { runDaily } from "./runtime/daily.ts";
import { everyMinute } from "./runtime/timer.ts";

serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`tellfix backend listening on http://localhost:${info.port}`);
});

// Failed deliveries are tried again on a schedule (integrations/retry.ts).
// The Worker has a Cron Trigger for it; a long-running server has this timer.
everyMinute(retryDeliveries);

// RETENTION_DAYS and WEBHOOK_EVENTS_RETENTION_DAYS: once a day, delete (or
// with RETENTION_DRY_RUN, count) the reports and webhook event ids past them.
// Every instance runs it; a second run finds nothing left.
if (retentionEnabled(retentionFromEnv())) {
  runDaily("retention", () => runRetention(deps.store, deps.storage, retentionFromEnv()));
}

// Integration upkeep no request starts (refreshing Jira's webhooks), once a
// day. It never throws, and a second instance running it is no harm.
runDaily("jobs", dailyJobs);
