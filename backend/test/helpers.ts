import { encode } from "@auth/core/jwt";
import type { BillingPeriod, PlanId, SubscriptionStatus, TeamRole } from "@tellfix/shared";

import { generateProjectKey } from "../src/lib/projectKey.ts";
import type {
  AsanaDestinationConfig,
  AzureDevopsDestinationConfig,
  BasecampDestinationConfig,
  ClickupDestinationConfig,
  IntercomDestinationConfig,
  ZendeskDestinationConfig,
  TrelloDestinationConfig,
  WrikeDestinationConfig,
  TeamworkDestinationConfig,
  MondayDestinationConfig,
  NotionDestinationConfig,
  GithubDestinationConfig,
  GitlabDestinationConfig,
  LinearDestinationConfig,
  ShortcutDestinationConfig,
  SlackDestinationConfig,
} from "@tellfix/shared";

import { hashToken, newToken } from "../src/auth/tokens.ts";
import { sealWebhookSecret as sealAsanaWebhookSecret } from "../src/integrations/asana.ts";
import { patExternalId } from "../src/integrations/azure-devops.ts";
import { sealWebhookSecret } from "../src/integrations/clickup.ts";
import { sealWebhookSecret as sealZendeskSecret } from "../src/integrations/zendesk.ts";
import { gitlabExternalId, gitlabLabel, sealGitlabCredentials } from "../src/integrations/gitlab.ts";
import { sealLinearTokens } from "../src/integrations/linear.ts";
import { sealShortcut, type ShortcutCredentials } from "../src/integrations/shortcut.ts";
import { webhookKeyHash } from "../src/integrations/basecamp.ts";
import { sealStoredTokens } from "../src/integrations/oauth-tokens.ts";
import { sealWrikeTokens, webhookKeyHash as wrikeKeyHash } from "../src/integrations/wrike.ts";
import { sealTeamworkGrant } from "../src/integrations/teamwork.ts";
import { sealToken } from "../src/integrations/tokens.ts";
import { getStore, type NewIssue } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";

// Seed data through the Store, so the same tests run against every store.

// Auth.js jwt session cookie name on http/localhost (no __Secure- prefix).
const COOKIE_NAME = "authjs.session-token";

/** Mint a real Auth.js session cookie so verifyAuth() resolves this user.
 *  `email` matters for anything that keys off the address (billing exemptions). */
export async function authCookie(userId: string, email?: string): Promise<string> {
  // A session carries its user's own address, as a real sign-in's does: the
  // trial is keyed by it. "test@local" for an id with no user behind it.
  const address = email ?? (await getStore().auth.adapter().getUser?.(userId))?.email ?? "test@local";
  const token = await encode({
    salt: COOKIE_NAME,
    secret: testEnv.AUTH_SECRET!,
    token: { sub: userId, name: "Test User", email: address },
  });
  return `${COOKIE_NAME}=${token}`;
}

/** An API token of `userId`'s, as `tellfix login` leaves one, and the header
 *  that sends it. */
export async function makeToken(userId: string, over: { kind?: "cli" | "personal"; expiresAt?: Date | null } = {}) {
  const token = newToken();
  const row = await getStore().tokens.create({
    userId,
    kind: over.kind ?? "cli",
    name: "test machine",
    tokenHash: await hashToken(token),
    expiresAt: over.expiresAt ?? null,
  });
  return { token, id: row.id, headers: { authorization: `Bearer ${token}` } };
}

/**
 * A customer. Comes with an active subscription by default, because since the
 * paywall landed that is what an ordinary user of this product is - without one
 * every route past /api/me answers 402 and the test would be asserting against
 * the paywall rather than the behaviour it means to cover.
 *
 * Pass `{ subscribed: false }` for the billing tests, which are the ones that
 * care about the unpaid state.
 */
export async function makeUser(
  email = `u-${crypto.randomUUID()}@test.local`,
  opts: { subscribed?: boolean; name?: string } = {},
) {
  const adapter = getStore().auth.adapter();
  const user = await adapter.createUser!({
    id: crypto.randomUUID(),
    email,
    emailVerified: null,
    name: opts.name ?? "Test",
  });
  if (opts.subscribed !== false) await subscribeUser(user.id);
  return user;
}

/** Give an Account an active subscription, so it gets past requireSubscription.
 *  Seeded as the checkout webhook would record it. */
