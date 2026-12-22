import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { jiraAccess, openJira, refreshJiraWebhooks, type StoredJira } from "../src/integrations/jira.ts";
import { jiraSync } from "../src/integrations/jira-sync.ts";
import { pushStatus } from "../src/integrations/status-sync.ts";
import { verify } from "../src/lib/signed.ts";
import { getStorage } from "../src/storage/index.ts";
import { getStore } from "../src/store/index.ts";
import type { ConnectionRecord } from "../src/store/types.ts";
import { testEnv } from "./env.ts";
import { testDeps } from "./harness.ts";
import { authCookie, makeIssue, makeProject, makeUser, teamOf } from "./helpers.ts";
import {
  ACME,
  BETA,
  fakeJira,
  JIRA_CONFIG,
  jiraSettings,
  makeJiraConnection,
  makeJiraDestination,
} from "./jira-fake.ts";

vi.mock("../src/lib/transcription.ts", () => ({
  transcribeAudio: vi.fn(),
  transcriptionEnabled: () => false,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const JSON_HEADERS = { "content-type": "application/json" };
const DASHBOARD = testEnv.DASHBOARD_ORIGIN ?? "http://localhost:5173";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

const stored = (conn: ConnectionRecord): Promise<StoredJira> => openJira(jiraSettings(), conn);
const reread = async (id: string) => (await getStore().integrations.getConnection(id))!;

/** The input the dashboard sends to save JIRA_CONFIG. */
const INPUT = {
  project: JIRA_CONFIG.project,
  bug: { ...JIRA_CONFIG.bug, environment: undefined },
  feature: { ...JIRA_CONFIG.feature, environment: undefined },
};

function save(projectId: string, headers: Record<string, string>, connectionId: string, config: unknown = INPUT) {
  return app.request(`/api/projects/${projectId}/destinations/jira`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ connectionId, config }),
  });
}

function triage(issueId: string, cookie: string, body: unknown) {
  return app.request(`/api/issues/${issueId}`, {
    method: "PATCH",
    headers: { cookie, ...JSON_HEADERS },
    body: JSON.stringify(body),
  });
}

/** A report filed as WEB-n on Acme, through a destination that syncs. */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const jira = fakeJira();
  const { me, project, cookie } = await setup();
  const conn = await makeJiraConnection(me.id, jira);
  await makeJiraDestination(project.id, conn.id, {
    config: { ...JIRA_CONFIG, ...(opts.syncStatus !== undefined && { syncStatus: opts.syncStatus }) },
  });
  const issue = await makeIssue(project.id, { screenshotKey: null, text: "Checkout is broken" });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  expect(delivery).toMatchObject({ status: "sent" });
  const key = delivery!.externalId!;
  return { jira, me, project, cookie, conn, issue, key, url: delivery!.externalUrl! };
}

async function statusOf(issueId: string) {
  const issue = await getStore().issues.get(issueId);
  return { status: issue?.status, closeReason: issue?.closeReason ?? null };
}

