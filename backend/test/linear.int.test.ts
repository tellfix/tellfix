import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { linearAccessToken } from "../src/integrations/linear.ts";
import { linearSync } from "../src/integrations/linear-sync.ts";
import { pushStatus } from "../src/integrations/status-sync.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  LINEAR_CONFIG,
  makeIssue,
  makeLinearConnection,
  makeLinearDestination,
  makeProject,
  makeUser,
  REPORT_METADATA,
  settled,
  teamOf,
} from "./helpers.ts";
import { fakeLinear, LINEAR_ORG, LINEAR_REFRESH, LINEAR_TOKEN, sendLinearEvent, WEB_TEAM } from "./linear-fake.ts";

vi.mock("../src/lib/transcription.ts", () => ({
  transcribeAudio: vi.fn(),
  transcriptionEnabled: () => false,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const JSON_HEADERS = { "content-type": "application/json" };
const DASHBOARD = testEnv.DASHBOARD_ORIGIN ?? "http://localhost:5173";
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/linear/callback`;
const settings = testDeps.integrations.linear!;

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string) {
  return app.request("/api/integrations/linear/install", {
    method: "POST",
    headers: { cookie, ...JSON_HEADERS },
    body: JSON.stringify({ projectId }),
  });
}

async function stateFor(cookie: string, projectId: string) {
  const { url } = (await (await startInstall(cookie, projectId)).json()) as { url: string };
  return new URL(url).searchParams.get("state")!;
}

function callback(cookie: string, params: Record<string, string>) {
  return app.request(`/api/integrations/linear/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

/** The access token a connection holds now, refreshed or not. */
async function tokenOf(connectionId: string) {
  const conn = (await getStore().integrations.getConnection(connectionId))!;
  return linearAccessToken(settings, getStore().integrations, conn);
}

describe("GET /api/integrations", () => {
  it("reports Linear as available, and a Linear connection without its tokens", async () => {
    const { me, cookie } = await setup();
    await makeLinearConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${await teamOf(me.id)}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { linear: unknown; connections: unknown[] };
    expect(body.linear).toEqual({ available: true });
    expect(body.connections).toMatchObject([{ provider: "linear", label: "Acme", auth: "oauth", status: "active" }]);
    expect(raw).not.toContain("credentials");
    expect(raw).not.toContain(LINEAR_TOKEN);
  });

  it("says Linear isn't available on a deployment without a Linear app", async () => {
    const { integrations: { linear: _linear, ...integrations } = {}, ...options } = fromEnv();
    const without = createApp({ ...options, integrations });
    const { me, project, cookie, headers } = await setup();
    const res = await without.request(`/api/integrations?teamId=${await teamOf(me.id)}`, { headers: { cookie } });
    expect(((await res.json()) as { linear: unknown }).linear).toEqual({ available: false });
    const install = await without.request("/api/integrations/linear/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(install.status).toBe(503);
  });
});

describe("connecting Linear", () => {
  it("sends the browser to Linear's consent screen, as the app, with a signed state", async () => {
    const { me, project, cookie } = await setup();
    const res = await startInstall(cookie, project.id);
    expect(res.status).toBe(200);
    const url = new URL(((await res.json()) as { url: string }).url);
    expect(url.origin + url.pathname).toBe("https://linear.app/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: testEnv.LINEAR_CLIENT_ID,
      redirect_uri: CALLBACK,
      response_type: "code",
      scope: "read,issues:create",
      actor: "app",
    });
    expect(url.toString()).not.toContain(testEnv.LINEAR_CLIENT_SECRET);
    expect(JSON.parse(verify(url.searchParams.get("state")!, testEnv.AUTH_SECRET!)!)).toMatchObject({
      uid: me.id,
      teamId: project.teamId,
      projectId: project.id,
      provider: "linear",
    });
  });

  it("is for an admin of the project's Team", async () => {
    const { project } = await setup();
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code, seals the tokens, and stores the workspace as a connection", async () => {
    const linear = fakeLinear();
    const { project, cookie } = await setup();
    const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?linear=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "linear",
      externalId: LINEAR_ORG.id,
      label: "Acme",
      auth: "oauth",
      status: "active",
    });
    expect(String(conn?.credentials)).not.toContain(LINEAR_TOKEN);
    expect(String(conn?.credentials)).not.toContain(LINEAR_REFRESH);
    expect(await tokenOf(conn!.id)).toBe(LINEAR_TOKEN);

    const [exchange] = linear.calls;
    expect(exchange).toMatchObject({
      op: "oauth/token",
      body: { grant_type: "authorization_code", code: "good-code", redirect_uri: CALLBACK },
    });
    expect(exchange?.authorization).toMatch(/^Basic /);
  });

  it("sends the browser back saying so when the request was cancelled, failed, or the state is forged", async () => {
    fakeLinear();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    const cancelled = await callback(cookie, { error: "access_denied", state });
    expect(cancelled.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?linear=cancelled`);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = await callback(cookie, { code: "bad-code", state });
    expect(bad.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?linear=error`);
    error.mockRestore();
    expect((await callback(cookie, { code: "good-code", state: `${state}x` })).status).toBe(400);
    expect(await stored.connections(project.teamId)).toEqual([]);
  });
});

describe("the destination pickers", () => {
  it("list the workspace's teams, then one team's states, labels and projects", async () => {
    fakeLinear();
    const { me, cookie } = await setup();
    const conn = await makeLinearConnection(me.id);
    const teams = await app.request(`/api/integrations/connections/${conn.id}/linear/teams`, { headers: { cookie } });
    expect(await teams.json()).toEqual([WEB_TEAM]);

    const team = await app.request(`/api/integrations/connections/${conn.id}/linear/teams/${WEB_TEAM.id}`, {
      headers: { cookie },
    });
    const body = (await team.json()) as { states: Array<{ id: string }>; labels: unknown[]; projects: unknown[] };
    expect(body.states.map((s) => s.id)).toEqual([
      "st-triage",
      "st-backlog",
      "st-todo",
      "st-doing",
      "st-done",
      "st-canceled",
      "st-dup",
    ]);
    expect(body.labels).toEqual([
      { id: "lab-bug", name: "Bug", teamId: WEB_TEAM.id },
      { id: "lab-feature", name: "Feature" },
    ]);
    expect(body.projects).toEqual([{ id: "proj-launch", name: "Launch" }]);
  });

  it("mark the connection when Linear rejects its token, and answer 409 (never 401)", async () => {
    fakeLinear({ rejectAll: true });
    const { me, cookie } = await setup();
    const conn = await makeLinearConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/linear/teams`, { headers: { cookie } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("saving a Linear destination", () => {
  function save(projectId: string, headers: Record<string, string>, body: unknown) {
    return app.request(`/api/projects/${projectId}/destinations/linear`, {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
    });
  }

  it("checks each id against the team and keeps its name", async () => {
    fakeLinear();
    const { me, project, headers } = await setup();
    const conn = await makeLinearConnection(me.id);
    const res = await save(project.id, headers, {
      connectionId: conn.id,
      config: {
        teamId: WEB_TEAM.id,
        projectId: "proj-launch",
        bug: { labelIds: ["lab-bug"], stateId: "st-triage" },
        feature: { labelIds: ["lab-feature"], stateId: "st-backlog" },
      },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: unknown }).config).toEqual(LINEAR_CONFIG);
  });

  it("422s a label, state or project the team doesn't have, and a team Tellfix can't see", async () => {
    fakeLinear();
    const { me, project, headers } = await setup();
    const conn = await makeLinearConnection(me.id);
    const config = { teamId: WEB_TEAM.id, bug: { labelIds: [] }, feature: { labelIds: [] } };
    const cases = [
      { ...config, bug: { labelIds: ["lab-elsewhere"] } },
      { ...config, feature: { labelIds: [], stateId: "st-elsewhere" } },
      { ...config, projectId: "proj-elsewhere" },
      { ...config, teamId: "team-elsewhere" },
    ];
    for (const c of cases) {
      const res = await save(project.id, headers, { connectionId: conn.id, config: c });
      expect(res.status).toBe(422);
    }
    expect(await stored.destinations()).toEqual([]);
  });
});

describe("filing reports in Linear", () => {
  async function connected(opts: { tokens?: Parameters<typeof makeLinearConnection>[1]; syncStatus?: boolean } = {}) {
    const { me, project, cookie } = await setup();
    const conn = await makeLinearConnection(me.id, opts.tokens);
    await makeLinearDestination(project.id, conn.id, {
      config: { ...LINEAR_CONFIG, ...(opts.syncStatus !== undefined && { syncStatus: opts.syncStatus }) },
    });
    return { me, project, cookie, conn };
  }

  it("files a new report with the same title and body GitHub gets, in the team, project, label and state picked", async () => {
    const linear = fakeLinear();
    const { project } = await connected();
    const issue = await makeIssue(project.id, { text: "Totals are wrong on the invoice", metadata: REPORT_METADATA });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({
      provider: "linear",
      status: "sent",
      externalId: "issue-1",
      externalUrl: "https://linear.app/acme/issue/WEB-1/some-title",
    });

    const create = linear.calls.find((c) => c.op === "Create")!;
    expect(create.authorization).toBe(`Bearer ${LINEAR_TOKEN}`);
    const input = create.body.input as Record<string, string>;
    expect(input).toMatchObject({
      teamId: WEB_TEAM.id,
      projectId: "proj-launch",
      labelIds: ["lab-bug"],
      stateId: "st-triage",
      title: "Totals are wrong on the invoice",
    });
    // The shared renderer's body, unchanged: words, page, browser, console, reporter, link back.
    const ticketBody = input.description!;
    expect(ticketBody).toContain("Totals are wrong on the invoice");
    expect(ticketBody).toContain(REPORT_METADATA.url);
    expect(ticketBody).toContain("TypeError: total is undefined");
    expect(ticketBody).toContain("Ana Lima");
    expect(ticketBody).toContain("[Open in Tellfix]");
  });

  it("files a feature request with its own label and state", async () => {
    const linear = fakeLinear();
    const { project } = await connected();
    const issue = await makeIssue(project.id, { kind: "feature", text: "Dark mode please" });
    await deliverIssue(testDeps, issue.id);
    expect(linear.calls.find((c) => c.op === "Create")!.body.input).toMatchObject({
      labelIds: ["lab-feature"],
      stateId: "st-backlog",
    });
  });

  it("records a failure with Linear's reason, and a retry files it", async () => {
    fakeLinear({ refuseCreate: "Label lab-bug was deleted" });
    const { project, cookie } = await connected();
    const issue = await makeIssue(project.id, { text: "Broken" });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const [failed] = await deliverIssue(testDeps, issue.id);
    error.mockRestore();
    expect(failed).toMatchObject({ provider: "linear", status: "failed", error: "Label lab-bug was deleted" });

    const shown = await app.request(`/api/issues/${issue.id}`, { headers: { cookie } });
    expect(((await shown.json()) as { deliveries: unknown[] }).deliveries).toMatchObject([
      { provider: "linear", status: "failed", error: "Label lab-bug was deleted" },
    ]);

    fakeLinear();
    const retry = await app.request(`/api/issues/${issue.id}/deliveries`, {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ provider: "linear" }),
    });
    expect(retry.status).toBe(200);
    expect(await settled(issue.id)).toMatchObject([{ provider: "linear", status: "sent", attempts: 2 }]);
  });

  it("refreshes an expiring token first, and keeps the new pair", async () => {
    const linear = fakeLinear();
    const { project, conn } = await connected({ tokens: { expiresAt: Date.now() + 60_000 } });
    const issue = await makeIssue(project.id, { text: "Broken" });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ status: "sent" });
    const [refresh, create] = linear.calls;
    expect(refresh).toMatchObject({
      op: "oauth/token",
      body: { grant_type: "refresh_token", refresh_token: LINEAR_REFRESH },
    });
    expect(create).toMatchObject({ op: "Create", authorization: "Bearer lin_oauth_refreshed_1" });
    // Saved: the next call uses it without refreshing again.
    expect(await tokenOf(conn.id)).toBe("lin_oauth_refreshed_1");
    expect(linear.calls.filter((c) => c.op === "oauth/token")).toHaveLength(1);
  });

  it("marks the connection when Linear rejects the refreshed token while filing", async () => {
    const linear = fakeLinear({ rejectAll: true });
    const { project, conn } = await connected({ tokens: { expiresAt: 0 } });
    const issue = await makeIssue(project.id);

    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({
      status: "failed",
      error: "Linear rejected the token. Connect Linear again in Settings.",
    });
    expect(linear.calls).toContainEqual(
      expect.objectContaining({ op: "Create", authorization: "Bearer lin_oauth_refreshed_1" }),
    );
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("keeps the refresh that landed first when two run at once", async () => {
    fakeLinear();
    const { conn } = await connected({ tokens: { expiresAt: Date.now() - 1 } });
    const [a, b] = await Promise.all([tokenOf(conn.id), tokenOf(conn.id)]);
    expect([a, b].every((t) => t.startsWith("lin_oauth_refreshed_"))).toBe(true);
    // Whichever was kept is what the connection holds now.
    expect([a, b]).toContain(await tokenOf(conn.id));
  });

  it("stops sending until reconnected when Linear won't refresh the token", async () => {
    fakeLinear({ rejectRefresh: true });
    const { project, conn } = await connected({ tokens: { expiresAt: Date.now() - 1 } });
    const issue = await makeIssue(project.id, { text: "Broken" });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const [failed] = await deliverIssue(testDeps, issue.id);
    error.mockRestore();
    expect(failed).toMatchObject({
      status: "failed",
      error: "Linear rejected the token. Connect Linear again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  describe("status, Tellfix to Linear", () => {
    function triage(issueId: string, cookie: string, body: unknown) {
      return app.request(`/api/issues/${issueId}`, {
        method: "PATCH",
        headers: { cookie, ...JSON_HEADERS },
        body: JSON.stringify(body),
      });
    }

    it("moves the issue to the team's completed state on resolve, canceled on close, and back on reopen", async () => {
      const linear = fakeLinear();
      const { project, cookie } = await connected();
      const issue = await makeIssue(project.id, { text: "Broken" });
      await deliverIssue(testDeps, issue.id);

      expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
      await vi.waitFor(() => expect(linear.stateOf("issue-1")).toBe("st-done"));
      expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
      await vi.waitFor(() => expect(linear.stateOf("issue-1")).toBe("st-todo"));
      expect((await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" })).status).toBe(200);
      await vi.waitFor(() => expect(linear.stateOf("issue-1")).toBe("st-canceled"));
      expect(linear.moves()).toEqual(["st-done", "st-todo", "st-canceled"]);
    });

    const pushToLinear = (before: IssueStatus, issue: Parameters<typeof pushStatus>[3]) =>
      pushStatus(testDeps, linearSync, before, issue);

    it("leaves Linear alone for a change within one side, an issue already there, or with sync off", async () => {
      const linear = fakeLinear();
      const { project } = await connected();
      const issue = await makeIssue(project.id, { text: "Broken" });
      await deliverIssue(testDeps, issue.id);
      const row = (await getStore().issues.get(issue.id))!;
      await pushToLinear("new", { ...row, status: "in_progress" });
      // Done in Linear already (canceled): resolving in Tellfix leaves it there.
      linear.move("issue-1", "st-canceled");
      await getStore().triage.apply([issue.id], { status: "resolved" }, null);
      await pushToLinear("new", (await getStore().issues.get(issue.id))!);
      expect(linear.moves()).toEqual([]);

      const off = await connected({ syncStatus: false });
      const other = await makeIssue(off.project.id, { text: "Broken" });
      await deliverIssue(testDeps, other.id);
      await getStore().triage.apply([other.id], { status: "resolved" }, null);
      await pushToLinear("new", (await getStore().issues.get(other.id))!);
      expect(linear.moves()).toEqual([]);
    });
  });

  describe("status, Linear to Tellfix", () => {
    async function filed(opts: { syncStatus?: boolean } = {}) {
      const linear = fakeLinear();
      const { project, conn } = await connected(opts);
      const issue = await makeIssue(project.id, { text: "Broken" });
      const [delivery] = await deliverIssue(testDeps, issue.id);
      return { linear, issue, conn, linearId: delivery!.externalId! };
    }
    const moved = (id: string, extra: Record<string, unknown> = {}) => ({
      type: "Issue",
      action: "update",
      data: { id, stateId: "whatever" },
      updatedFrom: { stateId: "st-triage", updatedAt: "2026-12-01T00:00:00.000Z" },
      ...extra,
    });
    const statusOf = async (id: string) => {
      const row = await getStore().issues.get(id);
      return { status: row?.status, closeReason: row?.closeReason };
    };

    it("resolves the report when the issue is completed, closes it when canceled, reopens it when it goes back", async () => {
      const { linear, issue, linearId } = await filed();
      linear.move(linearId, "st-done");
      expect((await sendLinearEvent(moved(linearId))).status).toBe(200);
      expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });

      linear.move(linearId, "st-doing");
      await sendLinearEvent(moved(linearId));
      expect((await statusOf(issue.id)).status).toBe("open");

      linear.move(linearId, "st-dup");
      await sendLinearEvent(moved(linearId));
      expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
    });

    it("ignores edits that aren't a state change, another workspace's issues, and destinations with sync off", async () => {
      const { linear, issue, linearId } = await filed();
      linear.move(linearId, "st-done");
      const before = linear.calls.length;
      await sendLinearEvent(moved(linearId, { updatedFrom: { title: "old" } }));
      await sendLinearEvent(moved(linearId, { organizationId: "org-other" }));
      await sendLinearEvent(moved("issue-unknown"));
      expect((await statusOf(issue.id)).status).toBe("new");
      expect(linear.calls.slice(before).filter((c) => c.op === "Issue")).toEqual([]);

      const off = await filed({ syncStatus: false });
      off.linear.move(off.linearId, "st-done");
      await sendLinearEvent(moved(off.linearId));
      expect((await statusOf(off.issue.id)).status).toBe("new");
    });

    it("refuses a bad signature, another secret, and a stale timestamp", async () => {
      const { linear, issue, linearId } = await filed();
      linear.move(linearId, "st-done");
      expect((await sendLinearEvent(moved(linearId), { secret: "wrong" })).status).toBe(400);
      expect((await sendLinearEvent(moved(linearId), { timestamp: Date.now() - 5 * 60_000 })).status).toBe(400);
      expect((await statusOf(issue.id)).status).toBe("new");
    });

    it("removes the workspace's connections, and their destinations, when the app's access is revoked", async () => {
      const { conn } = await filed();
      const delivery = crypto.randomUUID();
      const revoked = { type: "OAuthApp", action: "revoked", oauthClientId: testEnv.LINEAR_CLIENT_ID };
      expect(await (await sendLinearEvent(revoked, { delivery })).json()).toEqual({ received: true });
      expect(await getStore().integrations.getConnection(conn.id)).toBeNull();
      expect((await stored.destinations()).filter((d) => d.connectionId === conn.id)).toEqual([]);
      expect(await (await sendLinearEvent(revoked, { delivery })).json()).toEqual({ received: true, duplicate: true });
    });
  });
});