export async function subscribeUser(
  userId: string,
  status: SubscriptionStatus = "active",
  over: { plan?: PlanId; period?: BillingPeriod } = {},
) {
  await getStore().billing.applySubscriptionEvent({
    eventId: `seed_${crypto.randomUUID()}`,
    eventType: "test.seed",
    change: {
      dodoSubscriptionId: `sub_${crypto.randomUUID()}`,
      status,
      currentPeriodEnd: null,
      sentAt: new Date(0),
      create: {
        userId,
        dodoCustomerId: "cus_test",
        dodoProductId: "pdt_test",
        plan: over.plan ?? "pro",
        period: over.period ?? "monthly",
      },
    },
  });
}

/** Give an Account a trial record with explicit start/end timestamps. */
export async function seedTrial(user: { id: string; email: string }, opts: { startedAt?: Date; endsAt?: Date } = {}) {
  const now = Date.now();
  const startedAt = opts.startedAt ?? new Date(now);
  const endsAt = opts.endsAt ?? new Date(startedAt.getTime() + 14 * 24 * 60 * 60 * 1000);
  return getStore().billing.ensureTrial(user.id, user.email, startedAt, endsAt);
}

/** Give an Account an already-expired 14-day trial, so it hits the paywall. */
export async function expireTrial(user: { id: string; email: string }) {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  return seedTrial(user, { startedAt: new Date(now - 15 * day), endsAt: new Date(now - day) });
}

/** A Team with `ownerId` as its Owner. */
export async function makeTeam(ownerId: string, name = "Test Team") {
  return getStore().teams.create({ name, ownerId });
}

/** The Team `userId` owns, made on first use: what a user's first project
 *  creates through the API. */
export async function teamOf(userId: string): Promise<string> {
  const owned = (await getStore().teams.listForUser(userId)).find((t) => t.role === "owner");
  return owned?.id ?? (await makeTeam(userId)).id;
}

/** Puts `userId` in the Team with `role`. */
export async function addMember(teamId: string, userId: string, role: TeamRole = "member") {
  const store = getStore();
  const user = (await store.auth.adapter().getUser!(userId))!;
  const invite = await store.teams.createInvite({
    teamId,
    email: user.email,
    role: role === "owner" ? "admin" : role,
    invitedBy: null,
    expiresAt: new Date(Date.now() + 60_000),
  });
  await store.teams.acceptInvite(invite.id, userId, new Date());
  if (role === "owner") await store.teams.setRole(teamId, userId, "owner");
}

/** A project in the Team `userId` owns (see teamOf). */
export async function makeProject(userId: string, allowedOrigins: string[] = []) {
  return makeTeamProject(await teamOf(userId), allowedOrigins);
}

export async function makeTeamProject(teamId: string, allowedOrigins: string[] = []) {
  return getStore().projects.create({ teamId, name: "Test Project", key: generateProjectKey(), allowedOrigins });
}

export async function makeIssue(projectId: string, over: Partial<NewIssue> = {}) {
  const id = over.id ?? crypto.randomUUID();
  await getStore().issues.create({
    projectId,
    kind: "bug",
    importance: null,
    text: null,
    screenshotKey: `${projectId}/issue/screenshot.png`,
    cropKey: null,
    videoKey: null,
    videoMime: null,
    videoTranscriptStatus: null,
    sessionKey: null,
    eventsKey: null,
    crashKey: null,
    crash: null,
    audioKey: null,
    audioMime: null,
    audioTranscriptStatus: null,
    region: { x: 0, y: 0, width: 10, height: 10 },
    metadata: {
      url: "https://host/app",
      title: "App",
      viewport: { width: 1, height: 1 },
      devicePixelRatio: 1,
      userAgent: "x",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    },
    ...over,
    id,
  });
  return (await getStore().issues.get(id))!;
}

/** A GitHub App connection for the Team `userId` owns (see teamOf). */
export async function makeConnection(userId: string, externalId = "4242", label = "acme") {
  const teamId = await teamOf(userId);
  return getStore().integrations.saveConnection({
    teamId,
    provider: "github",
    externalId,
    label,
    auth: "app",
    credentials: null,
  });
}

/** An Azure DevOps token connection for the Team `userId` owns, sealed as the route seals it. */
export async function makeAzureDevopsConnection(userId: string, token = "fake-pat", organization = "acme") {
  const identity = {
    teamId: await teamOf(userId),
    provider: "azure-devops" as const,
    externalId: patExternalId(organization),
  };
  return getStore().integrations.saveConnection({
    ...identity,
    label: organization,
    auth: "pat",
    credentials: await sealToken(testEnv.INTEGRATIONS_ENCRYPTION_KEY!, identity, token),
  });
}