describe("connecting Jira", () => {
  it("is offered, and sends the browser to Atlassian's consent screen with a signed state", async () => {
    const { me, project, cookie, headers } = await setup();
    const state = await app.request(`/api/integrations?teamId=${await teamOf(me.id)}`, { headers: { cookie } });
    expect(((await state.json()) as { jira: unknown }).jira).toEqual({ available: true });

    const res = await app.request("/api/integrations/jira/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(res.status).toBe(200);
    const url = new URL(((await res.json()) as { url: string }).url);
    expect(url.origin + url.pathname).toBe("https://auth.atlassian.com/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe(`${testEnv.PUBLIC_API_URL}/api/integrations/jira/callback`);
    expect(url.searchParams.get("scope")).toBe("read:jira-work write:jira-work manage:jira-webhook offline_access");
    const signed = verify(url.searchParams.get("state")!, testEnv.AUTH_SECRET!);
    expect(JSON.parse(signed!)).toMatchObject({ uid: me.id, projectId: project.id, provider: "jira" });
  });

  it("saves one connection per site the grant reaches, and tokens nobody can read back", async () => {
    const jira = fakeJira();
    const { me, project, cookie, headers } = await setup();
    const start = await app.request("/api/integrations/jira/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state")!;
    const code = jira.issueCode(`${testEnv.PUBLIC_API_URL}/api/integrations/jira/callback`);

    const res = await app.request(`/api/integrations/jira/callback?code=${code}&state=${encodeURIComponent(state)}`, {
      headers: { cookie },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?jira=connected`);

    const list = await app.request(`/api/integrations?teamId=${await teamOf(me.id)}`, { headers: { cookie } });
    const raw = await list.text();
    const { connections } = JSON.parse(raw) as {
      connections: Array<{ provider: string; externalId: string; label: string; auth: string }>;
    };
    expect(
      connections
        .filter((c) => c.provider === "jira")
        .map((c) => [c.externalId, c.label, c.auth])
        .sort(),
    ).toEqual([
      [ACME.id, ACME.name, "oauth"],
      [BETA.id, BETA.name, "oauth"],
    ]);
    expect(raw).not.toContain("fake-at-");
    expect(raw).not.toContain("fake-rt-");
    const beta = (await getStore().integrations.listConnections(await teamOf(me.id))).find(
      (c) => c.externalId === BETA.id,
    );
    expect(await stored(beta!)).toMatchObject({ siteUrl: BETA.url, accessToken: expect.stringMatching(/^fake-at-/) });
  });

  it("says so when the person cancels, the state is someone else's, or no site is reachable", async () => {
    const jira = fakeJira({ sites: [] });
    const { me, project, cookie, headers } = await setup();
    const start = await app.request("/api/integrations/jira/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    const state = encodeURIComponent(new URL(((await start.json()) as { url: string }).url).searchParams.get("state")!);

    const cancelled = await app.request(`/api/integrations/jira/callback?error=access_denied&state=${state}`, {
      headers: { cookie },
    });
    expect(cancelled.headers.get("location")).toMatch(/\?jira=cancelled$/);

    const stranger = await authCookie((await makeUser()).id);
    expect(
      (await app.request(`/api/integrations/jira/callback?code=x&state=${state}`, { headers: { cookie: stranger } }))
        .status,
    ).toBe(400);

    const code = jira.issueCode(`${testEnv.PUBLIC_API_URL}/api/integrations/jira/callback`);
    const none = await app.request(`/api/integrations/jira/callback?code=${code}&state=${state}`, {
      headers: { cookie },
    });
    expect(none.headers.get("location")).toMatch(/\?jira=no_sites$/);
    expect(await getStore().integrations.listConnections(await teamOf(me.id))).toEqual([]);
  });
});

describe("a Jira destination", () => {
  it("offers the pickers: projects, issue types, and what a type demands", async () => {
    const jira = fakeJira();
    const { me, cookie } = await setup();
    const conn = await makeJiraConnection(me.id, jira);
    const get = async (path: string) => {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers: { cookie } });
      return { status: res.status, body: (await res.json()) as unknown };
    };
    expect(await get("jira-projects")).toEqual({
      status: 200,
      body: [
        { id: "10002", key: "OPS", name: "Ops" },
        { id: "10001", key: "WEB", name: "Web" },
      ],
    });
    expect((await get("jira-issue-types?project=10001")).body).toEqual([
      { id: "10004", name: "Bug" },
      { id: "10006", name: "Story" },
      { id: "10007", name: "Task" },
    ]);
    expect((await get("jira-issue-type?project=10001&type=10004")).body).toMatchObject({
      environment: true,
      labels: true,
      priorities: expect.arrayContaining([{ id: "3", name: "Medium" }]),
      required: [
        {
          id: "customfield_10050",
          name: "Product",
          kind: "option",
          allowedValues: [
            { id: "100", name: "Store" },
            { id: "101", name: "Admin" },
          ],
        },
      ],
      unsupported: [],
    });
    expect((await get("jira-issue-types?project=NOPE")).status).toBe(404);
    // Each goes into a Jira API path: nothing that steps out of it is sent.
    expect((await get("jira-issue-types?project=..")).status).toBe(400);
    expect((await get(`jira-issue-type?project=10001&type=${encodeURIComponent("../../myself")}`)).status).toBe(400);
  });

  it("marks the connection when Jira refuses a token it has just refreshed", async () => {
    const jira = fakeJira();
    const { me, cookie } = await setup();
    // The stored token has expired: the lookup refreshes it first, sealing new credentials.
    const conn = await makeJiraConnection(me.id, jira, { stored: { expiresAt: Date.now() - 1000 } });
    jira.failNext("GET /project/search", 401);
    const res = await app.request(`/api/integrations/connections/${conn.id}/jira-projects`, { headers: { cookie } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await reread(conn.id)).status).toBe("needs_reauth");
  });

  it("is checked before it is saved, then registers the site's webhook for its project", async () => {
    const jira = fakeJira();
    const { me, project, headers } = await setup();
    const conn = await makeJiraConnection(me.id, jira);

    const missing = await save(project.id, headers, conn.id, { ...INPUT, bug: { ...INPUT.bug, fields: [] } });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toEqual({ error: "Bug: Product needs a value." });

    const task = await save(project.id, headers, conn.id, {
      ...INPUT,
      feature: { ...INPUT.feature, issueType: { id: "10007", name: "Task" } },
    });
    expect(task.status).toBe(422);
    expect(((await task.json()) as { error: string }).error).toMatch(
      /^Task: Jira requires Owner, which Tellfix can't fill/,
    );
    expect(jira.webhooks).toEqual([]);

    const ok = await save(project.id, headers, conn.id, { ...INPUT, bug: { ...INPUT.bug, labels: ["user feedback"] } });
    expect(ok.status).toBe(200);
    const dest = (await ok.json()) as { config: typeof JIRA_CONFIG };
    expect(dest.config).toMatchObject({
      siteUrl: ACME.url,
      bug: { environment: true, labels: ["user-feedback"] },
      feature: { environment: false },
    });
    expect(jira.webhooks).toMatchObject([
      { cloudId: ACME.id, url: `${testEnv.PUBLIC_API_URL}/webhooks/jira`, jql: "project IN (10001)" },
    ]);
    expect((await stored(await reread(conn.id))).webhook).toMatchObject({
      id: String(jira.webhooks[0]!.id),
      jql: "project IN (10001)",
    });

    // A second project on the same site joins the one webhook.
    const other = await makeProject(me.id);
    await save(other.id, headers, conn.id, { ...INPUT, project: { id: "10002", key: "OPS", name: "Ops" } });
    expect(jira.webhooks).toMatchObject([{ jql: "project IN (10001, 10002)" }]);

    // Removing the destinations takes the projects off it, and the webhook with the last.
    await app.request(`/api/projects/${other.id}/destinations/jira`, { method: "DELETE", headers });
    expect(jira.webhooks).toMatchObject([{ jql: "project IN (10001)" }]);
    await app.request(`/api/projects/${project.id}/destinations/jira`, { method: "DELETE", headers });
    expect(jira.webhooks).toEqual([]);
    expect((await stored(await reread(conn.id))).webhook).toBeUndefined();
  });

  it("doesn't watch a project whose destination doesn't sync", async () => {
    const jira = fakeJira();
    const { me, project, headers } = await setup();
    const conn = await makeJiraConnection(me.id, jira);
    expect((await save(project.id, headers, conn.id, { ...INPUT, syncStatus: false })).status).toBe(200);
    expect(jira.webhooks).toEqual([]);
  });

  it("sends a test report, and disconnecting removes the site's webhook", async () => {
    const jira = fakeJira();
    const { me, project, headers } = await setup();
    const conn = await makeJiraConnection(me.id, jira);
    await save(project.id, headers, conn.id);

    const res = await app.request(`/api/projects/${project.id}/destinations/jira/test`, { method: "POST", headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ externalId: "WEB-1", url: `${ACME.url}/browse/WEB-1` });

    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect(jira.webhooks).toEqual([]);
  });
});

describe("delivering to Jira", () => {
  it("files every new report as an issue, with the screenshot attached and a link back", async () => {
    const jira = fakeJira();
    const { me, project } = await setup();
    const conn = await makeJiraConnection(me.id, jira);
    await makeJiraDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, { text: "Pay does nothing" });
    await getStorage().put(`${project.id}/issue/screenshot.png`, PNG, "image/png");

    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ status: "sent", externalId: "WEB-1", externalUrl: `${ACME.url}/browse/WEB-1` });
    const [made] = jira.issues;
    expect(made?.fields).toMatchObject({
      summary: "Pay does nothing",
      labels: ["tellfix"],
      priority: { id: "3" },
      customfield_10050: { id: "100" },
      environment: { type: "doc" },
    });
    expect(made?.attachments).toMatchObject([{ filename: "screenshot.png", size: PNG.length }]);
    expect(made?.remoteLinks).toEqual([
      { globalId: `tellfix:${issue.id}`, url: expect.stringContaining(issue.id), title: "Tellfix report" },
    ]);
  });

  it("records the issue as sent when the screenshot won't attach, and a retry never files it twice", async () => {
    const jira = fakeJira();
    const { me, project } = await setup();
    const conn = await makeJiraConnection(me.id, jira);
    await makeJiraDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, { text: "Pay does nothing" });
    await getStorage().put(`${project.id}/issue/screenshot.png`, PNG, "image/png");
    jira.failNext("POST /issue/:key/attachments", 500);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ status: "sent", externalId: "WEB-1" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("could not attach screenshot.png to WEB-1"));
    // The description links the screenshot instead of saying it is attached.
    expect(JSON.stringify(jira.issues[0]?.fields.description)).toContain("/f/");

    expect(await deliverIssue(testDeps, issue.id, { force: true })).toEqual([]);
    expect(jira.issues).toHaveLength(1);
  });

  it("files a feature request as its own type", async () => {
    const jira = fakeJira();
    const { me, project } = await setup();
    const conn = await makeJiraConnection(me.id, jira);
    await makeJiraDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, {
      kind: "feature",
      importance: "important",
      text: "Dark mode",
      screenshotKey: null,
    });
    await deliverIssue(testDeps, issue.id);
    expect(jira.issues[0]?.fields).toMatchObject({ issuetype: { name: "Story" }, labels: ["idea"] });
    expect(jira.issues[0]?.fields.environment).toBeUndefined();
  });

  it("refreshes an expired token once, keeping the new pair, even with sends at the same time", async () => {
    const jira = fakeJira();
    const { me, project } = await setup();
    const conn = await makeJiraConnection(me.id, jira, { stored: { expiresAt: Date.now() - 1000 } });
    await makeJiraDestination(project.id, conn.id);
    const before = await stored(conn);
    jira.expireAccessTokens();
    const issues = await Promise.all([1, 2, 3].map(() => makeIssue(project.id, { screenshotKey: null })));

    const results = await Promise.all(issues.map((i) => deliverIssue(testDeps, i.id)));
    expect(results.flat().map((d) => d.status)).toEqual(["sent", "sent", "sent"]);
    const after = await stored(await reread(conn.id));
    expect(after.refreshToken).not.toBe(before.refreshToken);
    expect(after.expiresAt).toBeGreaterThan(Date.now());
    expect((await reread(conn.id)).status).toBe("active");

    // The pair kept works for the next send without refreshing again.
    const next = await makeIssue(project.id, { screenshotKey: null });
    expect((await deliverIssue(testDeps, next.id))[0]).toMatchObject({ status: "sent" });
  });

  it("marks the connection when Jira rejects the refreshed token while filing", async () => {
    const jira = fakeJira();
    const { me, project } = await setup();
    const conn = await makeJiraConnection(me.id, jira, { stored: { expiresAt: 0 } });
    await makeJiraDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    jira.failNext("POST /issue", 401);

    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({
      status: "failed",
      error: "Jira rejected the token. Connect Jira again in Settings.",
    });
    const after = await reread(conn.id);
    expect(after.credentials).not.toBe(conn.credentials);
    expect(after.status).toBe("needs_reauth");
  });

  it("gives other sites from the same sign-in the refreshed pair", async () => {
    const jira = fakeJira();
    const { me } = await setup();
    const acme = await makeJiraConnection(me.id, jira, { stored: { expiresAt: Date.now() - 1000 } });
    const shared = await stored(acme);
    const beta = await makeJiraConnection(me.id, jira, { site: BETA, stored: { ...shared, siteUrl: BETA.url } });

    const fresh = await jiraAccess(jiraSettings(), getStore().integrations, acme);
    const betaNow = await stored(await reread(beta.id));
    expect(betaNow).toMatchObject({
      accessToken: fresh.token,
      refreshToken: fresh.stored.refreshToken,
      siteUrl: BETA.url,
    });
  });

  it("asks to reconnect when Atlassian won't refresh the grant", async () => {
    const jira = fakeJira();
    const { me, project, cookie } = await setup();
    const conn = await makeJiraConnection(me.id, jira, { stored: { expiresAt: Date.now() - 1000 } });
    await makeJiraDestination(project.id, conn.id);
    jira.revokeAll();
    const issue = await makeIssue(project.id, { screenshotKey: null });

    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({
      status: "failed",
      error: "Jira rejected the token. Connect Jira again in Settings.",
    });
    expect((await reread(conn.id)).status).toBe("needs_reauth");
    const lookup = await app.request(`/api/integrations/connections/${conn.id}/jira-projects`, { headers: { cookie } });
    expect(lookup.status).toBe(409);
    expect(await lookup.json()).toMatchObject({ code: "needs_reauth" });
  });
});

describe("Jira to Tellfix", () => {
  async function deliver(jira: ReturnType<typeof fakeJira>, key: string, transition: string) {
    const [hook] = await jira.move(key, transition);
    expect(hook).toBeDefined();
    return app.request(new URL(hook!.url).pathname, { method: "POST", headers: hook!.headers, body: hook!.body });
  }

  async function registered() {
    const ctx = await filed();
    await save(ctx.project.id, { cookie: ctx.cookie, ...JSON_HEADERS }, ctx.conn.id);
    expect(ctx.jira.webhooks).toHaveLength(1);
    return ctx;
  }

  it("resolves the report when its issue is done, and reopens it when it isn't", async () => {
    const { jira, issue, key } = await registered();
    expect((await deliver(jira, key, "31")).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    // In progress is a move within "to do" for a report that isn't done, and reopens one that is.
    expect((await deliver(jira, key, "21")).status).toBe(200);
    expect((await statusOf(issue.id)).status).toBe("open");
  });

  it("closes the report as won't fix or duplicate by the issue's resolution", async () => {
    const { jira, issue, key } = await registered();
    await deliver(jira, key, "41");
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
    await deliver(jira, key, "11");
    await deliver(jira, key, "51");
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "duplicate" });
  });

  it("refuses a delivery not signed with the app's secret, or for another app", async () => {
    const { jira, issue, key } = await registered();
    const [hook] = await jira.move(key, "31");
    const path = new URL(hook!.url).pathname;
    const unsigned = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: hook!.body,
    });
    expect(unsigned.status).toBe(401);
    const { signJiraWebhookJwt } = await import("@tellfix/integrations");
    const now = Math.floor(Date.now() / 1000);
    const wrongApp = await signJiraWebhookJwt({ aud: "another-app", exp: now + 60 }, testEnv.JIRA_CLIENT_SECRET!);
    const other = await app.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${wrongApp}`, ...JSON_HEADERS },
      body: hook!.body,
    });
    expect(other.status).toBe(401);
    expect((await statusOf(issue.id)).status).toBe("new");
  });

  it("ignores changes other than status, issues Tellfix didn't file, and destinations with sync off", async () => {
    const { jira, issue, key, conn, project } = await registered();
    const [hook] = await jira.move(key, "31");
    const body = JSON.parse(hook!.body) as { changelog: { items: unknown[] } };
    body.changelog.items = [{ field: "summary", fieldId: "summary" }];
    const res = await app.request("/webhooks/jira", {
      method: "POST",
      headers: hook!.headers,
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    expect((await statusOf(issue.id)).status).toBe("new");

    await makeJiraDestination(project.id, conn.id, { config: { ...JIRA_CONFIG, syncStatus: false } });
    await app.request("/webhooks/jira", { method: "POST", headers: hook!.headers, body: hook!.body });
    expect((await statusOf(issue.id)).status).toBe("new");

    const stray = JSON.parse(hook!.body) as { issue: { key: string } };
    stray.issue.key = "WEB-999";
    expect(
      (await app.request("/webhooks/jira", { method: "POST", headers: hook!.headers, body: JSON.stringify(stray) }))
        .status,
    ).toBe(200);
  });
});

const pushToJira = (before: IssueStatus, issue: Parameters<typeof pushStatus>[3]) =>
  pushStatus(testDeps, jiraSync, before, issue);

describe("Tellfix to Jira", () => {
  it("moves the issue to done when the report is resolved or closed, and back when it is reopened", async () => {
    const { jira, issue, cookie, key } = await filed();
    expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(jira.issues[0]?.status.name).toBe("Done"));
    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(jira.issues[0]?.status.name).toBe("To Do"));
    expect(jira.issues[0]?.key).toBe(key);
  });

  it("leaves the issue alone for a move within a side, and when sync is off", async () => {
    const { jira, issue } = await filed();
    const row = (await getStore().issues.get(issue.id))!;
    await pushToJira("new", { ...row, status: "in_progress" });
    expect(jira.calls.filter((c) => c.path.endsWith("/transitions"))).toEqual([]);

    const off = await filed({ syncStatus: false });
    const offRow = (await getStore().issues.get(off.issue.id))!;
    await getStore().triage.apply([off.issue.id], { status: "resolved" }, null);
    await pushToJira("new", { ...offRow, status: "resolved" });
    expect(off.jira.issues[0]?.status.name).toBe("To Do");
  });

  it("logs and leaves the issue when no transition gets there", async () => {
    const { jira, issue } = await filed();
    jira.denyTransitions = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToJira("new", (await getStore().issues.get(issue.id))!);
    expect(jira.issues[0]?.status.name).toBe("To Do");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("no Jira transition takes"));
  });
});

