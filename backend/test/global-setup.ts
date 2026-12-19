import { ConvexHttpClient } from "convex/browser";

import { api } from "../convex/_generated/api.js";
import {
  MIGRATIONS_HASH,
  TEST_DATABASE_BASE_URL,
  TEST_DATABASE_PER_MIGRATIONS,
  TEST_SERVER_SECRET,
  TEST_STORE,
  testEnv,
} from "./env.ts";
import { dropStaleTestDatabases, prepareTestDatabase } from "./test-db.ts";

// Runs once before the suite: prepare the store the suite will run against.
export default async function setup() {
  if (TEST_STORE === "convex") await checkConvex();
  else await migratePostgres();
}

/** Ensure this checkout's template DB exists and is migrated (test-db.ts),
 *  and drop per-migrations databases no run has used for a week. */
async function migratePostgres() {
  const url = testEnv.DATABASE_URL!;
  if (!TEST_DATABASE_PER_MIGRATIONS) return prepareTestDatabase(url);
  await prepareTestDatabase(url, { hash: MIGRATIONS_HASH });
  const dropped = await dropStaleTestDatabases(TEST_DATABASE_BASE_URL, {
    keep: new URL(url).pathname.slice(1),
  });
  if (dropped.length > 0) console.log(`[test] dropped unused test databases: ${dropped.join(", ")}`);
}

/** Fail fast, with the fix, when the local Convex deployment is not ready. */
async function checkConvex() {
  const url = testEnv.CONVEX_URL!;
  try {
    await new ConvexHttpClient(url).mutation(api.testing.reset, { secret: TEST_SERVER_SECRET });
  } catch (err) {
    throw new Error(
      `TEST_STORE=convex needs a local Convex deployment at ${url} with the test settings:\n` +
        "  cd backend && CONVEX_AGENT_MODE=anonymous npx convex dev\n" +
        `  npx convex env set TELLFIX_SERVER_SECRET ${TEST_SERVER_SECRET}\n` +
        "  npx convex env set TELLFIX_ALLOW_TEST_RESET true",
      { cause: err },
    );
  }
}