export async function makeDestination(
  projectId: string,
  connectionId: string,
  over: { config?: GithubDestinationConfig; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId,
    provider: "github",
    config: { owner: "acme", repo: "web", labels: [] },
    enabled: true,
    ...over,
  });
}

/** What the fake Azure DevOps (test/azure-devops-fake.ts) accepts: bugs to the
 *  current sprint, feature requests to the backlog as User Stories. */
export const ADO_CONFIG: AzureDevopsDestinationConfig = {
  organization: "acme",
  project: { id: "p-1", name: "Web" },
  team: { id: "t-1", name: "Web Team" },
  areaPath: "Web\\Checkout",
  bug: {
    type: "Bug",
    iteration: { kind: "current" },
    tags: ["tellfix"],
    priority: 2,
    fields: [],
    bodyField: "Microsoft.VSTS.TCM.ReproSteps",
    systemInfoField: "Microsoft.VSTS.TCM.SystemInfo",
  },
  feature: {
    type: "User Story",
    iteration: { kind: "backlog", path: "Web" },
    tags: ["tellfix", "feature-request"],
    priority: 3,
    fields: [],
    bodyField: "System.Description",
  },
};

export async function makeAzureDevopsDestination(
  projectId: string,
  connectionId: string,
  over: { config?: AzureDevopsDestinationConfig; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId,
    provider: "azure-devops",
    config: ADO_CONFIG,
    enabled: true,
    ...over,
  });
}

/** A Slack workspace connection for the Team `userId` owns, its bot token
 *  sealed as the callback seals it. The defaults are the fake's workspace and
 *  the token it accepts (test/slack-fake.ts). */
export async function makeSlackConnection(userId: string, token = "xoxb-fake-token", workspace = "T0ACME") {
  const identity = { teamId: await teamOf(userId), provider: "slack" as const, externalId: workspace };
  return getStore().integrations.saveConnection({
    ...identity,
    label: "Acme",
    auth: "oauth",
    credentials: await sealToken(testEnv.INTEGRATIONS_ENCRYPTION_KEY!, identity, token),
  });
}

/** Bugs to #bugs, feature requests to #ideas: channels the fake Slack has. */
export const SLACK_CONFIG: SlackDestinationConfig = {
  channel: { id: "C0BUGS", name: "bugs" },
  featureChannel: { id: "C0IDEAS", name: "ideas" },
};

export async function makeSlackDestination(
  projectId: string,
  connectionId: string,
  over: { config?: SlackDestinationConfig; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId,
    provider: "slack",
    config: SLACK_CONFIG,
    enabled: true,
    ...over,
  });
}

/** A Linear connection for the Team `userId` owns, sealed as the route seals
 *  it. `expiresAt` in the past makes the next call refresh first. */
export async function makeLinearConnection(
  userId: string,
  tokens: { accessToken?: string; refreshToken?: string; expiresAt?: number } = {},
  organization = "org-acme",
) {
  const identity = { teamId: await teamOf(userId), provider: "linear" as const, externalId: organization };
  const settings = testDeps.integrations.linear!;
  return getStore().integrations.saveConnection({
    ...identity,
    label: "Acme",
    auth: "oauth",
    credentials: await sealLinearTokens(settings, identity, {
      accessToken: tokens.accessToken ?? "lin_oauth_fake",
      refreshToken: tokens.refreshToken ?? "lin_refresh_fake",
      expiresAt: tokens.expiresAt ?? Date.now() + 86_400_000,
      scopes: ["read", "issues:create", "comments:create"],
    }),
  });
}

/** Bugs into Web's triage with the Bug label, feature requests into its
 *  backlog with Feature, both in the Launch project: what the fake Linear has. */
export const LINEAR_CONFIG: LinearDestinationConfig = {
  team: { id: "team-web", name: "Web", key: "WEB" },
  project: { id: "proj-launch", name: "Launch" },
  bug: { labels: [{ id: "lab-bug", name: "Bug" }], state: { id: "st-triage", name: "Triage" } },
  feature: { labels: [{ id: "lab-feature", name: "Feature" }], state: { id: "st-backlog", name: "Backlog" } },
};

export async function makeLinearDestination(
  projectId: string,
  connectionId: string,
  over: { config?: LinearDestinationConfig; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId,
    provider: "linear",
    config: LINEAR_CONFIG,
    enabled: true,
    ...over,
  });
}

/** A Shortcut workspace connection for the Team `userId` owns, sealed as the
 *  route seals it. The defaults are the fake's workspace and the token it
 *  accepts (test/shortcut-fake.ts). */
