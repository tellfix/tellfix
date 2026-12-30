import { basename } from "node:path";
import { fileURLToPath } from "node:url";

// One place for the e2e stack's ports and settings, read by the Playwright
// config (to boot the servers) and the tests. Its own database and ports, so
// it never touches a dev stack or the backend's tests.

export const API_PORT = 8798;
export const DASHBOARD_PORT = 5184;
/** The fake Azure DevOps (backend/scripts/fake-azure-devops.ts). */
export const FAKE_ADO_PORT = 8799;
/** The fake Slack (backend/scripts/fake-slack.ts). */
export const FAKE_SLACK_PORT = 8797;
/** The fake Linear workspace (backend/scripts/fake-linear.ts). */
export const FAKE_LINEAR_PORT = 8792;
export const FAKE_LINEAR_URL = `http://localhost:${FAKE_LINEAR_PORT}`;
export const FAKE_LINEAR_APP = {
  clientId: "fake-linear-client",
  clientSecret: "fake-linear-secret",
  webhookSecret: "fake-linear-webhook",
};
/** The fake Jira Cloud and Atlassian sign-in (backend/scripts/fake-jira.ts).
 *  Its two sites are this port on localhost and on 127.0.0.1. */
export const FAKE_JIRA_PORT = 8791;
/** The fake Shortcut (backend/scripts/fake-shortcut.ts). */
export const FAKE_SHORTCUT_PORT = 8789;
/** The fake GitLab (backend/scripts/fake-gitlab.ts). */
export const FAKE_GITLAB_PORT = 8788;
/** The fake ClickUp (backend/scripts/fake-clickup.ts). */
export const FAKE_CLICKUP_PORT = 8800;
/** The fake Trello (backend/scripts/fake-trello.ts). */
export const FAKE_TRELLO_PORT = 8801;
/** The fake Asana (backend/scripts/fake-asana.ts). */
export const FAKE_ASANA_PORT = 8802;
/** The fake Zendesk (backend/scripts/fake-zendesk.ts). */
export const FAKE_ZENDESK_PORT = 8805;
/** The fake Intercom (backend/scripts/fake-intercom.ts). */
export const FAKE_INTERCOM_PORT = 8806;
/** The fake Notion (backend/scripts/fake-notion.ts). */
export const FAKE_NOTION_PORT = 8803;
/** The fake monday.com (backend/scripts/fake-monday.ts). */
export const FAKE_MONDAY_PORT = 8804;
/** The fake Basecamp (backend/scripts/fake-basecamp.ts). */
export const FAKE_BASECAMP_PORT = 8807;
/** The fake Wrike (backend/scripts/fake-wrike.ts). */
export const FAKE_WRIKE_PORT = 8808;
/** A second backend, built from parts (backend/scripts/e2e-parts-backend.ts),
 *  and a dashboard in front of it: tests/parts.spec.ts. */
export const PARTS_API_PORT = 8796;
/** A webhook receiver the webhook test runs itself (tests/webhook.spec.ts). */
export const WEBHOOK_RECEIVER_PORT = 8795;
/** The one the triage rules test runs (tests/automations.spec.ts). */
export const RULES_RECEIVER_PORT = 8790;
/** A stand-in for Teams' Workflows and Discord the chat test runs itself
 *  (tests/chat.spec.ts). */
export const CHAT_RECEIVER_PORT = 8794;
export const PARTS_DASHBOARD_PORT = 5186;
/** A site with a strict Content Security Policy, which the browser extension
 *  test serves itself (tests/browser-extension.spec.ts). */
export const EXTENSION_SITE_PORT = 8793;
/** The widget's dev server, for its harness pages: tests/widget-isolation.spec.ts. */
export const WIDGET_PORT = 5187;
export const WIDGET_URL = `http://localhost:${WIDGET_PORT}`;
/** The frameworks test's apps (frameworks/apps.ts): one port each, from here up. */
export const FRAMEWORKS_PORT = 5200;
export const API_URL = `http://localhost:${API_PORT}`;
export const PARTS_API_URL = `http://localhost:${PARTS_API_PORT}`;
export const PARTS_DASHBOARD_URL = `http://localhost:${PARTS_DASHBOARD_PORT}`;
export const DASHBOARD_URL = `http://localhost:${DASHBOARD_PORT}`;
export const FAKE_ADO_URL = `http://localhost:${FAKE_ADO_PORT}`;
export const FAKE_SLACK_URL = `http://localhost:${FAKE_SLACK_PORT}`;
export const FAKE_JIRA_URL = `http://localhost:${FAKE_JIRA_PORT}`;

