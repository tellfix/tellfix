import { createHmac } from "node:crypto";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { convexTest } from "convex-test";
import { Hono } from "hono";
import { signJiraWebhookJwt } from "@tellfix/integrations";
import type {
  CommentSyncProvider,
  IssueComment,
  JiraDestinationConfig,
  LinearDestinationConfig,
} from "@tellfix/shared";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import schema from "../../convex/schema.ts";
import type { ConvexCaller } from "../convex-caller.ts";
import { resolveDeps, type Deps } from "../deps.ts";
import { toIssueComment } from "../lib/collaboration.ts";
import { issueCommentsRoute } from "../routes/collaboration.ts";
import { githubWebhook, jiraWebhook, linearWebhook } from "../routes/webhooks.ts";
import { createConvexStore } from "../store/convex.ts";
import { connectionContext, sealCredentials } from "../store/credentials.ts";
import type { IntegrationStore, Store } from "../store/types.ts";
import type { AppEnv } from "../types.ts";
import { neutralizeMarkdownMentions, pushCommentEverywhere } from "./comment-sync.ts";

const ENC_KEY = Buffer.alloc(32, 7).toString("base64");
const GH_SECRET = "gh-webhook-secret";
const LINEAR_SECRET = "linear-webhook-secret";
const JIRA_CLIENT_ID = "jira-client-id";
const JIRA_CLIENT_SECRET = "jira-client-secret";
const CONVEX_SECRET = "convex-test-server-secret";

const convexDir = join(import.meta.dirname, "../../convex");
const convexModules: Record<string, () => Promise<unknown>> = Object.fromEntries(
  readdirSync(convexDir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(ts|js)$/.test(file) && !file.endsWith(".d.ts"))
    .map((file) => [`./${relative(import.meta.dirname, join(convexDir, file))}`, () => import(join(convexDir, file))]),
);

function convexCaller(): ConvexCaller {
  const t = convexTest(schema, convexModules) as unknown as {
    query(fn: unknown, args: object): Promise<never>;
    mutation(fn: unknown, args: object): Promise<never>;
  };
  return {
    query: (fn, args) => t.query(fn, { ...args, secret: CONVEX_SECRET }),
    mutation: (fn, args) => t.mutation(fn, { ...args, secret: CONVEX_SECRET }),
  };
}

beforeAll(() => {
  vi.stubEnv("TELLFIX_SERVER_SECRET", CONVEX_SECRET);
});

function hmacHex(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

function makeLinearConfig(syncComments?: boolean): LinearDestinationConfig {
  return {
    team: { id: "team-1", name: "Eng", key: "ENG" },
    bug: { labels: [] },
    feature: { labels: [] },
    ...(syncComments !== undefined && { syncComments }),
  };
}

function makeJiraConfig(syncComments?: boolean): JiraDestinationConfig {
  return {
    siteUrl: "https://acme.atlassian.net",
    project: { id: "10001", key: "WEB", name: "Web" },
    bug: { issueType: { id: "10004", name: "Bug" }, labels: [], fields: [], environment: false },
    feature: { issueType: { id: "10006", name: "Story" }, labels: [], fields: [], environment: false },
    ...(syncComments !== undefined && { syncComments }),
  };
}

function makeTestEnv() {
  const store = createConvexStore(convexCaller());
  const deps: Deps = resolveDeps({
    store,
    storage: {
      put: async () => {},
      presignGet: async () => "",
    },
    options: {
      secret: "test-secret-test-secret-test-secret-test-secret",
      publicUrl: "https://api.tellfix.test",
      dashboardOrigin: "https://app.tellfix.test",
    },
    integrations: {
      github: {
        appId: "12345",
        privateKey: "unused-in-mock",
        slug: "tellfix-test",
        clientId: "gh-client",
        clientSecret: "gh-secret",
        webhookSecret: GH_SECRET,
      },
      linear: {
        clientId: "lin-client",
        clientSecret: "lin-secret",
        webhookSecret: LINEAR_SECRET,
        encryptionKey: ENC_KEY,
        apiUrl: "https://linear.test",
      },
      jira: {
        clientId: JIRA_CLIENT_ID,
        clientSecret: JIRA_CLIENT_SECRET,
        encryptionKey: ENC_KEY,
        apiUrl: "https://jira.test",
      },
    },
  });

  // Override githubApp() to avoid RSA key signing in unit tests.
  const ghAppMock = {
    installationToken: vi.fn(async () => "gh-inst-token"),
  };
  deps.integrations.githubApp = () => ghAppMock as unknown as ReturnType<Deps["integrations"]["githubApp"]>;

  const webhookApp = new Hono<AppEnv>();
  webhookApp.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("store", store);
    await next();
  });
  webhookApp.route("/webhooks", githubWebhook);
  webhookApp.route("/webhooks", linearWebhook);
  webhookApp.route("/webhooks", jiraWebhook);

  return { store, deps, webhookApp, ghAppMock };
}

async function seedProjectAndIssue(store: Store) {
  const user = await store.auth!.adapter().createUser!({
    id: crypto.randomUUID(),
    email: `owner-${crypto.randomUUID()}@tellfix.test`,
    emailVerified: null,
    name: "Owner",
  });
  const team = await store.teams!.create({ name: "Acme", ownerId: user.id });
  const project = await store.projects.create({
    name: "App",
    key: `pk_${crypto.randomUUID().slice(0, 12)}`,
    allowedOrigins: [],
    teamId: team.id,
  });
  const issueId = await store.issues.create({
    id: crypto.randomUUID(),
    projectId: project.id,
    kind: "bug",
    importance: null,
    text: "Button broken",
    screenshotKey: null,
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
    region: null,
    metadata: {
      url: "https://app.example.com",
      title: "App",
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 1,
      userAgent: "UA",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    },
  });
  const issue = await store.issues.get(issueId);
  if (!issue) throw new Error("seeded issue missing");
  return { user, team, project, issue };
}