export async function makeShortcutConnection(userId: string, over: Partial<ShortcutCredentials> = {}) {
  const identity = { teamId: await teamOf(userId), provider: "shortcut" as const, externalId: "ws-acme" };
  const creds: ShortcutCredentials = {
    token: "sc-fake-token",
    slug: "acme",
    pastSlugs: [],
    webhookSecret: "sc-webhook-secret",
    webhookRegistered: true,
    ...over,
  };
  const conn = await getStore().integrations.saveConnection({
    ...identity,
    label: "Acme",
    auth: "pat",
    credentials: await sealShortcut({ encryptionKey: testEnv.INTEGRATIONS_ENCRYPTION_KEY! }, identity, creds),
  });
  return { ...conn, creds };
}

/** New stories in Engineering's Ready for Dev, done in Done: the fake's. */
export const SHORTCUT_CONFIG: ShortcutDestinationConfig = {
  workflow: { id: 500000010, name: "Engineering" },
  state: { id: 500000011, name: "Ready for Dev" },
  doneState: { id: 500000013, name: "Done" },
  group: { id: "g-web", name: "Web" },
  labels: ["tellfix"],
};

export async function makeShortcutDestination(
  projectId: string,
  connectionId: string,
  over: { config?: ShortcutDestinationConfig; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId,
    provider: "shortcut",
    config: SHORTCUT_CONFIG,
    enabled: true,
    ...over,
  });
}

/** A GitLab connection for the Team `userId` owns, sealed as the routes seal
 *  it: gitlab.com through OAuth unless `server` is given, which makes it one
 *  with a pasted token. `expiresAt` in the past makes the next call refresh. */
export async function makeGitlabConnection(
  userId: string,
  opts: {
    server?: string;
    user?: { id: number; username: string };
    accessToken?: string;
    refreshToken?: string;
    expiresAt?: number;
  } = {},
) {
  const server = opts.server ?? "https://gitlab.com";
  const user = opts.user ?? { id: 41, username: "ana" };
  const pat = opts.server !== undefined;
  const identity = {
    teamId: await teamOf(userId),
    provider: "gitlab" as const,
    externalId: gitlabExternalId(server, user.id),
  };
  return getStore().integrations.saveConnection({
    ...identity,
    label: gitlabLabel(server, user.username),
    auth: pat ? "pat" : "oauth",
    credentials: await sealGitlabCredentials(
      testDeps.integrations.gitlab!,
      identity,
      server,
      pat
        ? { accessToken: opts.accessToken ?? "glpat-acme-own" }
        : {
            accessToken: opts.accessToken ?? "gl-oauth-1",
            refreshToken: opts.refreshToken ?? "gl-refresh-1",
            expiresAt: opts.expiresAt ?? Date.now() + 7_200_000,
          },
    ),
  });
}

/** A ClickUp connection for the Team `userId` owns, its token sealed as the
 *  callback seals it. The defaults are the fake's user and the token it
 *  accepts (test/clickup-fake.ts). */
export async function makeClickupConnection(userId: string, token = "cu-fake-token", externalId = "183") {
  return getStore().integrations.saveConnection({
    teamId: await teamOf(userId),
    provider: "clickup",
    externalId,
    label: "Acme",
    auth: "oauth",
    credentials: await sealToken(
      testEnv.INTEGRATIONS_ENCRYPTION_KEY!,
      { teamId: await teamOf(userId), provider: "clickup", externalId },
      token,
    ),
  });
}

/** Bugs labelled bug, feature requests feature, into acme/web (id 7), the
 *  project the fake GitLab has, with sync on and no hook yet. */
export const GITLAB_CONFIG: GitlabDestinationConfig = {
  project: { id: 7, pathWithNamespace: "acme/web" },
  labels: ["bug"],
  featureLabels: ["feature"],
};

export async function makeGitlabDestination(
  projectId: string,
  connectionId: string,
  over: { config?: GitlabDestinationConfig; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId,
    provider: "gitlab",
    config: GITLAB_CONFIG,
    enabled: true,
    ...over,
  });
}

/** The fake's Bugs list in Product / Engineering: new tasks in "to do",
 *  done in "complete". */
export const CLICKUP_CONFIG: ClickupDestinationConfig = {
  workspace: { id: "108", name: "Acme" },
  space: { id: "s1", name: "Product" },
  folder: { id: "f1", name: "Engineering" },
  list: { id: "900100", name: "Bugs" },
  doneStatus: "complete",
  tags: ["tellfix"],
};