/** The Atlassian app the fake Jira knows: the backend signs in as it, and the
 *  fake signs its webhooks with the same secret. */
export const FAKE_JIRA_APP = { clientId: "fake-jira-client-id", clientSecret: "fake-jira-client-secret" };

export const FAKE_SHORTCUT_URL = `http://localhost:${FAKE_SHORTCUT_PORT}`;
export const FAKE_CLICKUP_URL = `http://localhost:${FAKE_CLICKUP_PORT}`;
export const FAKE_TRELLO_URL = `http://localhost:${FAKE_TRELLO_PORT}`;
export const FAKE_ASANA_URL = `http://localhost:${FAKE_ASANA_PORT}`;
export const FAKE_ZENDESK_URL = `http://localhost:${FAKE_ZENDESK_PORT}`;
export const FAKE_INTERCOM_URL = `http://localhost:${FAKE_INTERCOM_PORT}`;
export const FAKE_NOTION_URL = `http://localhost:${FAKE_NOTION_PORT}`;
export const FAKE_MONDAY_URL = `http://localhost:${FAKE_MONDAY_PORT}`;
export const FAKE_BASECAMP_URL = `http://localhost:${FAKE_BASECAMP_PORT}`;
export const FAKE_WRIKE_URL = `http://localhost:${FAKE_WRIKE_PORT}`;
/** The API token the fake Shortcut accepts. */
export const FAKE_SHORTCUT_TOKEN = "fake-shortcut-token";
export const FAKE_GITLAB_URL = `http://localhost:${FAKE_GITLAB_PORT}`;

/** The ClickUp OAuth app the fake ClickUp knows: the backend signs in as it. */
export const FAKE_CLICKUP_APP = { clientId: "fake-clickup-client", clientSecret: "fake-clickup-secret" };

/** The Trello OAuth 2.0 client the fake Trello knows: the backend signs in
 *  as it, and the fake signs its webhooks with the secret. */
export const FAKE_TRELLO_APP = { clientId: "fake-trello-client", clientSecret: "fake-trello-secret" };

/** The Asana OAuth app the fake Asana knows: the backend signs in as it. */
export const FAKE_ASANA_APP = { clientId: "fake-asana-client", clientSecret: "fake-asana-secret" };

/** The Zendesk OAuth client the fake Zendesk knows: the backend signs in as it. */
export const FAKE_ZENDESK_APP = { clientId: "zdg-fake-client", clientSecret: "fake-zendesk-secret" };

/** The Intercom app the fake Intercom knows: the backend installs it, and the
 *  fake signs its webhooks with the secret. */
export const FAKE_INTERCOM_APP = { clientId: "fake-intercom-client", clientSecret: "fake-intercom-secret" };

/** The Notion public integration the fake Notion knows: the backend signs in
 *  as it, and the fake signs its webhook events with the subscription's
 *  verification token. */
export const FAKE_NOTION_APP = {
  clientId: "fake-notion-client",
  clientSecret: "fake-notion-secret",
  webhookToken: "secret_fake-notion-webhook",
};

/** The monday.com app the fake monday knows: the backend signs in as it,
 *  and the fake signs its webhook events' JWTs with the signing secret. */
export const FAKE_MONDAY_APP = {
  clientId: "fake-monday-client",
  clientSecret: "fake-monday-secret",
  signingSecret: "fake-monday-signing-secret",
};

/** The Launchpad integration the fake Basecamp knows: the backend signs in as it. */
export const FAKE_BASECAMP_APP = { clientId: "fake-basecamp-client", clientSecret: "fake-basecamp-secret" };

/** The App Console app the fake Wrike knows: the backend signs in as it. */
export const FAKE_WRIKE_APP = { clientId: "fake-wrike-client", clientSecret: "fake-wrike-secret" };

/** The fake Teamwork.com (backend/scripts/fake-teamwork.ts). */
export const FAKE_TEAMWORK_PORT = 8809;
export const FAKE_TEAMWORK_URL = `http://localhost:${FAKE_TEAMWORK_PORT}`;
/** The Developer Portal app the fake Teamwork knows: the backend signs in as it. */
export const FAKE_TEAMWORK_APP = { clientId: "fake-teamwork-client", clientSecret: "fake-teamwork-secret" };

/** The Slack app the fake Slack knows: the backend signs in as it, and the
 *  fake signs its events with the same secret. */
