import { sql } from "drizzle-orm";

import { api } from "../convex/_generated/api.js";
import { createAuthConfig } from "../src/auth/config.ts";
import { getConvex } from "../src/convex-client.ts";
import { getDb } from "../src/db/client.ts";
import { integrationConnections, projectDestinations, waitlistSignups, webhookEvents } from "../src/db/schema/index.ts";
import { resolveDeps } from "../src/deps.ts";
import { env } from "../src/env.ts";
import { fromEnv } from "../src/from-env.ts";
import { fromConvex } from "../src/store/convex.ts";
import { fromPostgres } from "../src/store/postgres.ts";
import {
  getStore,
  type ConnectionRecord,
  type DestinationRecord,
  type WaitlistSignupRecord,
} from "../src/store/index.ts";

/** What the env-built app runs on, for tests that call into it directly. */
export const testDeps = resolveDeps(fromEnv());

/** The env-built app's Auth.js config, as one request gets it. */
export const getAuthConfig = createAuthConfig(testDeps, testDeps.auth!);

// The integration suite runs against whichever store TEST_STORE picks
// (test/env.ts). Tests seed through helpers.ts and inspect through `stored`,
// never through one database's client, so every store passes the same suite.

/** What only a test needs: a clean slate, and whole tables the Store has no
 *  reason to list. */
interface StoreInspector {
  reset(): Promise<void>;
  connections(): Promise<ConnectionRecord[]>;
  destinations(): Promise<DestinationRecord[]>;
  webhookEvents(): Promise<Array<{ id: string; type: string }>>;
  waitlistSignups(): Promise<WaitlistSignupRecord[]>;
}

/** Deletes every row of every table in one statement, so foreign keys are
 *  checked once all are empty and the order doesn't matter. Truncating them
 *  takes far longer: it makes new files for each table and index, even an
 *  empty one, and most tests fill only a few. */
let emptyEveryTable: Promise<string> | undefined;

const postgres: StoreInspector = {
  async reset() {
    emptyEveryTable ??= getDb()
      .execute<{ name: string }>(sql`select quote_ident(tablename) as name from pg_tables where schemaname = 'public'`)
      .then((rows) => `with ${rows.map(({ name }, i) => `t${i} as (delete from ${name})`).join(", ")} select 1`);
    await getDb().execute(sql.raw(await emptyEveryTable));
  },
  connections: () => getDb().select().from(integrationConnections),
  destinations: async () => (await getDb().select().from(projectDestinations)).map(fromPostgres.destination),
  webhookEvents: () => getDb().select({ id: webhookEvents.id, type: webhookEvents.type }).from(webhookEvents),
  waitlistSignups: () => getDb().select().from(waitlistSignups),
};

const convex: StoreInspector = {
  async reset() {
    await getConvex().mutation(api.testing.reset, {});
  },
  async connections() {
    return (await getConvex().query(api.testing.connections, {})).map(fromConvex.connection);
  },
  async destinations() {
    return (await getConvex().query(api.testing.destinations, {})).map(fromConvex.destination);
  },
  async webhookEvents() {
    return (await getConvex().query(api.testing.webhookEvents, {})).map(({ id, type }) => ({ id, type }));
  },
  async waitlistSignups() {
    return (await getConvex().query(api.testing.waitlistSignups, {})).map(fromConvex.waitlistSignup);
  },
};

const inspector = env.DATABASE_DRIVER === "convex" ? convex : postgres;

/** Empties the store; runs before every test (setup.ts). */
export const resetStore = (): Promise<void> => inspector.reset();

const list = <T>(row: T | null): T[] => (row ? [row] : []);

/** What the store holds, as tests assert on it: arrays, like the queries they replaced. */
export const stored = {
  issues: async (id: string) => list(await getStore().issues.get(id)),
  issueCount: (projectId: string) => getStore().issues.countForProject(projectId),
  deliveries: (issueId: string) => getStore().integrations.listDeliveries(issueId),
  subscriptions: async (userId: string) => list(await getStore().billing.subscriptionFor(userId)),
  trial: async (email: string) => (await getStore().billing.trialsForEmails([email]))[0] ?? null,
  connections: async (teamId?: string) =>
    (await inspector.connections()).filter((c) => teamId === undefined || c.teamId === teamId),
  destinations: () => inspector.destinations(),
  webhookEvents: async (id: string) => (await inspector.webhookEvents()).filter((e) => e.id === id),
  waitlistSignups: () => inspector.waitlistSignups(),
};