/** A ClickUp destination; with `webhook`, its webhook's id and secret,
 *  sealed as the route seals them. */
export async function makeClickupDestination(
  projectId: string,
  conn: { id: string; teamId: string; externalId: string },
  over: {
    config?: Partial<ClickupDestinationConfig>;
    enabled?: boolean;
    webhook?: { id: string; secret: string };
  } = {},
) {
  const webhook = over.webhook && {
    id: over.webhook.id,
    secret: await sealWebhookSecret(
      { clientId: "", clientSecret: "", encryptionKey: testEnv.INTEGRATIONS_ENCRYPTION_KEY! },
      { teamId: conn.teamId, provider: "clickup", externalId: conn.externalId },
      projectId,
      over.webhook.secret,
    ),
  };
  return getStore().integrations.saveDestination({
    projectId,
    connectionId: conn.id,
    provider: "clickup",
    config: { ...CLICKUP_CONFIG, ...over.config, ...(webhook && { webhook }) },
    enabled: over.enabled ?? true,
  });
}

/** A Zendesk connection to the `acme` account for the Team `userId` owns,
 *  its token sealed as the callback seals it. The defaults are the token
 *  the fake accepts (test/zendesk-fake.ts). */
export async function makeZendeskConnection(userId: string, token = "zd-fake-token", subdomain = "acme") {
  const teamId = await teamOf(userId);
  return getStore().integrations.saveConnection({
    teamId,
    provider: "zendesk",
    externalId: subdomain,
    label: `${subdomain}.zendesk.com`,
    auth: "oauth",
    credentials: await sealToken(
      testEnv.INTEGRATIONS_ENCRYPTION_KEY!,
      { teamId, provider: "zendesk", externalId: subdomain },
      token,
    ),
  });
}

export const ZENDESK_CONFIG: ZendeskDestinationConfig = { subdomain: "acme", tags: [] };

/** A Zendesk destination; with `webhook`, its webhook's and trigger's ids
 *  and its secret, sealed as the route seals it. */
export async function makeZendeskDestination(
  projectId: string,
  conn: { id: string; teamId: string; externalId: string },
  over: {
    config?: Partial<ZendeskDestinationConfig>;
    enabled?: boolean;
    webhook?: { id: string; triggerId: string; secret: string };
  } = {},
) {
  const webhook = over.webhook && {
    id: over.webhook.id,
    triggerId: over.webhook.triggerId,
    secret: await sealZendeskSecret(
      { clientId: "", clientSecret: "", encryptionKey: testEnv.INTEGRATIONS_ENCRYPTION_KEY! },
      { teamId: conn.teamId, provider: "zendesk", externalId: conn.externalId },
      projectId,
      over.webhook.secret,
    ),
  };
  return getStore().integrations.saveDestination({
    projectId,
    connectionId: conn.id,
    provider: "zendesk",
    config: { ...ZENDESK_CONFIG, subdomain: conn.externalId, ...over.config, ...(webhook && { webhook }) },
    enabled: over.enabled ?? true,
  });
}

/** An Intercom connection to the fake's workspace (`ws1`) for the Team
 *  `userId` owns, its token sealed as the callback seals it. */
export async function makeIntercomConnection(userId: string, token = "ic-fake-token", workspaceId = "ws1") {
  const teamId = await teamOf(userId);
  return getStore().integrations.saveConnection({
    teamId,
    provider: "intercom",
    externalId: workspaceId,
    label: "Acme",
    auth: "oauth",
    credentials: await sealToken(
      testEnv.INTEGRATIONS_ENCRYPTION_KEY!,
      { teamId, provider: "intercom", externalId: workspaceId },
      token,
    ),
  });
}

export const INTERCOM_CONFIG: IntercomDestinationConfig = {
  workspace: { id: "ws1", name: "Acme" },
  admin: { id: "991", name: "Grace Hopper" },
};

export async function makeIntercomDestination(
  projectId: string,
  connectionId: string,
  over: { config?: Partial<IntercomDestinationConfig>; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId,
    provider: "intercom",
    config: { ...INTERCOM_CONFIG, ...over.config },
    enabled: over.enabled ?? true,
  });
}

/** An issue's deliveries once none is pending: delivery runs after the
 *  response, so a test waits for it. */
export async function settled(issueId: string, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const rows = await stored.deliveries(issueId);
    if (rows.length > 0 && rows.every((r) => r.status !== "pending")) return rows;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`delivery for ${issueId} did not settle`);
}

/** What the widget captures on a page, for a report sent to /ingest: an
 *  invoice page, a signed-in End-user, a field and a console error. */