export const FAKE_SLACK_APP = {
  clientId: "fake-client-id",
  clientSecret: "fake-client-secret",
  signingSecret: "fake-signing-secret",
};

// One database per checkout (named after its folder), so two worktrees running
// e2e at once never drop or migrate each other's.
const checkout = basename(fileURLToPath(new URL("..", import.meta.url)))
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "_");

/** Who may sign in without an invite (AUTH_ALLOWED_EMAIL_DOMAINS). */
export const COMPANY_DOMAIN = "acme.test";

/** The backend's output. The console email driver writes sign-in codes and
 *  invites here, which is how the tests read their email. */
export const BACKEND_LOG = fileURLToPath(new URL("logs/backend.log", import.meta.url));
export const PARTS_BACKEND_LOG = fileURLToPath(new URL("logs/parts-backend.log", import.meta.url));

export const backendEnv: Record<string, string> = {
  DATABASE_DRIVER: "postgres",
  DATABASE_URL: process.env.E2E_DATABASE_URL ?? `postgres://tellfix:tellfix@localhost:5432/tellfix_e2e_${checkout}`,
  AUTH_SECRET: "e2e-secret-not-for-production-0000000000000000=",
  AUTH_URL: `${API_URL}/api/auth`,
  DASHBOARD_ORIGIN: DASHBOARD_URL,
  PUBLIC_API_URL: API_URL,
  PORT: String(API_PORT),
  STORAGE_DRIVER: "local",
  EMAIL_DRIVER: "console",
  BILLING_DISABLED: "true",
  // Sign in with a 6-digit code read from BACKEND_LOG.
  AUTH_EMAIL_MODE: "code",
  AUTH_ALLOWED_EMAIL_DOMAINS: COMPANY_DOMAIN,
  // Azure DevOps goes to the fake, which accepts the token "fake-pat".
  INTEGRATIONS_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
  AZURE_DEVOPS_URL: FAKE_ADO_URL,
  // Slack goes to the fake too: its consent screen, API and events.
  SLACK_URL: FAKE_SLACK_URL,
  SLACK_CLIENT_ID: FAKE_SLACK_APP.clientId,
  SLACK_CLIENT_SECRET: FAKE_SLACK_APP.clientSecret,
  SLACK_SIGNING_SECRET: FAKE_SLACK_APP.signingSecret,
  LINEAR_API_URL: FAKE_LINEAR_URL,
  LINEAR_CLIENT_ID: FAKE_LINEAR_APP.clientId,
  LINEAR_CLIENT_SECRET: FAKE_LINEAR_APP.clientSecret,
  LINEAR_WEBHOOK_SECRET: FAKE_LINEAR_APP.webhookSecret,
  // Jira goes to the fake: Atlassian's sign-in and API both.
  JIRA_AUTH_URL: FAKE_JIRA_URL,
  JIRA_API_URL: FAKE_JIRA_URL,
  JIRA_CLIENT_ID: FAKE_JIRA_APP.clientId,
  JIRA_CLIENT_SECRET: FAKE_JIRA_APP.clientSecret,
  // Shortcut goes to the fake: its API, story pages and webhooks.
  SHORTCUT_URL: FAKE_SHORTCUT_URL,
  // GitLab goes to the fake too: its sign-in screen, API and project hooks.
  GITLAB_URL: FAKE_GITLAB_URL,
  GITLAB_CLIENT_ID: "fake-client-id",
  GITLAB_CLIENT_SECRET: "fake-client-secret",
  // ClickUp goes to the fake: its sign-in page, API, task pages and webhooks.
  CLICKUP_URL: FAKE_CLICKUP_URL,
  CLICKUP_CLIENT_ID: FAKE_CLICKUP_APP.clientId,
  CLICKUP_CLIENT_SECRET: FAKE_CLICKUP_APP.clientSecret,
  // Trello goes to the fake: its consent screen, token endpoint, API, card
  // pages and webhooks.
  TRELLO_URL: FAKE_TRELLO_URL,
  TRELLO_CLIENT_ID: FAKE_TRELLO_APP.clientId,
  TRELLO_CLIENT_SECRET: FAKE_TRELLO_APP.clientSecret,
  // Asana goes to the fake: its authorize page, token endpoint, API, task
  // pages and webhooks (which call the backend for the handshake).
  ASANA_URL: FAKE_ASANA_URL,
  ASANA_CLIENT_ID: FAKE_ASANA_APP.clientId,
  ASANA_CLIENT_SECRET: FAKE_ASANA_APP.clientSecret,
  // Zendesk goes to the fake, for every subdomain: its sign-in screen, API,
  // ticket pages, webhooks and triggers.
  ZENDESK_URL: FAKE_ZENDESK_URL,
  ZENDESK_CLIENT_ID: FAKE_ZENDESK_APP.clientId,
  ZENDESK_CLIENT_SECRET: FAKE_ZENDESK_APP.clientSecret,
  // Intercom goes to the fake: its install screen, API, inbox and webhook.
  INTERCOM_URL: FAKE_INTERCOM_URL,
  INTERCOM_CLIENT_ID: FAKE_INTERCOM_APP.clientId,
  INTERCOM_CLIENT_SECRET: FAKE_INTERCOM_APP.clientSecret,
  // Notion goes to the fake: its authorize page, token endpoint, API, pages
  // and the webhook subscription's events.
  NOTION_URL: FAKE_NOTION_URL,
  NOTION_CLIENT_ID: FAKE_NOTION_APP.clientId,
  NOTION_CLIENT_SECRET: FAKE_NOTION_APP.clientSecret,
  NOTION_WEBHOOK_TOKEN: FAKE_NOTION_APP.webhookToken,
  // monday.com goes to the fake: its authorize page, token endpoint, API,
  // item pages and board webhooks (which call the backend for the challenge).
  MONDAY_URL: FAKE_MONDAY_URL,
  MONDAY_CLIENT_ID: FAKE_MONDAY_APP.clientId,
  MONDAY_CLIENT_SECRET: FAKE_MONDAY_APP.clientSecret,
  MONDAY_SIGNING_SECRET: FAKE_MONDAY_APP.signingSecret,
  // Basecamp goes to the fake: Launchpad's authorize page and token
  // endpoint, the API, to-do pages and project webhooks.
  BASECAMP_URL: FAKE_BASECAMP_URL,
  BASECAMP_CLIENT_ID: FAKE_BASECAMP_APP.clientId,
  BASECAMP_CLIENT_SECRET: FAKE_BASECAMP_APP.clientSecret,
  // Wrike goes to the fake: the sign-in page and token endpoint, the API
  // (the token names the fake as its host), task pages and folder webhooks.
  WRIKE_URL: FAKE_WRIKE_URL,
  WRIKE_CLIENT_ID: FAKE_WRIKE_APP.clientId,
  WRIKE_CLIENT_SECRET: FAKE_WRIKE_APP.clientSecret,
  // Teamwork goes to the fake: the sign-in page and token endpoint, the API
  // (the installation names the fake as its site), task pages and webhooks.
  TEAMWORK_URL: FAKE_TEAMWORK_URL,
  TEAMWORK_CLIENT_ID: FAKE_TEAMWORK_APP.clientId,
  TEAMWORK_CLIENT_SECRET: FAKE_TEAMWORK_APP.clientSecret,
  // Webhooks go to a receiver on localhost, which a shared deployment refuses.
  WEBHOOKS_ALLOW_PRIVATE_URLS: "true",
};

