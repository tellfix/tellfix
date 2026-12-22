import { getDb } from "../src/db/client.ts";
import { resolveDeps } from "../src/deps.ts";
import { env } from "../src/env.ts";
import { fromEnv } from "../src/from-env.ts";
import { recheckTeamworkTasks } from "../src/integrations/teamwork-recheck.ts";

// Run the daily check on demand, only against the browser suite's local fake.
if (
  !/(^|_)e2e(_|$)/.test(new URL(env.DATABASE_URL).pathname.slice(1)) ||
  !env.TEAMWORK_URL ||
  new URL(env.TEAMWORK_URL).hostname !== "localhost"
) {
  throw new Error("Teamwork e2e checks require the e2e database and local fake");
}
try {
  await recheckTeamworkTasks(resolveDeps(fromEnv()));
} finally {
  await getDb().$client.end();
}
