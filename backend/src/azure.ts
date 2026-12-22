import { app as functions, type HttpRequest, type HttpResponseInit } from "@azure/functions";

import { app, dailyJobs, deps } from "./app.ts";
import { env } from "./env.ts";
import { retentionFromEnv } from "./from-env.ts";
import { retentionEnabled, runRetention } from "./lib/retention.ts";
import { toResponseInit, toWebRequest } from "./runtime/azure-http.ts";
import { settleBeforeResponding } from "./runtime/background.ts";

// Azure Functions entry. One HTTP function takes every path (host.json clears
// the default /api prefix) and hands it to the same Hono app the Node server
// runs (src/index.ts). Uploads stream through rather than being buffered.

functions.setup({ enableHttpStream: true });

functions.http("tellfix", {
  route: "{*path}",
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
  authLevel: "anonymous",
  handler: handle,
});

// RETENTION_DAYS and WEBHOOK_EVENTS_RETENTION_DAYS (default 30): daily at
// 03:30 UTC, delete (or with RETENTION_DRY_RUN, count) the reports and webhook
// event ids past them. Only registered when one is set, since a timer needs
// the function app's AzureWebJobsStorage, which a local `func start` may lack:
// set both to 0 there.
if (retentionEnabled(retentionFromEnv())) {
  functions.timer("retention", {
    schedule: "0 30 3 * * *",
    handler: async () => {
      await runRetention(deps.store, deps.storage, retentionFromEnv());
    },
  });
}

// Daily integration upkeep at 03:00 UTC. Register only when needed, for
// the same reason as retention.
if (env.JIRA_CLIENT_ID || deps.integrations?.teamwork || deps.integrations?.trello?.privacy) {
  functions.timer("daily", { schedule: "0 0 3 * * *", handler: dailyJobs });
}

async function handle(req: HttpRequest): Promise<HttpResponseInit> {
  const background: Promise<unknown>[] = [];
  const res = await app.fetch(toWebRequest(req), undefined, {
    waitUntil: (task) => {
      background.push(task);
    },
    passThroughOnException: () => {},
    props: undefined,
  });
  // Azure may freeze the instance as soon as this returns, stranding
  // transcription and delivery halfway. Finish them first: the response waits
  // a little, but the work is never lost.
  await settleBeforeResponding(background);
  return toResponseInit(res);
}