export const REPORT_METADATA = {
  url: "https://app.fabrikam.example/invoices/7",
  title: "Invoice 7",
  viewport: { width: 1440, height: 900 },
  devicePixelRatio: 2,
  userAgent: "Mozilla/5.0 Chrome/130",
  language: "en-US",
  timezone: "America/New_York",
  consoleErrors: ["TypeError: total is undefined"],
  identity: { id: "u-9", name: "Ana Lima", email: "ana@fabrikam.example" },
  fields: [{ label: "Organization", value: "Fabrikam Retail" }],
};

/** A Trello connection for the Team `userId` owns, its tokens sealed as the
 *  callback seals them. The defaults are the fake's member and the tokens it
 *  accepts (test/trello-fake.ts), good for an hour. */
export async function makeTrelloConnection(
  userId: string,
  tokens: { accessToken?: string; refreshToken?: string; expiresAt?: number } = {},
  externalId = "5f0member",
) {
  const identity = { teamId: await teamOf(userId), provider: "trello" as const, externalId };
  return getStore().integrations.saveConnection({
    ...identity,
    label: "Ada Lovelace",
    auth: "oauth",
    credentials: await sealStoredTokens(testEnv.INTEGRATIONS_ENCRYPTION_KEY!, identity, {
      accessToken: tokens.accessToken ?? "tr-access-1",
      refreshToken: tokens.refreshToken ?? "tr-refresh-1",
      expiresAt: tokens.expiresAt ?? Date.now() + 3_600_000,
    }),
  });
}

/** The fake's Product board: new cards in To do, done in Done, labelled bug. */
export const TRELLO_CONFIG: TrelloDestinationConfig = {
  board: { id: "b-product", name: "Product" },
  list: { id: "l-todo", name: "To do" },
  doneList: { id: "l-done", name: "Done" },
  labels: [{ id: "lb-bug", name: "bug", color: "red" }],
};

export function makeTrelloDestination(
  projectId: string,
  conn: { id: string },
  over: { config?: Partial<TrelloDestinationConfig>; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId: conn.id,
    provider: "trello",
    config: { ...TRELLO_CONFIG, ...over.config },
    enabled: over.enabled ?? true,
  });
}

/** An Asana connection for the Team `userId` owns, its tokens sealed as the
 *  callback seals them. The defaults are the fake's user and the tokens it
 *  accepts (test/asana-fake.ts), good for an hour. */
export async function makeAsanaConnection(
  userId: string,
  tokens: { accessToken?: string; refreshToken?: string; expiresAt?: number } = {},
  externalId = "1100",
) {
  const identity = { teamId: await teamOf(userId), provider: "asana" as const, externalId };
  return getStore().integrations.saveConnection({
    ...identity,
    label: "Ada Lovelace",
    auth: "oauth",
    credentials: await sealStoredTokens(testEnv.INTEGRATIONS_ENCRYPTION_KEY!, identity, {
      accessToken: tokens.accessToken ?? "as-access-1",
      refreshToken: tokens.refreshToken ?? "as-refresh-1",
      expiresAt: tokens.expiresAt ?? Date.now() + 3_600_000,
    }),
  });
}

/** The fake's Website project in the Fabrikam workspace, new tasks in Inbox. */
export const ASANA_CONFIG: AsanaDestinationConfig = {
  workspace: { id: "1001", name: "Fabrikam" },
  project: { id: "2001", name: "Website" },
  section: { id: "2101", name: "Inbox" },
};

export async function makeAsanaDestination(
  projectId: string,
  conn: { id: string; teamId: string; externalId: string },
  over: {
    config?: Partial<AsanaDestinationConfig>;
    enabled?: boolean;
    webhook?: { id: string; key: string; secret: string };
  } = {},
) {
  const webhook = over.webhook && {
    id: over.webhook.id,
    key: over.webhook.key,
    secret: await sealAsanaWebhookSecret(
      { clientId: "", clientSecret: "", encryptionKey: testEnv.INTEGRATIONS_ENCRYPTION_KEY! },
      { teamId: conn.teamId, provider: "asana", externalId: conn.externalId },
      projectId,
      over.webhook.secret,
    ),
  };
  return getStore().integrations.saveDestination({
    projectId,
    connectionId: conn.id,
    provider: "asana",
    config: { ...ASANA_CONFIG, ...over.config, ...(webhook && { webhook }) },
    enabled: over.enabled ?? true,
  });
}

/** A Notion connection for the Team `userId` owns, its tokens sealed as the
 *  callback seals them. The defaults are the fake's workspace and the tokens
 *  it accepts (test/notion-fake.ts), good for an hour. */
