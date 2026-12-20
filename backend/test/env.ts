import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MIGRATIONS_FOLDER, migrationsHash, perMigrationsUrl } from "./test-db.ts";

// Single source of truth for the test environment, imported by both
// vitest.config.ts (injected via test.env before any app import) and
// global-setup.ts. Reads backend/.env.test if present, else local defaults
// (the native Postgres on this box; tellfix role has CREATEDB).
function fromEnvTest(): Record<string, string> {
  try {
    const raw = readFileSync(join(import.meta.dirname, "../.env.test"), "utf8");
    const out: Record<string, string> = {};
    for (const line of raw.split("\n")) {
      // KEY=value, split at the first "=" rather than by one regex, which
      // backtracks quadratically on a long run of spaces.
      const eq = line.indexOf("=");
      const key = line.slice(0, eq).trim();
      if (eq === -1 || !/^[A-Z0-9_]+$/.test(key)) continue;
      out[key] = line
        .slice(eq + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
    return out;
  } catch {
    return {};
  }
}

const file = fromEnvTest();

/** The database .env.test names, or the local default. The suite runs on
 *  `<that name>_<MIGRATIONS_HASH>` (test-db.ts), unless .env.test sets
 *  TEST_DATABASE_PER_MIGRATIONS=false to use the name exactly as given. */
export const TEST_DATABASE_BASE_URL = file.DATABASE_URL ?? "postgres://tellfix:tellfix@localhost:5432/tellfix_test";
export const TEST_DATABASE_PER_MIGRATIONS = file.TEST_DATABASE_PER_MIGRATIONS !== "false";
/** Hash of this checkout's backend/drizzle migrations. */
export const MIGRATIONS_HASH = migrationsHash(MIGRATIONS_FOLDER);

/** Which store the suite runs against: `TEST_STORE=convex pnpm test` for a
 *  local Convex deployment (`CONVEX_AGENT_MODE=anonymous npx convex dev` in
 *  backend/; global-setup.ts prints the env lines it still needs), Postgres
 *  otherwise. */
export const TEST_STORE = process.env.TEST_STORE === "convex" ? "convex" : "postgres";

/** Set on the local Convex deployment too: `npx convex env set
 *  TELLFIX_SERVER_SECRET tellfix-test-server-secret`. */
export const TEST_SERVER_SECRET = "tellfix-test-server-secret";

/** This test worker's own database: the template's name plus the worker's id.
 *  Vitest and bun test both number their workers in VITEST_POOL_ID. */
export function workerDatabaseUrl(): string {
  const url = new URL(testEnv.DATABASE_URL ?? "");
  const worker = process.env.VITEST_POOL_ID ?? "1";
  url.pathname = `${url.pathname}_w${worker}`;
  return url.toString();
}

/** The local deployment `npx convex dev` wrote to backend/.env.local. */
function localConvexUrl(): string {
  try {
    const raw = readFileSync(join(import.meta.dirname, "../.env.local"), "utf8");
    return raw.match(/^CONVEX_URL=(.+)$/m)?.[1]?.trim() ?? "http://127.0.0.1:3210";
  } catch {
    return "http://127.0.0.1:3210";
  }
}

// A fresh GitHub App key per run, so the real JWT path runs against a stubbed fetch.
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const githubAppKey = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

export const testEnv: Record<string, string> = {
  DATABASE_URL: TEST_DATABASE_PER_MIGRATIONS
    ? perMigrationsUrl(TEST_DATABASE_BASE_URL, MIGRATIONS_HASH)
    : TEST_DATABASE_BASE_URL,
  AUTH_SECRET: file.AUTH_SECRET ?? "test-secret-not-for-production-000000000000000=",
  DATABASE_DRIVER: TEST_STORE,
  ...(TEST_STORE === "convex" && {
    CONVEX_URL: process.env.CONVEX_URL ?? localConvexUrl(),
    TELLFIX_SERVER_SECRET: TEST_SERVER_SECRET,
  }),
  // Files stay local in both modes: the /api/files tests cover that route.
  // test/convex.int.test.ts covers the Convex driver.
  STORAGE_DRIVER: "local",
  // Integration tests that call the shared app.request() with single-hop
  // X-Forwarded-For headers expect one trusted proxy hop.
  TRUSTED_PROXY: "1",
  PUBLIC_API_URL: file.PUBLIC_API_URL ?? "http://localhost:8787",
  // Tells Auth.js it is mounted at /api/auth, as every deployment does.
  AUTH_URL: file.AUTH_URL ?? "http://localhost:8787/api/auth",
  GOOGLE_ID: "test",
  GOOGLE_SECRET: "test",
  // Log emails instead of sending them - tests never hit the network.
  EMAIL_DRIVER: "console",
  // Codes and links both, so the suite covers the code path and its attempt
  // limit as well as links.
  AUTH_EMAIL_MODE: "both",
  // The directory reviewers' account (auth/reviewer.ts).
  AUTH_REVIEWER_EMAIL: "reviewer@directory.test",
  AUTH_REVIEWER_CODE: "314159",
  AUTH_REVIEWER_UNTIL: "2099-01-01",

  // Billing. A fixed webhook secret so tests can sign payloads the route will
  // actually accept; standardwebhooks wants base64 after the whsec_ prefix.
  // A key and every product, or billing counts as unconfigured and the paywall
  // is off (deps.ts). The key is no real one: no test goes past checkout's
  // guards to the payments API, and Dodo would refuse it if one did.
  DODO_API_KEY: "test-key-not-a-real-dodo-key",
  DODO_WEBHOOK_SECRET: "whsec_dGVzdC13ZWJob29rLXNlY3JldC1ub3QtZm9yLXByb2Q=",
  DODO_ENVIRONMENT: "test_mode",
  DODO_PRODUCT_STARTER_MONTHLY: "pdt_test_starter_monthly",
  DODO_PRODUCT_STARTER_ANNUAL: "pdt_test_starter_annual",
  DODO_PRODUCT_TEAM_MONTHLY: "pdt_test_team_monthly",
  DODO_PRODUCT_TEAM_ANNUAL: "pdt_test_team_annual",
  DODO_PRODUCT_AGENCY_MONTHLY: "pdt_test_agency_monthly",
  DODO_PRODUCT_AGENCY_ANNUAL: "pdt_test_agency_annual",
  DODO_PRODUCT_PRO_MONTHLY: "pdt_test_pro_monthly",
  DODO_PRODUCT_PRO_ANNUAL: "pdt_test_pro_annual",
  DODO_PRODUCT_BUSINESS_MONTHLY: "pdt_test_business_monthly",
  DODO_PRODUCT_BUSINESS_ANNUAL: "pdt_test_business_annual",

  GITHUB_APP_ID: "1",
  GITHUB_APP_SLUG: "tellfix-test",
  GITHUB_APP_PRIVATE_KEY: Buffer.from(githubAppKey).toString("base64"),
  GITHUB_APP_CLIENT_ID: "Iv1.test",
  GITHUB_APP_CLIENT_SECRET: "gh-client-secret-test",
  GITHUB_WEBHOOK_SECRET: "gh-webhook-test-secret",

  // Seals Azure DevOps and Slack tokens. Fixed, so a test can open what a route sealed.
  INTEGRATIONS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),

  // A Slack app, against a stubbed fetch (test/slack-fake.ts).
  SLACK_CLIENT_ID: "1234.5678",
  SLACK_CLIENT_SECRET: "slack-client-secret-test",
  SLACK_SIGNING_SECRET: "slack-signing-secret-test",

  // A Linear OAuth app, against a stubbed fetch (test/linear-fake.ts).
  LINEAR_CLIENT_ID: "linear-client-test",
  LINEAR_CLIENT_SECRET: "linear-client-secret-test",
  LINEAR_WEBHOOK_SECRET: "linear-webhook-secret-test",
  // A Jira (Atlassian OAuth 2.0) app, against a stubbed fetch (test/jira-fake.ts).
  JIRA_CLIENT_ID: "jira-client-id-test",
  JIRA_CLIENT_SECRET: "jira-client-secret-test",
  // The Shopify app, against a stubbed fetch (test/shopify-fake.ts).
  SHOPIFY_API_KEY: "shopify-client-id-test",
  SHOPIFY_API_SECRET: "shopify-client-secret-test",

  // A gitlab.com OAuth app, against a stubbed fetch (test/gitlab-fake.ts).
  GITLAB_CLIENT_ID: "gl-client-test",
  GITLAB_CLIENT_SECRET: "gl-client-secret-test",
  // A ClickUp OAuth app, against a stubbed fetch (test/clickup-fake.ts).
  CLICKUP_CLIENT_ID: "CLICKUPTESTCLIENT",
  CLICKUP_CLIENT_SECRET: "clickup-client-secret-test",

  // A Trello OAuth 2.0 client, against a stubbed fetch (test/trello-fake.ts).
  TRELLO_CLIENT_ID: "trello-test-client",
  TRELLO_CLIENT_SECRET: "trello-client-secret-test",

  // An Asana OAuth app, against a stubbed fetch (test/asana-fake.ts).
  ASANA_CLIENT_ID: "asana-test-client",
  ASANA_CLIENT_SECRET: "asana-client-secret-test",

  // A Zendesk global OAuth client, against a stubbed fetch (test/zendesk-fake.ts).
  ZENDESK_CLIENT_ID: "zdg-tellfix-test",
  ZENDESK_CLIENT_SECRET: "zendesk-client-secret-test",
  // An Intercom app, against a stubbed fetch (test/intercom-fake.ts).
  INTERCOM_CLIENT_ID: "intercom-client-test",
  INTERCOM_CLIENT_SECRET: "intercom-client-secret-test",

  // A Notion public integration and its webhook subscription's verification
  // token, against a stubbed fetch (test/notion-fake.ts).
  NOTION_CLIENT_ID: "notion-test-client",
  NOTION_CLIENT_SECRET: "notion-client-secret-test",
  NOTION_WEBHOOK_TOKEN: "secret_notion-webhook-test",

  // A monday.com app, against a stubbed fetch (test/monday-fake.ts).
  MONDAY_CLIENT_ID: "monday-test-client",
  MONDAY_CLIENT_SECRET: "monday-client-secret-test",
  MONDAY_SIGNING_SECRET: "monday-signing-secret-test",

  // A Basecamp (Launchpad) app, against a stubbed fetch (test/basecamp-fake.ts).
  BASECAMP_CLIENT_ID: "basecamp-test-client",
  BASECAMP_CLIENT_SECRET: "basecamp-client-secret-test",

  // A Wrike App Console app, against a stubbed fetch (test/wrike-fake.ts).
  WRIKE_CLIENT_ID: "wrike-test-client",
  WRIKE_CLIENT_SECRET: "wrike-client-secret-test",

  // A Teamwork Developer Portal app, against a stubbed fetch (test/teamwork-fake.ts).
  TEAMWORK_CLIENT_ID: "teamwork-test-client",
  TEAMWORK_CLIENT_SECRET: "teamwork-client-secret-test",
};