/** The fake Slack: the same app, and where its "Remove app" sends the event. */
export const fakeSlackEnv: Record<string, string> = {
  FAKE_SLACK_PORT: String(FAKE_SLACK_PORT),
  FAKE_SLACK_CLIENT_ID: FAKE_SLACK_APP.clientId,
  FAKE_SLACK_CLIENT_SECRET: FAKE_SLACK_APP.clientSecret,
  FAKE_SLACK_SIGNING_SECRET: FAKE_SLACK_APP.signingSecret,
  FAKE_SLACK_EVENTS_URL: `${API_URL}/webhooks/slack`,
};

/** The fake Jira: the same app. */
export const fakeJiraEnv: Record<string, string> = {
  FAKE_JIRA_PORT: String(FAKE_JIRA_PORT),
  FAKE_JIRA_CLIENT_ID: FAKE_JIRA_APP.clientId,
  FAKE_JIRA_CLIENT_SECRET: FAKE_JIRA_APP.clientSecret,
};

/** The backend from parts: the same database and settings, on its own port
 *  and in front of its own dashboard. */
export const partsBackendEnv: Record<string, string> = {
  ...backendEnv,
  AUTH_URL: `${PARTS_API_URL}/api/auth`,
  DASHBOARD_ORIGIN: PARTS_DASHBOARD_URL,
  PUBLIC_API_URL: PARTS_API_URL,
  PORT: String(PARTS_API_PORT),
};