export async function makeNotionConnection(
  userId: string,
  tokens: { accessToken?: string; refreshToken?: string; expiresAt?: number } = {},
  externalId = "0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e",
) {
  const identity = { teamId: await teamOf(userId), provider: "notion" as const, externalId };
  return getStore().integrations.saveConnection({
    ...identity,
    label: "Fabrikam HQ",
    auth: "oauth",
    credentials: await sealStoredTokens(testEnv.INTEGRATIONS_ENCRYPTION_KEY!, identity, {
      accessToken: tokens.accessToken ?? "no-access-1",
      refreshToken: tokens.refreshToken ?? "no-refresh-1",
      expiresAt: tokens.expiresAt ?? Date.now() + 3_600_000,
    }),
  });
}

/** The fake's Bugs data source, mapped: Name, Status (Done is done, new pages
 *  start Not started), Kind and Importance. */
export const NOTION_CONFIG: NotionDestinationConfig = {
  workspace: { id: "0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e", name: "Fabrikam HQ" },
  dataSource: { id: "11111111-2222-4333-8444-555555555555", name: "Bugs" },
  title: { id: "title", name: "Name", type: "title" },
  status: {
    property: { id: "st%3A", name: "Status", type: "status" },
    done: { id: "o-done", name: "Done" },
    open: { id: "o-new", name: "Not started" },
  },
  kind: { id: "kd", name: "Kind", type: "select" },
  importance: { id: "im", name: "Importance", type: "multi_select" },
};

export function makeNotionDestination(
  projectId: string,
  conn: { id: string },
  over: { config?: Partial<NotionDestinationConfig>; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId: conn.id,
    provider: "notion",
    config: { ...NOTION_CONFIG, ...over.config },
    enabled: over.enabled ?? true,
  });
}

/** A monday.com connection for the Team `userId` owns, its tokens sealed as
 *  the callback seals them. The defaults are the fake's account and the
 *  tokens it accepts (test/monday-fake.ts), good for a day. */
export async function makeMondayConnection(
  userId: string,
  tokens: { accessToken?: string; refreshToken?: string; expiresAt?: number } = {},
  externalId = "9001",
) {
  const identity = { teamId: await teamOf(userId), provider: "monday" as const, externalId };
  return getStore().integrations.saveConnection({
    ...identity,
    label: "Fabrikam",
    auth: "oauth",
    credentials: await sealStoredTokens(testEnv.INTEGRATIONS_ENCRYPTION_KEY!, identity, {
      accessToken: tokens.accessToken ?? "mon-access-1",
      refreshToken: tokens.refreshToken ?? "mon-refresh-1",
      expiresAt: tokens.expiresAt ?? Date.now() + 86_400_000,
    }),
  });
}

/** The fake's Bugs board, new items in New, done when Status is Done. */
export const MONDAY_CONFIG: MondayDestinationConfig = {
  account: { id: "9001", name: "Fabrikam", slug: "fabrikam" },
  board: { id: "4001", name: "Bugs" },
  group: { id: "topics", name: "New" },
  status: {
    column: { id: "status", name: "Status" },
    done: { id: 1, name: "Done" },
    open: { id: 0, name: "Working on it" },
  },
};

export async function makeMondayDestination(
  projectId: string,
  conn: { id: string },
  over: { config?: Partial<MondayDestinationConfig>; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId: conn.id,
    provider: "monday",
    config: { ...MONDAY_CONFIG, ...over.config },
    enabled: over.enabled ?? true,
  });
}

/** A Basecamp connection for the Team `userId` owns, its tokens sealed as
 *  the callback seals them. The defaults are the fake's identity and the
 *  tokens it accepts (test/basecamp-fake.ts), good for two weeks. */
export async function makeBasecampConnection(
  userId: string,
  tokens: { accessToken?: string; refreshToken?: string; expiresAt?: number } = {},
  externalId = "1100",
) {
  const identity = { teamId: await teamOf(userId), provider: "basecamp" as const, externalId };
  return getStore().integrations.saveConnection({
    ...identity,
    label: "Ada Lovelace",
    auth: "oauth",
    credentials: await sealStoredTokens(testEnv.INTEGRATIONS_ENCRYPTION_KEY!, identity, {
      accessToken: tokens.accessToken ?? "bc-access-1",
      refreshToken: tokens.refreshToken ?? "bc-refresh-1",
      expiresAt: tokens.expiresAt ?? Date.now() + 1_209_600_000,
    }),
  });
}