async function markSent(
  integrations: IntegrationStore,
  input: {
    issueId: string;
    destinationId: string;
    provider: CommentSyncProvider;
    externalId: string;
    externalUrl: string;
  },
) {
  const now = new Date();
  const claim = await integrations.claimDelivery({
    issueId: input.issueId,
    destinationId: input.destinationId,
    provider: input.provider,
    retry: false,
    now,
  });
  if (!claim) throw new Error("could not claim delivery");
  await integrations.finishDelivery(claim, { ok: true, externalId: input.externalId, url: input.externalUrl });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("bidirectional comment sync", () => {
  it("dispatches outbound comments to opt-in GitHub, Linear, and Jira destinations and records external comment IDs", async () => {
    const { store, deps } = makeTestEnv();
    const { team, project, issue } = await seedProjectAndIssue(store);
    const integrations = store.integrations!;
    const collab = store.collaboration!;

    const ghConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "github",
      auth: "app",
      externalId: "inst-1",
      label: "acme",
      credentials: null,
    });
    const ghDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: ghConn.id,
      provider: "github",
      enabled: true,
      config: { owner: "acme", repo: "web", labels: [], syncComments: true },
    });

    const linCreds = await sealCredentials(
      JSON.stringify({ accessToken: "lin-access", refreshToken: "lin-refresh", expiresAt: Date.now() + 3_600_000 }),
      { key: ENC_KEY, context: connectionContext({ teamId: team.id, provider: "linear", externalId: "org-lin-1" }) },
    );
    const linConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "linear",
      auth: "oauth",
      externalId: "org-lin-1",
      label: "Acme",
      credentials: linCreds,
    });
    const linDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: linConn.id,
      provider: "linear",
      enabled: true,
      config: makeLinearConfig(true),
    });

    const jiraCreds = await sealCredentials(
      JSON.stringify({
        accessToken: "jira-access",
        refreshToken: "jira-refresh",
        expiresAt: Date.now() + 3_600_000,
        siteUrl: "https://acme.atlassian.net",
      }),
      { key: ENC_KEY, context: connectionContext({ teamId: team.id, provider: "jira", externalId: "cloud-1" }) },
    );
    const jiraConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "jira",
      auth: "oauth",
      externalId: "cloud-1",
      label: "acme.atlassian.net",
      credentials: jiraCreds,
    });
    // Jira destination with syncComments omitted -> defaults to false, should NOT receive outbound comments
    const jiraDestOff = await integrations.saveDestination({
      projectId: project.id,
      connectionId: jiraConn.id,
      provider: "jira",
      enabled: true,
      config: makeJiraConfig(),
    });

    await markSent(integrations, {
      issueId: issue.id,
      destinationId: ghDest.id,
      provider: "github",
      externalId: "42",
      externalUrl: "https://github.com/acme/web/issues/42",
    });
    await markSent(integrations, {
      issueId: issue.id,
      destinationId: linDest.id,
      provider: "linear",
      externalId: "lin-issue-1",
      externalUrl: "https://linear.app/acme/issue/ENG-1",
    });
    await markSent(integrations, {
      issueId: issue.id,
      destinationId: jiraDestOff.id,
      provider: "jira",
      externalId: "WEB-7",
      externalUrl: "https://acme.atlassian.net/browse/WEB-7",
    });

    const calls: { url: string; method: string; body: unknown }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
      calls.push({ url, method: init?.method ?? "GET", body });
      if (url.includes("api.github.com")) {
        return new Response(JSON.stringify({ id: 5001 }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("linear.test")) {
        return new Response(
          JSON.stringify({ data: { commentCreate: { success: true, comment: { id: "lin-cmt-1" } } } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("jira.test")) {
        return new Response(JSON.stringify({ id: "jira-cmt-1" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const comment = await collab.createComment({
      issueId: issue.id,
      authorId: null,
      parentCommentId: null,
      body: "Investigating now",
      mentionedUserIds: [],
    });

    await pushCommentEverywhere(deps, issue, comment, "Jane");

    // 2 outbound requests: ghDest and linDest (jiraDestOff skipped because syncComments is absent)
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.github.com/repos/acme/web/issues/42/comments",
      "https://linear.test/graphql",
    ]);
    expect(await collab.hasExternalComment("github", ghDest.id, "5001")).toBe(true);
    expect(await collab.hasExternalComment("linear", linDest.id, "lin-cmt-1")).toBe(true);

    // Enable syncComments on Jira and push another comment -> now all 3 trackers receive it
    await integrations.saveDestination({
      projectId: project.id,
      connectionId: jiraConn.id,
      provider: "jira",
      enabled: true,
      config: makeJiraConfig(true),
    });
    calls.length = 0;
    const comment2 = await collab.createComment({
      issueId: issue.id,
      authorId: null,
      parentCommentId: null,
      body: "Fix ready",
      mentionedUserIds: [],
    });
    await pushCommentEverywhere(deps, issue, comment2, "Jane");
    expect(calls).toHaveLength(3);
    expect(calls[2]?.url).toBe("https://jira.test/ex/jira/cloud-1/rest/api/3/issue/WEB-7/comment");
    expect(await collab.hasExternalComment("jira", jiraDestOff.id, "jira-cmt-1")).toBe(true);
  });

  it("ingests inbound GitHub issue_comment webhooks, filters bots, and deduplicates replays and echoes", async () => {
    const { store, webhookApp } = makeTestEnv();
    const { team, project, issue } = await seedProjectAndIssue(store);
    const integrations = store.integrations!;
    const collab = store.collaboration!;

    const ghConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "github",
      auth: "app",
      externalId: "99",
      label: "acme",
      credentials: null,
    });
    const ghDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: ghConn.id,
      provider: "github",
      enabled: true,
      config: { owner: "acme", repo: "web", labels: [], syncComments: true },
    });
    await markSent(integrations, {
      issueId: issue.id,
      destinationId: ghDest.id,
      provider: "github",
      externalId: "42",
      externalUrl: "https://github.com/acme/web/issues/42",
    });

    const postGh = (payload: unknown, delivery = "del-1") => {
      const raw = JSON.stringify(payload);
      return webhookApp.request("/webhooks/github", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": "issue_comment",
          "x-github-delivery": delivery,
          "x-hub-signature-256": `sha256=${hmacHex(GH_SECRET, raw)}`,
        },
        body: raw,
      });
    };

    const humanPayload = {
      action: "created",
      installation: { id: 99 },
      issue: { html_url: "https://github.com/acme/web/issues/42" },
      comment: { id: 7001, body: "Reproduced on Safari", user: { login: "octocat", type: "User" } },
      sender: { login: "octocat", type: "User" },
    };

    // 1. Fresh human comment -> inserted as root comment with external attribution
    const res1 = await postGh(humanPayload, "del-1");
    expect(res1.status).toBe(200);
    const after1 = await collab.listComments(issue.id);
    expect(after1).toHaveLength(1);
    expect(after1[0]).toMatchObject({
      parentCommentId: null,
      authorId: null,
      body: "Reproduced on Safari",
      externalProvider: "github",
      externalDestinationId: ghDest.id,
      externalCommentId: "7001",
      externalAuthorName: "octocat",
    });

    // 2. Replayed delivery -> 200, no duplicate row
    const res2 = await postGh(humanPayload, "del-2");
    expect(res2.status).toBe(200);
    expect(await collab.listComments(issue.id)).toHaveLength(1);

    // 3. Bot-authored comment -> 200, ignored
    const botRes = await postGh(
      {
        ...humanPayload,
        comment: { id: 7002, body: "Tellfix bot echo", user: { login: "tellfix[bot]", type: "Bot" } },
        sender: { login: "tellfix[bot]", type: "Bot" },
      },
      "del-3",
    );
    expect(botRes.status).toBe(200);
    expect(await collab.listComments(issue.id)).toHaveLength(1);

    // 4. Outbound-originated comment echoed back -> 200, deduplicated via issue_comment_links
    const local = await collab.createComment({
      issueId: issue.id,
      authorId: null,
      parentCommentId: null,
      body: "Fix deployed",
      mentionedUserIds: [],
    });
    await collab.recordExternalCommentLink({
      commentId: local.id,
      provider: "github",
      destinationId: ghDest.id,
      externalCommentId: "7003",
    });
    const echoRes = await postGh(
      {
        ...humanPayload,
        comment: { id: 7003, body: "**Jane** (via Tellfix):\n\nFix deployed", user: { login: "jane", type: "User" } },
      },
      "del-4",
    );
    expect(echoRes.status).toBe(200);
    expect(await collab.listComments(issue.id)).toHaveLength(2);

    // 5. Disabling syncComments stops inbound comment sync
    await integrations.saveDestination({
      projectId: project.id,
      connectionId: ghConn.id,
      provider: "github",
      enabled: true,
      config: { owner: "acme", repo: "web", labels: [], syncComments: false },
    });
    const disabledRes = await postGh(
      {
        ...humanPayload,
        comment: { id: 7004, body: "Should be ignored", user: { login: "octocat", type: "User" } },
      },
      "del-5",
    );
    expect(disabledRes.status).toBe(200);
    expect(await collab.listComments(issue.id)).toHaveLength(2);
  });

  it("ingests inbound Linear Comment webhooks, filters bots, and deduplicates echoes", async () => {
    const { store, webhookApp } = makeTestEnv();
    const { team, project, issue } = await seedProjectAndIssue(store);
    const integrations = store.integrations!;
    const collab = store.collaboration!;

    const linConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "linear",
      auth: "oauth",
      externalId: "org-lin-1",
      label: "Acme",
      credentials: null,
    });
    const linDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: linConn.id,
      provider: "linear",
      enabled: true,
      config: makeLinearConfig(true),
    });
    await markSent(integrations, {
      issueId: issue.id,
      destinationId: linDest.id,
      provider: "linear",
      externalId: "lin-issue-1",
      externalUrl: "https://linear.app/acme/issue/ENG-1",
    });

    const postLinear = (payload: Record<string, unknown>) => {
      const raw = JSON.stringify({ webhookTimestamp: Date.now(), ...payload });
      return webhookApp.request("/webhooks/linear", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "linear-signature": hmacHex(LINEAR_SECRET, raw),
        },
        body: raw,
      });
    };

    const res = await postLinear({
      type: "Comment",
      action: "create",
      organizationId: "org-lin-1",
      data: {
        id: "lin-cmt-42",
        issueId: "lin-issue-1",
        body: "Triaged in Linear",
        user: { name: "Alex", displayName: "Alex Chen" },
      },
    });
    expect(res.status).toBe(200);
    const comments = await collab.listComments(issue.id);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({
      parentCommentId: null,
      body: "Triaged in Linear",
      externalProvider: "linear",
      externalDestinationId: linDest.id,
      externalCommentId: "lin-cmt-42",
      externalAuthorName: "Alex",
    });

    // Bot actor ignored
    const botRes = await postLinear({
      type: "Comment",
      action: "create",
      organizationId: "org-lin-1",
      data: {
        id: "lin-cmt-43",
        issueId: "lin-issue-1",
        body: "Automated note",
        botActor: { name: "Bot" },
      },
    });
    expect(botRes.status).toBe(200);
    expect(await collab.listComments(issue.id)).toHaveLength(1);

    // Replay deduplicated
    const replayRes = await postLinear({
      type: "Comment",
      action: "create",
      organizationId: "org-lin-1",
      data: {
        id: "lin-cmt-42",
        issueId: "lin-issue-1",
        body: "Triaged in Linear",
        user: { name: "Alex" },
      },
    });
    expect(replayRes.status).toBe(200);
    expect(await collab.listComments(issue.id)).toHaveLength(1);
  });

  it("ingests inbound Jira comment_created webhooks (ADF and plain text), filters app bots, and deduplicates", async () => {
    const { store, webhookApp } = makeTestEnv();
    const { team, project, issue } = await seedProjectAndIssue(store);
    const integrations = store.integrations!;
    const collab = store.collaboration!;

    const jiraConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "jira",
      auth: "oauth",
      externalId: "cloud-1",
      label: "acme.atlassian.net",
      credentials: null,
    });
    const jiraDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: jiraConn.id,
      provider: "jira",
      enabled: true,
      config: makeJiraConfig(true),
    });
    await markSent(integrations, {
      issueId: issue.id,
      destinationId: jiraDest.id,
      provider: "jira",
      externalId: "WEB-7",
      externalUrl: "https://acme.atlassian.net/browse/WEB-7",
    });

    const postJira = async (payload: unknown) => {
      const now = Math.floor(Date.now() / 1000);
      const token = await signJiraWebhookJwt(
        { iss: "jira", aud: JIRA_CLIENT_ID, iat: now, exp: now + 300 },
        JIRA_CLIENT_SECRET,
      );
      return webhookApp.request("/webhooks/jira", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
    };

    // ADF comment body
    const adfRes = await postJira({
      webhookEvent: "comment_created",
      issue: {
        key: "WEB-7",
        self: "https://acme.atlassian.net/rest/api/3/issue/20001",
        fields: { project: { id: "10001" } },
      },
      comment: {
        id: "jira-cmt-10",
        body: {
          type: "doc",
          version: 1,
          content: [{ type: "paragraph", content: [{ type: "text", text: "Fixed in PR #12" }] }],
        },
        author: { displayName: "Priya", accountType: "atlassian" },
      },
    });
    expect(adfRes.status).toBe(200);
    const comments = await collab.listComments(issue.id);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({
      parentCommentId: null,
      body: "Fixed in PR #12",
      externalProvider: "jira",
      externalDestinationId: jiraDest.id,
      externalCommentId: "jira-cmt-10",
      externalAuthorName: "Priya",
    });

    // App/bot comment ignored
    const botRes = await postJira({
      webhookEvent: "comment_created",
      issue: {
        key: "WEB-7",
        self: "https://acme.atlassian.net/rest/api/3/issue/20001",
        fields: { project: { id: "10001" } },
      },
      comment: {
        id: "jira-cmt-11",
        body: "Automated comment",
        author: { displayName: "Jira Automation", accountType: "app" },
      },
    });
    expect(botRes.status).toBe(200);
    expect(await collab.listComments(issue.id)).toHaveLength(1);

    // A comment restricted to a Jira role or group stays in Jira
    const restrictedRes = await postJira({
      webhookEvent: "comment_created",
      issue: {
        key: "WEB-7",
        self: "https://acme.atlassian.net/rest/api/3/issue/20001",
        fields: { project: { id: "10001" } },
      },
      comment: {
        id: "jira-cmt-12",
        body: "Admins only: the customer's contract ends in March",
        visibility: { type: "role", value: "Administrators" },
        author: { displayName: "Priya", accountType: "atlassian" },
      },
    });
    expect(restrictedRes.status).toBe(200);
    expect(await collab.listComments(issue.id)).toHaveLength(1);

    // Replay deduplicated
    const replayRes = await postJira({
      webhookEvent: "comment_created",
      issue: {
        key: "WEB-7",
        self: "https://acme.atlassian.net/rest/api/3/issue/20001",
        fields: { project: { id: "10001" } },
      },
      comment: {
        id: "jira-cmt-10",
        body: "Fixed in PR #12",
        author: { displayName: "Priya", accountType: "atlassian" },
      },
    });
    expect(replayRes.status).toBe(200);
    expect(await collab.listComments(issue.id)).toHaveLength(1);

    // Deleting a synced comment keeps its tombstone so a redelivery never brings it back
    await collab.deleteComment(comments[0]!.id);
    expect(await collab.listComments(issue.id)).toHaveLength(0);
    const redeliveryRes = await postJira({
      webhookEvent: "comment_created",
      issue: {
        key: "WEB-7",
        self: "https://acme.atlassian.net/rest/api/3/issue/20001",
        fields: { project: { id: "10001" } },
      },
      comment: {
        id: "jira-cmt-10",
        body: "Fixed in PR #12",
        author: { displayName: "Priya", accountType: "atlassian" },
      },
    });
    expect(redeliveryRes.status).toBe(200);
    expect(await collab.listComments(issue.id)).toHaveLength(0);
  });

  it("neutralizes @mentions with a zero-width space without altering emails, URLs, or code blocks", () => {
    const z = "\u200B";
    expect(neutralizeMarkdownMentions("Hey @alex, cc @org/frontend and (@bob-1)")).toBe(
      `Hey @${z}alex, cc @${z}org/frontend and (@${z}bob-1)`,
    );
    expect(neutralizeMarkdownMentions("Punctuation: .@name, -@name, and _@name_")).toBe(
      `Punctuation: .@${z}name, -@${z}name, and _@${z}name_`,
    );
    expect(neutralizeMarkdownMentions("Stray ` backtick does not shield @alex")).toBe(
      `Stray \` backtick does not shield @${z}alex`,
    );
    expect(neutralizeMarkdownMentions("Contact alex@acme.com or dev+1@example.org")).toBe(
      "Contact alex@acme.com or dev+1@example.org",
    );
    expect(
      neutralizeMarkdownMentions(
        "Read https://medium.com/@alex/post and [blog](https://medium.com/@bob/post), ping @carol",
      ),
    ).toBe(`Read https://medium.com/@alex/post and [blog](https://medium.com/@bob/post), ping @${z}carol`);
    expect(neutralizeMarkdownMentions("Keep `@alex` untouched\n```\n@bob\n```\n~~~\n@dave\n~~~\nping @carol")).toBe(
      `Keep \`@alex\` untouched\n\`\`\`\n@bob\n\`\`\`\n~~~\n@dave\n~~~\nping @${z}carol`,
    );
    // Markdown that only looks like code must not shield a mention.
    expect(neutralizeMarkdownMentions("``` a`b\n@alex\n```")).toBe(`\`\`\` a\`b\n@${z}alex\n\`\`\``);
    expect(neutralizeMarkdownMentions("\\`@alex\\`")).toBe(`\\\`@${z}alex\\\``);
    expect(neutralizeMarkdownMentions("`a\n- @alex `")).toBe(`\`a\n- @${z}alex \``);
  });

  it("keeps internal comments local, syncs only public comments, never leaks author email, and neutralizes @mentions", async () => {
    const { store, deps } = makeTestEnv();
    const namelessUser = await store.auth!.adapter().createUser!({
      id: crypto.randomUUID(),
      email: "private-email@acme.com",
      emailVerified: null,
      name: null,
    });
    const team = await store.teams!.create({ name: "Private Team", ownerId: namelessUser.id });
    const project = await store.projects.create({
      name: "App",
      key: `pk_${crypto.randomUUID().slice(0, 12)}`,
      allowedOrigins: [],
      teamId: team.id,
    });
    const issueId = await store.issues.create({
      id: crypto.randomUUID(),
      projectId: project.id,
      kind: "bug",
      importance: null,
      text: "Bug",
      screenshotKey: null,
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
      region: null,
      metadata: {
        url: "https://app.example.com",
        title: "App",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 1,
        userAgent: "UA",
        language: "en",
        timezone: "UTC",
        consoleErrors: [],
      },
    });
    const integrations = store.integrations!;
    const ghConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "github",
      auth: "app",
      externalId: "inst-priv",
      label: "acme",
      credentials: null,
    });
    const ghDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: ghConn.id,
      provider: "github",
      enabled: true,
      config: { owner: "acme", repo: "public-repo", labels: [], syncComments: true },
    });
    await markSent(integrations, {
      issueId,
      destinationId: ghDest.id,
      provider: "github",
      externalId: "99",
      externalUrl: "https://github.com/acme/public-repo/issues/99",
    });

    const postedBodies: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { body?: string };
      if (parsed.body) postedBodies.push(parsed.body);
      return new Response(JSON.stringify({ id: 9001 }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    });

    const apiApp = new Hono<AppEnv>();
    apiApp.use("*", async (c, next) => {
      c.set("deps", deps);
      c.set("store", store);
      c.set("authUser", { token: { sub: namelessUser.id } } as never);
      await next();
    });
    apiApp.route("/api/issues", issueCommentsRoute);

    // Default POST (visibility: "internal") stays internal and never posts to GitHub
    const internalRes = await apiApp.request(`/api/issues/${issueId}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "Internal triage note for @alex" }),
    });
    expect(internalRes.status).toBe(201);
    await new Promise((r) => setTimeout(r, 20));
    expect(postedBodies).toHaveLength(0);

    // Public comment posts to GitHub without author email and with zero-width neutralized @mention
    const syncedRes = await apiApp.request(`/api/issues/${issueId}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "Looping in @alex and support@acme.com", visibility: "public" }),
    });
    expect(syncedRes.status).toBe(201);
    await new Promise((r) => setTimeout(r, 20));
    expect(postedBodies).toHaveLength(1);
    expect(postedBodies[0]).toContain("**A teammate** (via Tellfix):");
    expect(postedBodies[0]).not.toContain("private-email@acme.com");
    expect(postedBodies[0]).toContain("Looping in @\u200Balex and support@acme.com");

    // An answer in a guest's share-link thread is for that guest: it never reaches the tracker
    const guestRoot = await store.collaboration!.createComment({
      issueId,
      authorId: null,
      guestName: "Guest",
      guestEmail: "guest@client.com",
      parentCommentId: null,
      visibility: "public",
      body: "Question from a guest",
      mentionedUserIds: [],
    });
    const guestReplyRes = await apiApp.request(`/api/issues/${issueId}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "Answer for the guest", parentCommentId: guestRoot.id }),
    });
    expect(guestReplyRes.status).toBe(201);
    expect(((await guestReplyRes.json()) as { visibility: string }).visibility).toBe("public");
    await new Promise((r) => setTimeout(r, 20));
    expect(postedBodies).toHaveLength(1);
  });

  it("allows two Jira sites to independently store comment ID 10001 without colliding", async () => {
    const { store, webhookApp } = makeTestEnv();
    const first = await seedProjectAndIssue(store);
    const second = await seedProjectAndIssue(store);
    const integrations = store.integrations!;
    const collab = store.collaboration!;

    const conn1 = await integrations.saveConnection({
      teamId: first.team.id,
      provider: "jira",
      auth: "oauth",
      externalId: "cloud-site-a",
      label: "site-a.atlassian.net",
      credentials: null,
    });
    const dest1 = await integrations.saveDestination({
      projectId: first.project.id,
      connectionId: conn1.id,
      provider: "jira",
      enabled: true,
      config: { ...makeJiraConfig(true), siteUrl: "https://site-a.atlassian.net" },
    });
    await markSent(integrations, {
      issueId: first.issue.id,
      destinationId: dest1.id,
      provider: "jira",
      externalId: "WEB-1",
      externalUrl: "https://site-a.atlassian.net/browse/WEB-1",
    });

    const conn2 = await integrations.saveConnection({
      teamId: second.team.id,
      provider: "jira",
      auth: "oauth",
      externalId: "cloud-site-b",
      label: "site-b.atlassian.net",
      credentials: null,
    });
    const dest2 = await integrations.saveDestination({
      projectId: second.project.id,
      connectionId: conn2.id,
      provider: "jira",
      enabled: true,
      config: { ...makeJiraConfig(true), siteUrl: "https://site-b.atlassian.net" },
    });
    await markSent(integrations, {
      issueId: second.issue.id,
      destinationId: dest2.id,
      provider: "jira",
      externalId: "WEB-1",
      externalUrl: "https://site-b.atlassian.net/browse/WEB-1",
    });

    const sendJira = async (siteUrl: string) => {
      const now = Math.floor(Date.now() / 1000);
      const token = await signJiraWebhookJwt(
        { iss: "jira", aud: JIRA_CLIENT_ID, iat: now, exp: now + 300 },
        JIRA_CLIENT_SECRET,
      );
      return webhookApp.request("/webhooks/jira", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({
          webhookEvent: "comment_created",
          issue: {
            key: "WEB-1",
            self: `${siteUrl}/rest/api/3/issue/100`,
            fields: { project: { id: "10001" } },
          },
          comment: {
            id: "10001",
            body: `Comment from ${siteUrl}`,
            author: { displayName: "Dev", accountType: "atlassian" },
          },
        }),
      });
    };

    expect((await sendJira("https://site-a.atlassian.net")).status).toBe(200);
    expect((await sendJira("https://site-b.atlassian.net")).status).toBe(200);
    expect(await collab.listComments(first.issue.id)).toHaveLength(1);
    expect(await collab.listComments(second.issue.id)).toHaveLength(1);
  });

  it("does not duplicate our own outbound comment when the Jira webhook arrives before the link is saved", async () => {
    const { store, deps, webhookApp } = makeTestEnv();
    const { team, project, issue } = await seedProjectAndIssue(store);
    const integrations = store.integrations!;
    const collab = store.collaboration!;

    const jiraCreds = await sealCredentials(
      JSON.stringify({
        accessToken: "jira-access",
        refreshToken: "jira-refresh",
        expiresAt: Date.now() + 3_600_000,
        siteUrl: "https://acme.atlassian.net",
      }),
      { key: ENC_KEY, context: connectionContext({ teamId: team.id, provider: "jira", externalId: "cloud-race" }) },
    );
    const jiraConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "jira",
      auth: "oauth",
      externalId: "cloud-race",
      label: "acme.atlassian.net",
      credentials: jiraCreds,
    });
    const jiraDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: jiraConn.id,
      provider: "jira",
      enabled: true,
      config: makeJiraConfig(true),
    });
    await markSent(integrations, {
      issueId: issue.id,
      destinationId: jiraDest.id,
      provider: "jira",
      externalId: "WEB-9",
      externalUrl: "https://acme.atlassian.net/browse/WEB-9",
    });

    const localComment = await collab.createComment({
      issueId: issue.id,
      authorId: null,
      parentCommentId: null,
      visibility: "public",
      body: "Shipping a hotfix now",
      mentionedUserIds: [],
    });

    let raceWebhookPromise: Promise<Response> | Response | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      // Simulate Jira firing comment_created BEFORE our POST response even finishes!
      const now = Math.floor(Date.now() / 1000);
      const token = await signJiraWebhookJwt(
        { iss: "jira", aud: JIRA_CLIENT_ID, iat: now, exp: now + 300 },
        JIRA_CLIENT_SECRET,
      );
      raceWebhookPromise = webhookApp.request("/webhooks/jira", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({
          webhookEvent: "comment_created",
          issue: {
            key: "WEB-9",
            self: "https://acme.atlassian.net/rest/api/3/issue/900",
            fields: { project: { id: "10001" } },
          },
          comment: {
            id: "jira-race-55",
            body: {
              type: "doc",
              version: 1,
              content: [
                { type: "paragraph", content: [{ type: "text", text: "Alice (via Tellfix)" }] },
                { type: "paragraph", content: [{ type: "text", text: "Shipping a hotfix now" }] },
              ],
            },
            author: { displayName: "Alice", accountType: "atlassian" },
          },
        }),
      });
      return new Response(JSON.stringify({ id: "jira-race-55" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    });

    await pushCommentEverywhere(deps, issue, localComment, "Alice");
    const res = await raceWebhookPromise!;
    expect(res.status).toBe(200);
    // Only the original local comment exists — zero duplicate created!
    expect(await collab.listComments(issue.id)).toHaveLength(1);
    expect(await collab.hasExternalComment("jira", jiraDest.id, "jira-race-55")).toBe(true);
  });

  it("does not drop a tracker reply that quotes our comment and its hidden marker", async () => {
    const { store, webhookApp } = makeTestEnv();
    const { team, project, issue } = await seedProjectAndIssue(store);
    const integrations = store.integrations!;
    const collab = store.collaboration!;

    const ghConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "github",
      auth: "app",
      externalId: "inst-quote",
      label: "acme",
      credentials: null,
    });
    const ghDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: ghConn.id,
      provider: "github",
      enabled: true,
      config: { owner: "acme", repo: "web", labels: [], syncComments: true },
    });
    await markSent(integrations, {
      issueId: issue.id,
      destinationId: ghDest.id,
      provider: "github",
      externalId: "123",
      externalUrl: "https://github.com/acme/web/issues/123",
    });

    const localComment = await collab.createComment({
      issueId: issue.id,
      authorId: null,
      parentCommentId: null,
      visibility: "public",
      body: "Can you confirm the repro steps?",
      mentionedUserIds: [],
    });

    const quotedBody = [
      "> **Alice** (via Tellfix):",
      ">",
      "> Can you confirm the repro steps?",
      ">",
      `> <!-- tellfix:comment:${localComment.id} -->`,
      "",
      "Yes, it happens on Safari 18.",
    ].join("\n");
    const raw = JSON.stringify({
      action: "created",
      installation: { id: "inst-quote" },
      issue: { html_url: "https://github.com/acme/web/issues/123" },
      comment: { id: 88001, body: quotedBody, user: { login: "octocat", type: "User" } },
      sender: { login: "octocat", type: "User" },
    });
    const sig = `sha256=${hmacHex(GH_SECRET, raw)}`;
    const res = await webhookApp.request("/webhooks/github", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": sig,
        "x-github-delivery": "deliv-quote-1",
        "x-github-event": "issue_comment",
      },
      body: raw,
    });
    expect(res.status).toBe(200);
    const comments = await collab.listComments(issue.id);
    expect(comments).toHaveLength(2);
    expect(comments[1]?.externalCommentId).toBe("88001");
    expect(comments[1]?.body).toContain("Yes, it happens on Safari 18.");
  });

  it("matches reformatted Jira and Linear echoes even when the webhook hits a different worker isolate", async () => {
    const { store, webhookApp } = makeTestEnv();
    const { team, project, issue } = await seedProjectAndIssue(store);
    const integrations = store.integrations!;
    const collab = store.collaboration!;

    const jiraConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "jira",
      auth: "oauth",
      externalId: "cloud-reformat",
      label: "acme.atlassian.net",
      credentials: null,
    });
    const jiraDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: jiraConn.id,
      provider: "jira",
      enabled: true,
      config: makeJiraConfig(true),
    });
    await markSent(integrations, {
      issueId: issue.id,
      destinationId: jiraDest.id,
      provider: "jira",
      externalId: "WEB-77",
      externalUrl: "https://acme.atlassian.net/browse/WEB-77",
    });

    const linConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "linear",
      auth: "oauth",
      externalId: "org-reformat",
      label: "Acme",
      credentials: null,
    });
    const linDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: linConn.id,
      provider: "linear",
      enabled: true,
      config: {
        team: { id: "t1", name: "Eng", key: "ENG" },
        bug: { labels: [] },
        feature: { labels: [] },
        syncComments: true,
      },
    });
    await markSent(integrations, {
      issueId: issue.id,
      destinationId: linDest.id,
      provider: "linear",
      externalId: "lin-iss-77",
      externalUrl: "https://linear.app/acme/issue/ENG-77",
    });

    // Local public comment created on Worker A; no inFlightPushes and no link saved yet when Worker B gets the webhook.
    await collab.createComment({
      issueId: issue.id,
      authorId: null,
      parentCommentId: null,
      visibility: "public",
      body: "See https://example.com/logs for details.\n\n* Checked `foo_bar`",
      mentionedUserIds: [],
    });

    // 1. Jira ADF echo: single newline between paragraphs, marks stripped, inlineCard URL.
    const now = Math.floor(Date.now() / 1000);
    const jiraJwt = await signJiraWebhookJwt(
      { iss: "jira", aud: JIRA_CLIENT_ID, iat: now, exp: now + 300 },
      JIRA_CLIENT_SECRET,
    );
    const jiraRes = await webhookApp.request("/webhooks/jira", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${jiraJwt}` },
      body: JSON.stringify({
        webhookEvent: "comment_created",
        issue: {
          key: "WEB-77",
          self: "https://acme.atlassian.net/rest/api/3/issue/770",
          fields: { project: { id: "10001" } },
        },
        comment: {
          id: "jira-echo-77",
          body: {
            type: "doc",
            version: 1,
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Alice", marks: [{ type: "strong" }] },
                  { type: "text", text: " (via Tellfix):" },
                ],
              },
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "See " },
                  { type: "inlineCard", attrs: { url: "https://example.com/logs" } },
                  { type: "text", text: " for details." },
                ],
              },
              {
                type: "paragraph",
                content: [{ type: "text", text: "* Checked foo_bar" }],
              },
            ],
          },
          author: { displayName: "Alice", accountType: "atlassian" },
        },
      }),
    });
    expect(jiraRes.status).toBe(200);

    // 2. Linear reformatted Markdown echo: HTML comment stripped, bare URL auto-linked, bullet changed, underscore escaped.
    const linearPayload = JSON.stringify({
      type: "Comment",
      action: "create",
      organizationId: "org-reformat",
      webhookTimestamp: Date.now(),
      data: {
        id: "lin-echo-77",
        issueId: "lin-iss-77",
        body: "**Alice** (via Tellfix):\n\nSee [https://example.com/logs](https://example.com/logs) for details.\n\n- Checked `foo\\_bar`",
        user: { name: "Alice" },
      },
    });
    const linSig = hmacHex(LINEAR_SECRET, linearPayload);
    const linRes = await webhookApp.request("/webhooks/linear", {
      method: "POST",
      headers: { "content-type": "application/json", "linear-signature": linSig },
      body: linearPayload,
    });
    expect(linRes.status).toBe(200);

    // Neither reformatted echo created a duplicate comment, and both external IDs are now linked.
    expect(await collab.listComments(issue.id)).toHaveLength(1);
    expect(await collab.hasExternalComment("jira", jiraDest.id, "jira-echo-77")).toBe(true);
    expect(await collab.hasExternalComment("linear", linDest.id, "lin-echo-77")).toBe(true);
  });

  it("persists per-comment sync state, asks to reconnect Linear on 401/403, and retries only failed destinations without duplicating synced ones", async () => {
    const { store, deps } = makeTestEnv();
    const { user, team, project, issue } = await seedProjectAndIssue(store);
    const integrations = store.integrations!;
    const collab = store.collaboration!;

    const ghConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "github",
      auth: "app",
      externalId: "inst-retry",
      label: "acme",
      credentials: null,
    });
    const ghDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: ghConn.id,
      provider: "github",
      enabled: true,
      config: { owner: "acme", repo: "web", labels: [], syncComments: true },
    });
    await markSent(integrations, {
      issueId: issue.id,
      destinationId: ghDest.id,
      provider: "github",
      externalId: "101",
      externalUrl: "https://github.com/acme/web/issues/101",
    });

    const linCreds = await sealCredentials(
      JSON.stringify({ accessToken: "lin-token", expiresAt: Date.now() + 3_600_000 }),
      { key: ENC_KEY, context: connectionContext({ teamId: team.id, provider: "linear", externalId: "org-retry" }) },
    );
    const linConn = await integrations.saveConnection({
      teamId: team.id,
      provider: "linear",
      auth: "oauth",
      externalId: "org-retry",
      label: "Acme",
      credentials: linCreds,
    });
    const linDest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: linConn.id,
      provider: "linear",
      enabled: true,
      config: makeLinearConfig(true),
    });
    await markSent(integrations, {
      issueId: issue.id,
      destinationId: linDest.id,
      provider: "linear",
      externalId: "lin-issue-retry",
      externalUrl: "https://linear.app/acme/issue/ENG-9",
    });

    let ghCalls = 0;
    let linCalls = 0;
    let linearStatus = 403;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("api.github.com")) {
        ghCalls++;
        return new Response(JSON.stringify({ id: 5000 + ghCalls }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("linear.test")) {
        linCalls++;
        if (linearStatus === 403 || linearStatus === 401) {
          return new Response(JSON.stringify({ errors: [{ message: "Missing comments:create scope" }] }), {
            status: linearStatus,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({ data: { commentCreate: { success: true, comment: { id: `lin-cmt-${linCalls}` } } } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const apiApp = new Hono<AppEnv>();
    apiApp.use("*", async (c, next) => {
      c.set("deps", deps);
      c.set("store", store);
      c.set("authUser", { token: { sub: user.id } } as never);
      await next();
    });
    apiApp.route("/api/issues", issueCommentsRoute);

    // 1. Initial push: GitHub succeeds, Linear returns 403. The comment asks to
    //    reconnect, and the connection stays active: it still files reports.
    const localComment = await collab.createComment({
      issueId: issue.id,
      authorId: user.id,
      parentCommentId: null,
      visibility: "public",
      body: "Deployed fix to staging",
      mentionedUserIds: [],
    });
    await pushCommentEverywhere(deps, issue, localComment, "Alice");

    expect(ghCalls).toBe(1);
    expect(linCalls).toBe(1);
    expect((await integrations.getConnection(linConn.id))?.status).toBe("active");

    const listRes = await apiApp.request(`/api/issues/${issue.id}/comments`);
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as Array<{
      id: string;
      outboundSyncs?: Array<{
        destinationId: string;
        provider: string;
        status: string;
        error?: string;
        errorCode?: string;
        attempts: number;
      }>;
    }>;
    const syncs = listed[0]?.outboundSyncs ?? [];
    expect(syncs).toHaveLength(2);
    expect(syncs.find((s) => s.destinationId === ghDest.id)).toMatchObject({
      provider: "github",
      status: "synced",
      attempts: 1,
    });
    expect(syncs.find((s) => s.destinationId === linDest.id)).toMatchObject({
      provider: "linear",
      status: "failed",
      errorCode: "needs_reauth",
      attempts: 1,
    });

    // 2. A 401 is the connection's: it is marked needs_reauth
    linearStatus = 401;
    const retry401 = await apiApp.request(`/api/issues/${issue.id}/comments/${localComment.id}/retry-sync`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ destinationId: linDest.id }),
    });
    expect(retry401.status).toBe(200);
    expect((await integrations.getConnection(linConn.id))?.status).toBe("needs_reauth");
    expect(ghCalls).toBe(1); // GitHub was NOT reposted!
    expect(linCalls).toBe(2);

    // 3. Reconnect Linear (now returns 200) and retry without specifying destinationId:
    //    Linear succeeds; GitHub is already synced and is NOT reposted.
    await integrations.setConnectionStatus(linConn.id, "active");
    linearStatus = 200;
    const retryOk = await apiApp.request(`/api/issues/${issue.id}/comments/${localComment.id}/retry-sync`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(retryOk.status).toBe(200);
    expect(ghCalls).toBe(1);
    expect(linCalls).toBe(3);
    const updatedComment = (await retryOk.json()) as {
      outboundSyncs?: Array<{ destinationId: string; status: string; attempts: number; error?: string }>;
    };
    const linSyncAfter = updatedComment.outboundSyncs?.find((s) => s.destinationId === linDest.id);
    expect(linSyncAfter).toMatchObject({ status: "synced", attempts: 3 });
    expect(linSyncAfter?.error).toBeUndefined();

    // 4. Rejects non-eligible comments (internal, guest, guest-thread reply, external)
    const internalComment = await collab.createComment({
      issueId: issue.id,
      authorId: user.id,
      parentCommentId: null,
      visibility: "internal",
      body: "Internal note",
      mentionedUserIds: [],
    });
    const guestRoot = await collab.createComment({
      issueId: issue.id,
      authorId: null,
      guestName: "Guest",
      guestEmail: "guest@example.com",
      parentCommentId: null,
      visibility: "public",
      body: "Guest note",
      mentionedUserIds: [],
    });
    const guestReply = await collab.createComment({
      issueId: issue.id,
      authorId: user.id,
      parentCommentId: guestRoot.id,
      visibility: "public",
      body: "Reply to guest",
      mentionedUserIds: [],
    });
    const externalComment = await collab.createSyncedComment({
      issueId: issue.id,
      body: "From GitHub",
      provider: "github",
      destinationId: ghDest.id,
      externalCommentId: "gh-ext-retry-test",
      externalAuthorName: "octocat",
    });

    for (const ineligible of [internalComment, guestRoot, guestReply, externalComment!]) {
      const res = await apiApp.request(`/api/issues/${issue.id}/comments/${ineligible.id}/retry-sync`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
    }

    // 5. Two retries at once post one comment
    linearStatus = 403;
    const twice = await collab.createComment({
      issueId: issue.id,
      authorId: user.id,
      parentCommentId: null,
      visibility: "public",
      body: "Rolling out now",
      mentionedUserIds: [],
    });
    await pushCommentEverywhere(deps, issue, twice, "Alice");
    linearStatus = 200;
    const before = linCalls;
    const retry = () =>
      apiApp.request(`/api/issues/${issue.id}/comments/${twice.id}/retry-sync`, { method: "POST", body: "{}" });
    await Promise.all([retry(), retry()]);
    expect(linCalls).toBe(before + 1);

    // 6. A comment synced before states were kept has only its link: no repost
    const older = await collab.createComment({
      issueId: issue.id,
      authorId: user.id,
      parentCommentId: null,
      visibility: "public",
      body: "Looking into it",
      mentionedUserIds: [],
    });
    for (const [provider, destinationId] of [
      ["github", ghDest.id],
      ["linear", linDest.id],
    ] as const) {
      await collab.recordExternalCommentLink({
        commentId: older.id,
        provider,
        destinationId,
        externalCommentId: `older-${provider}`,
      });
    }
    const calls = [ghCalls, linCalls];
    const olderRes = await apiApp.request(`/api/issues/${issue.id}/comments/${older.id}/retry-sync`, {
      method: "POST",
      body: "{}",
    });
    expect([ghCalls, linCalls]).toEqual(calls);
    expect(((await olderRes.json()) as IssueComment).outboundSyncs?.map((s) => s.status)).toEqual(["synced", "synced"]);
  });

  it("shows a sync cut off mid-push as failed, so it can be retried", async () => {
    const { store } = makeTestEnv();
    const { user, issue } = await seedProjectAndIssue(store);
    const comment = await store.collaboration!.createComment({
      issueId: issue.id,
      authorId: user.id,
      parentCommentId: null,
      visibility: "public",
      body: "On it",
      mentionedUserIds: [],
    });
    const pendingSince = (updatedAt: Date) =>
      toIssueComment(comment, new Map(), [
        {
          commentId: comment.id,
          destinationId: "d1",
          provider: "linear",
          status: "pending",
          error: null,
          errorCode: null,
          attempts: 1,
          updatedAt,
        },
      ]).outboundSyncs?.[0];
    expect(pendingSince(new Date())).toMatchObject({ status: "pending" });
    expect(pendingSince(new Date(Date.now() - 10 * 60_000))).toMatchObject({
      status: "failed",
      error: "The sync was interrupted",
    });
  });
});
