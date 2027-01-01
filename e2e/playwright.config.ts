import { defineConfig, devices } from "@playwright/test";

import {
  DASHBOARD_URL,
  FAKE_CLICKUP_APP,
  FAKE_CLICKUP_PORT,
  FAKE_CLICKUP_URL,
  FAKE_TRELLO_APP,
  FAKE_TRELLO_PORT,
  FAKE_TRELLO_URL,
  FAKE_ASANA_APP,
  FAKE_BASECAMP_APP,
  FAKE_BASECAMP_PORT,
  FAKE_BASECAMP_URL,
  FAKE_WRIKE_APP,
  FAKE_TEAMWORK_APP,
  FAKE_TEAMWORK_PORT,
  FAKE_TEAMWORK_URL,
  FAKE_WRIKE_PORT,
  FAKE_WRIKE_URL,
  FAKE_ASANA_PORT,
  FAKE_ASANA_URL,
  FAKE_ZENDESK_APP,
  FAKE_ZENDESK_PORT,
  FAKE_ZENDESK_URL,
  FAKE_INTERCOM_APP,
  FAKE_INTERCOM_PORT,
  FAKE_INTERCOM_URL,
  FAKE_NOTION_APP,
  FAKE_NOTION_PORT,
  FAKE_NOTION_URL,
  FAKE_MONDAY_APP,
  FAKE_MONDAY_PORT,
  FAKE_MONDAY_URL,
  FAKE_ADO_PORT,
  FAKE_ADO_URL,
  FAKE_JIRA_URL,
  FAKE_LINEAR_APP,
  FAKE_LINEAR_PORT,
  FAKE_LINEAR_URL,
  FAKE_SHORTCUT_PORT,
  FAKE_SHORTCUT_TOKEN,
  FAKE_SHORTCUT_URL,
  FAKE_GITLAB_PORT,
  FAKE_GITLAB_URL,
  FAKE_SLACK_URL,
  API_URL,
  PARTS_API_URL,
  PARTS_BACKEND_LOG,
  PARTS_DASHBOARD_PORT,
  PARTS_DASHBOARD_URL,
  fakeJiraEnv,
  WIDGET_PORT,
  WIDGET_URL,
  fakeSlackEnv,
  partsBackendEnv,
} from "./env.ts";
import { backendServer, dashboardServer } from "./servers.ts";
import { shardFiles } from "./shards.ts";

// The real backend and dashboard over Postgres. The backend's database is
// recreated on every run (backend/scripts/reset-e2e-db.ts), which also proves
// the migrations apply from scratch. Every person a test signs in records a
// video into test-results/. SLOW_MO (ms) slows each action down for a video a
// person can follow.

const slowMo = Number(process.env.SLOW_MO ?? 0);
const shard = process.env.E2E_SHARD;