/** The fake's Website project in the Fabrikam account, new to-dos in Bugs. */
export const BASECAMP_CONFIG: BasecampDestinationConfig = {
  account: { id: "999", name: "Fabrikam" },
  project: { id: "2001", name: "Website" },
  todolist: { id: "2101", name: "Bugs" },
};

export function makeBasecampDestination(
  projectId: string,
  conn: { id: string },
  over: { config?: Partial<BasecampDestinationConfig>; enabled?: boolean; webhook?: { id: string; key: string } } = {},
) {
  const webhook = over.webhook && { id: over.webhook.id, keyHash: webhookKeyHash(over.webhook.key) };
  return getStore().integrations.saveDestination({
    projectId,
    connectionId: conn.id,
    provider: "basecamp",
    config: { ...BASECAMP_CONFIG, ...over.config, ...(webhook && { webhook }) },
    enabled: over.enabled ?? true,
  });
}

/** A Wrike connection for the Team `userId` owns, its tokens sealed as the
 *  callback seals them, with the data centre's host. The defaults are the
 *  fake's user and the tokens it accepts (test/wrike-fake.ts), good for an hour. */
export async function makeWrikeConnection(
  userId: string,
  tokens: { accessToken?: string; refreshToken?: string; expiresAt?: number; host?: string } = {},
  externalId = "IEAAAFAB:KUAAAADA",
) {
  const identity = { teamId: await teamOf(userId), provider: "wrike" as const, externalId };
  return getStore().integrations.saveConnection({
    ...identity,
    label: "Ada Lovelace (Fabrikam)",
    auth: "oauth",
    credentials: await sealWrikeTokens({ encryptionKey: testEnv.INTEGRATIONS_ENCRYPTION_KEY! }, identity, {
      accessToken: tokens.accessToken ?? "wr-access-1",
      refreshToken: tokens.refreshToken ?? "wr-refresh-1",
      expiresAt: tokens.expiresAt ?? Date.now() + 3_600_000,
      host: tokens.host ?? "www.wrike.com",
    }),
  });
}

/** The fake's Engineering space, new tasks in Bugs. */
export const WRIKE_CONFIG: WrikeDestinationConfig = {
  space: { id: "IEAAAFABI4SP0001", name: "Engineering" },
  folder: { id: "IEAAAFABI4FB0001", name: "Bugs" },
};

export function makeWrikeDestination(
  projectId: string,
  conn: { id: string },
  over: {
    config?: Partial<WrikeDestinationConfig>;
    enabled?: boolean;
    webhook?: { hooks: { id: string; folderId: string }[]; key: string };
  } = {},
) {
  const webhook = over.webhook && { hooks: over.webhook.hooks, keyHash: wrikeKeyHash(over.webhook.key) };
  return getStore().integrations.saveDestination({
    projectId,
    connectionId: conn.id,
    provider: "wrike",
    config: { ...WRIKE_CONFIG, ...over.config, ...(webhook && { webhook }) },
    enabled: over.enabled ?? true,
  });
}

/** A Teamwork connection for the Team `userId` owns, its token sealed with
 *  its site as the callback seals them. The defaults are the fake's user and
 *  the token it accepts (test/teamwork-fake.ts). */
export async function makeTeamworkConnection(
  userId: string,
  grant: { token?: string; apiBase?: string } = {},
  externalId = "4242:77",
) {
  const identity = { teamId: await teamOf(userId), provider: "teamwork" as const, externalId };
  return getStore().integrations.saveConnection({
    ...identity,
    label: "Ada Lovelace (Fabrikam)",
    auth: "oauth",
    credentials: await sealTeamworkGrant(testEnv.INTEGRATIONS_ENCRYPTION_KEY!, identity, {
      token: grant.token ?? "tw-token-1",
      apiBase: grant.apiBase ?? "https://acme.teamwork.com",
    }),
  });
}

/** The fake's Website project, new tasks in Bugs. */
export const TEAMWORK_CONFIG: TeamworkDestinationConfig = {
  project: { id: "101", name: "Website" },
  tasklist: { id: "201", name: "Bugs" },
};

export function makeTeamworkDestination(
  projectId: string,
  conn: { id: string },
  over: { config?: Partial<TeamworkDestinationConfig>; enabled?: boolean } = {},
) {
  return getStore().integrations.saveDestination({
    projectId,
    connectionId: conn.id,
    provider: "teamwork",
    config: { ...TEAMWORK_CONFIG, ...over.config },
    enabled: over.enabled ?? true,
  });
}