describe("the daily job", () => {
  it("refreshes each site's webhook, and registers again one Jira dropped", async () => {
    const jira = fakeJira();
    const { me, project, headers } = await setup();
    const conn = await makeJiraConnection(me.id, jira);
    await save(project.id, headers, conn.id);
    const [hook] = jira.webhooks;
    hook!.expiresAt = Date.now() + 1000;

    expect(await refreshJiraWebhooks(testDeps)).toMatchObject({ refreshed: expect.any(Number) });
    expect(jira.webhooks[0]?.expiresAt).toBeGreaterThan(Date.now() + 29 * 86_400_000);

    // Jira dropped it: the next run makes a new one.
    jira.webhooks.splice(0);
    const run = await refreshJiraWebhooks(testDeps);
    expect(run.registered).toBeGreaterThanOrEqual(1);
    expect(jira.webhooks).toMatchObject([{ cloudId: ACME.id, jql: "project IN (10001)" }]);
    expect((await stored(await reread(conn.id))).webhook?.id).toBe(String(jira.webhooks[0]!.id));
  });

  it("marks a connection whose grant Atlassian refuses", async () => {
    const jira = fakeJira();
    const { me, project, headers } = await setup();
    const conn = await makeJiraConnection(me.id, jira);
    await save(project.id, headers, conn.id);
    await getStore().integrations.replaceCredentials(
      conn.id,
      (await reread(conn.id)).credentials,
      await (await import("../src/integrations/jira.ts")).sealJira(jiraSettings(), conn, {
        ...(await stored(await reread(conn.id))),
        expiresAt: Date.now() - 1000,
      }),
    );
    jira.revokeAll();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await refreshJiraWebhooks(testDeps);
    expect((await reread(conn.id)).status).toBe("needs_reauth");
  });
});