export default defineConfig({
  testDir: "./tests",
  testMatch: shardFiles(shard).map((file) => `**/${file}`),
  // Files run two at a time over one database: each makes Teams of its own and
  // looks up only its own reports in the fake trackers. A file's tests run in order.
  workers: 2,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never" }], ...(shard ? [["./shard-reporter.ts"] as const] : [])],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: DASHBOARD_URL,
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    launchOptions: { slowMo },
  },
  webServer: [
    backendServer,
    {
      command: "pnpm exec tsx scripts/fake-linear.ts",
      cwd: "../backend",
      url: `${FAKE_LINEAR_URL}/issues`,
      env: {
        FAKE_LINEAR_PORT: String(FAKE_LINEAR_PORT),
        FAKE_LINEAR_CLIENT_ID: FAKE_LINEAR_APP.clientId,
        FAKE_LINEAR_CLIENT_SECRET: FAKE_LINEAR_APP.clientSecret,
        FAKE_LINEAR_WEBHOOK_SECRET: FAKE_LINEAR_APP.webhookSecret,
        FAKE_LINEAR_WEBHOOK_URL: `${API_URL}/webhooks/linear`,
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-azure-devops.ts",
      cwd: "../backend",
      url: FAKE_ADO_URL,
      env: { FAKE_ADO_PORT: String(FAKE_ADO_PORT) },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-slack.ts",
      cwd: "../backend",
      url: `${FAKE_SLACK_URL}/apps`,
      env: fakeSlackEnv,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-jira.ts",
      cwd: "../backend",
      url: FAKE_JIRA_URL,
      env: fakeJiraEnv,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-shortcut.ts",
      cwd: "../backend",
      url: `${FAKE_SHORTCUT_URL}/acme/stories`,
      env: { FAKE_SHORTCUT_PORT: String(FAKE_SHORTCUT_PORT), FAKE_SHORTCUT_TOKEN },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-gitlab.ts",
      cwd: "../backend",
      url: `${FAKE_GITLAB_URL}/issues`,
      env: { FAKE_GITLAB_PORT: String(FAKE_GITLAB_PORT) },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-clickup.ts",
      cwd: "../backend",
      url: `${FAKE_CLICKUP_URL}/settings/apps`,
      env: {
        FAKE_CLICKUP_PORT: String(FAKE_CLICKUP_PORT),
        FAKE_CLICKUP_CLIENT_ID: FAKE_CLICKUP_APP.clientId,
        FAKE_CLICKUP_CLIENT_SECRET: FAKE_CLICKUP_APP.clientSecret,
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-trello.ts",
      cwd: "../backend",
      url: `${FAKE_TRELLO_URL}/apps`,
      env: {
        FAKE_TRELLO_PORT: String(FAKE_TRELLO_PORT),
        FAKE_TRELLO_CLIENT_ID: FAKE_TRELLO_APP.clientId,
        FAKE_TRELLO_CLIENT_SECRET: FAKE_TRELLO_APP.clientSecret,
        // Under a minute: every call the backend makes refreshes the token first.
        FAKE_TRELLO_TOKEN_TTL: "30",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-asana.ts",
      cwd: "../backend",
      url: `${FAKE_ASANA_URL}/apps`,
      env: {
        FAKE_ASANA_PORT: String(FAKE_ASANA_PORT),
        FAKE_ASANA_CLIENT_ID: FAKE_ASANA_APP.clientId,
        FAKE_ASANA_CLIENT_SECRET: FAKE_ASANA_APP.clientSecret,
        // Under a minute: every call the backend makes refreshes the token first.
        FAKE_ASANA_TOKEN_TTL: "30",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-zendesk.ts",
      cwd: "../backend",
      url: `${FAKE_ZENDESK_URL}/admin/oauth`,
      env: {
        FAKE_ZENDESK_PORT: String(FAKE_ZENDESK_PORT),
        FAKE_ZENDESK_CLIENT_ID: FAKE_ZENDESK_APP.clientId,
        FAKE_ZENDESK_CLIENT_SECRET: FAKE_ZENDESK_APP.clientSecret,
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-intercom.ts",
      cwd: "../backend",
      url: `${FAKE_INTERCOM_URL}/apps`,
      env: {
        FAKE_INTERCOM_PORT: String(FAKE_INTERCOM_PORT),
        FAKE_INTERCOM_CLIENT_ID: FAKE_INTERCOM_APP.clientId,
        FAKE_INTERCOM_CLIENT_SECRET: FAKE_INTERCOM_APP.clientSecret,
        FAKE_INTERCOM_WEBHOOK_URL: `${API_URL}/webhooks/intercom`,
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-basecamp.ts",
      cwd: "../backend",
      url: `${FAKE_BASECAMP_URL}/apps`,
      env: {
        FAKE_BASECAMP_PORT: String(FAKE_BASECAMP_PORT),
        FAKE_BASECAMP_CLIENT_ID: FAKE_BASECAMP_APP.clientId,
        FAKE_BASECAMP_CLIENT_SECRET: FAKE_BASECAMP_APP.clientSecret,
        // Under a minute: every call the backend makes refreshes the token first.
        FAKE_BASECAMP_TOKEN_TTL: "30",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-wrike.ts",
      cwd: "../backend",
      url: `${FAKE_WRIKE_URL}/apps`,
      env: {
        FAKE_WRIKE_PORT: String(FAKE_WRIKE_PORT),
        FAKE_WRIKE_CLIENT_ID: FAKE_WRIKE_APP.clientId,
        FAKE_WRIKE_CLIENT_SECRET: FAKE_WRIKE_APP.clientSecret,
        // Under a minute: every call the backend makes refreshes the token
        // first, so each one rotates the refresh token.
        FAKE_WRIKE_TOKEN_TTL: "30",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-teamwork.ts",
      cwd: "../backend",
      url: `${FAKE_TEAMWORK_URL}/apps`,
      env: {
        FAKE_TEAMWORK_PORT: String(FAKE_TEAMWORK_PORT),
        FAKE_TEAMWORK_CLIENT_ID: FAKE_TEAMWORK_APP.clientId,
        FAKE_TEAMWORK_CLIENT_SECRET: FAKE_TEAMWORK_APP.clientSecret,
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-notion.ts",
      cwd: "../backend",
      url: `${FAKE_NOTION_URL}/connections`,
      env: {
        FAKE_NOTION_PORT: String(FAKE_NOTION_PORT),
        FAKE_NOTION_CLIENT_ID: FAKE_NOTION_APP.clientId,
        FAKE_NOTION_CLIENT_SECRET: FAKE_NOTION_APP.clientSecret,
        FAKE_NOTION_WEBHOOK_TOKEN: FAKE_NOTION_APP.webhookToken,
        FAKE_NOTION_WEBHOOK_URL: `${API_URL}/webhooks/notion`,
        // Under a minute: every call the backend makes refreshes the token first.
        FAKE_NOTION_TOKEN_TTL: "30",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec tsx scripts/fake-monday.ts",
      cwd: "../backend",
      url: `${FAKE_MONDAY_URL}/apps`,
      env: {
        FAKE_MONDAY_PORT: String(FAKE_MONDAY_PORT),
        FAKE_MONDAY_CLIENT_ID: FAKE_MONDAY_APP.clientId,
        FAKE_MONDAY_CLIENT_SECRET: FAKE_MONDAY_APP.clientSecret,
        FAKE_MONDAY_SIGNING_SECRET: FAKE_MONDAY_APP.signingSecret,
        // Under a minute: every call the backend makes refreshes the token first.
        FAKE_MONDAY_TOKEN_TTL: "30",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    dashboardServer,
    // A backend built from parts over the same database (tests/parts.spec.ts),
    // and a dashboard of its own in front of it.
    {
      command: `pnpm exec tsx scripts/e2e-parts-backend.ts > "${PARTS_BACKEND_LOG}" 2>&1`,
      cwd: "../backend",
      url: `${PARTS_API_URL}/health`,
      env: partsBackendEnv,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm exec vite --port ${PARTS_DASHBOARD_PORT} --strictPort`,
      cwd: "../dashboard",
      url: PARTS_DASHBOARD_URL,
      env: { VITE_API_URL: PARTS_API_URL },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    // The widget's dev harness pages, on a host page of their own
    // (tests/widget-isolation.spec.ts).
    {
      command: `pnpm exec vite --port ${WIDGET_PORT} --strictPort`,
      cwd: "../widget",
      url: `${WIDGET_URL}/hostile.html`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
