import { serve } from "@hono/node-server";

import { app, retryDeliveries } from "../src/app.ts";
import { env } from "../src/env.ts";
import { everyMinute } from "../src/runtime/timer.ts";

// The backend for the browser tests (e2e/servers.ts): src/index.ts without its
// daily jobs. Those first run a minute after boot, whatever test is on by
// then, and settle the missed Teamwork event that e2e/tests/teamwork.spec.ts
// has just set up. That test runs the check itself (e2e-teamwork-recheck.ts).

serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`tellfix e2e backend listening on http://localhost:${info.port}`);
});

everyMinute(retryDeliveries);
