import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { openShortcut } from "../src/integrations/shortcut.ts";
import { pushStatusEverywhere } from "../src/integrations/syncs.ts";
import { asSealedCredentials } from "../src/store/credentials.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";
import {
  authCookie,
  makeConnection,
  makeDestination,
  makeIssue,
  makeLinearConnection,
  makeLinearDestination,
  makeProject,
  makeShortcutConnection,
  makeShortcutDestination,
  makeUser,
  SHORTCUT_CONFIG,
  settled,
} from "./helpers.ts";
import { fakeGithub, sendGithubEvent } from "./github-fake.ts";
import { fakeLinear, sendLinearEvent } from "./linear-fake.ts";
import { fakeShortcut, SC_TOKEN, sendShortcutEvent, storyMoved } from "./shortcut-fake.ts";

vi.mock("../src/lib/transcription.ts", () => ({
  transcribeAudio: vi.fn(),
  transcriptionEnabled: () => false,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const JSON_HEADERS = { "content-type": "application/json" };
const READY = 500000011;
const IN_PROGRESS = 500000012;
const DONE = 500000013;
const DEPLOYED = 500000014;

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function connect(headers: Record<string, string>, teamId: string, token: string, replaces?: string) {
  return app.request("/api/integrations/shortcut/token", {
    method: "POST",
    headers,
    body: JSON.stringify({ teamId, token, replaces }),
  });
}

interface Connected {
  connection: { id: string; provider: string; externalId: string; label: string; auth: string; status: string };
  webhook: { url: string; secret: string; registered: boolean };
}

describe("connecting Shortcut with an API token", () => {
  it("tries the token, keeps it sealed, and adds the workspace's webhook with it", async () => {
    const sc = fakeShortcut();
    const { project, headers } = await setup();

    const bad = await connect(headers, project.teamId, "wrong");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/rejected the token/);
    expect(await stored.connections(project.teamId)).toEqual([]);

    const res = await connect(headers, project.teamId, SC_TOKEN);
    expect(res.status).toBe(201);
    const { connection, webhook } = (await res.json()) as Connected;
    expect(connection).toMatchObject({
      provider: "shortcut",
      externalId: "ws-acme",
      label: "Acme",
      auth: "pat",
      status: "active",
    });
    expect(connection).not.toHaveProperty("credentials");
    expect(webhook).toEqual({
      url: `${testEnv.PUBLIC_API_URL}/webhooks/shortcut/${connection.id}`,
      secret: expect.stringMatching(/^[0-9a-f]{64}$/),
      registered: true,
    });
    expect(sc.webhooksAdded().map((c) => c.body)).toEqual([{ webhook_url: webhook.url, secret: webhook.secret }]);

    const [row] = await stored.connections(project.teamId);
    expect(row?.credentials).toMatch(/^v1\./);
    expect(row?.credentials).not.toContain(SC_TOKEN);

    const listed = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers });
    expect(((await listed.json()) as { shortcut: unknown }).shortcut).toEqual({ available: true });
  });

  it("gives a member's token the webhook to add by hand, and tries again on reconnect", async () => {
    fakeShortcut({ webhooks: "member" });
    const { project, headers } = await setup();
    const first = (await (await connect(headers, project.teamId, SC_TOKEN)).json()) as Connected;
    expect(first.webhook.registered).toBe(false);

    const shown = await app.request(`/api/integrations/connections/${first.connection.id}/shortcut-webhook`, {
      headers,
    });
    expect(await shown.json()).toEqual(first.webhook);

    // An admin's token, the same workspace: the same connection and secret,
    // now added.
    vi.unstubAllGlobals();
    const sc = fakeShortcut();
    const again = (await (await connect(headers, project.teamId, SC_TOKEN)).json()) as Connected;
    expect(again.connection.id).toBe(first.connection.id);
    expect(again.webhook).toEqual({ ...first.webhook, registered: true });
    expect(sc.webhooksAdded()).toHaveLength(1);

    // Once added, a reconnect doesn't add a second one.
    await connect(headers, project.teamId, SC_TOKEN);
    expect(sc.webhooksAdded()).toHaveLength(1);
    expect(await stored.connections(project.teamId)).toHaveLength(1);
  });

  it("reconnects a connection whose token was rejected, active again", async () => {
    fakeShortcut();
    const { me, project, headers } = await setup();
    const old = await makeShortcutConnection(me.id, { token: "old-token" });
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");
    const res = await connect(headers, project.teamId, SC_TOKEN);
    expect(((await res.json()) as Connected).connection).toMatchObject({ id: old.id, status: "active" });
    const creds = await openShortcut(
      testDeps.integrations.shortcut!,
      (await getStore().integrations.getConnection(old.id))!,
    );
    expect(creds).toMatchObject({ token: SC_TOKEN, webhookSecret: old.creds.webhookSecret });
  });

  it("refuses a new token for a connection when it is another workspace's", async () => {
    fakeShortcut();
    const { me, project, headers } = await setup();
    const other = await getStore().integrations.saveConnection({
      teamId: project.teamId,
      provider: "shortcut",
      externalId: "ws-globex",
      label: "Globex",
      auth: "pat",
      credentials: asSealedCredentials("v1.unused"),
    });
    const res = await connect(headers, project.teamId, SC_TOKEN, other.id);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(
      "That token is for the Acme workspace, not Globex. To send to Acme instead, disconnect Globex first.",
    );
    expect(await stored.connections(project.teamId)).toHaveLength(1);

    // The same workspace's connection takes it.
    const acme = await makeShortcutConnection(me.id, { token: "old-token" });
    expect((await connect(headers, project.teamId, SC_TOKEN, acme.id)).status).toBe(201);
  });

  it("is for the Team's admins only", async () => {
    fakeShortcut();
    const { headers } = await setup();
    const other = await makeProject((await makeUser()).id);
    expect((await connect(headers, other.teamId, SC_TOKEN)).status).toBe(404);
  });
});

describe("Shortcut setup lookups", () => {
  it("lists workflows with their states, teams and labels, as the connection", async () => {
    fakeShortcut();
    const { me, headers } = await setup();
    const conn = await makeShortcutConnection(me.id);
    const get = async (path: string) => {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await get("workflows")).toEqual([
      { id: 500000020, name: "Design", defaultStateId: 500000021, states: expect.any(Array) },
      {
        id: 500000010,
        name: "Engineering",
        defaultStateId: READY,
        states: [
          { id: READY, name: "Ready for Dev", type: "unstarted" },
          { id: IN_PROGRESS, name: "In Progress", type: "started" },
          { id: DONE, name: "Done", type: "done" },
          { id: DEPLOYED, name: "Deployed", type: "done" },
        ],
      },
    ]);
    expect(await get("groups")).toEqual([
      { id: "g-mobile", name: "Mobile", workflowIds: [500000020] },
      { id: "g-web", name: "Web", workflowIds: [500000010] },
    ]);
    expect(await get("labels")).toEqual([{ id: 1, name: "tellfix" }]);
  });

  it("marks the connection when Shortcut rejects its token, and answers 409 rather than 401", async () => {
    fakeShortcut({ rejectAll: true });
    const { me, headers } = await setup();
    const conn = await makeShortcutConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/workflows`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("is only for Shortcut connections", async () => {
    fakeShortcut();
    const { me, headers } = await setup();
    const github = await makeConnection(me.id);
    expect((await app.request(`/api/integrations/connections/${github.id}/workflows`, { headers })).status).toBe(404);
    expect((await app.request(`/api/integrations/connections/${github.id}/shortcut-webhook`, { headers })).status).toBe(
      404,
    );
  });
});

describe("saving a Shortcut destination", () => {
  const input = {
    workflowId: 500000010,
    stateId: READY,
    doneStateId: DONE,
    groupId: "g-web",
    labels: ["tellfix", " tellfix ", "bug"],
  };

  function put(headers: Record<string, string>, projectId: string, connectionId: string, config: unknown) {
    return app.request(`/api/projects/${projectId}/destinations/shortcut`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId, config }),
    });
  }

  it("looks each pick up for its name, then saves", async () => {
    fakeShortcut();
    const { me, project, headers } = await setup();
    const conn = await makeShortcutConnection(me.id);
    const res = await put(headers, project.id, conn.id, { ...input, syncStatus: false });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: unknown }).config).toEqual({
      ...SHORTCUT_CONFIG,
      labels: ["tellfix", "bug"],
      syncStatus: false,
    });
  });

  it("answers 422 for a state that isn't the workflow's, a done state that isn't done, or a team that's gone", async () => {
    fakeShortcut();
    const { me, project, headers } = await setup();
    const conn = await makeShortcutConnection(me.id);
    const error = async (config: unknown) => {
      const res = await put(headers, project.id, conn.id, config);
      expect(res.status).toBe(422);
      return ((await res.json()) as { error: string }).error;
    };
    expect(await error({ ...input, stateId: 500000021 })).toMatch(/isn't in the Engineering workflow/);
    expect(await error({ ...input, doneStateId: IN_PROGRESS })).toMatch(/In Progress isn't a done state/);
    expect(await error({ ...input, stateId: DONE })).toMatch(/can't start in Done/);
    expect(await error({ ...input, groupId: "g-gone" })).toMatch(/team isn't in Shortcut/);
    expect(await error({ ...input, groupId: "g-mobile" })).toMatch(/Mobile doesn't use the Engineering workflow/);
    expect(await error({ ...input, workflowId: 1 })).toMatch(/workflow isn't in Shortcut/);
    expect(await stored.destinations()).toEqual([]);
  });

  it("marks the connection when its token is rejected on save", async () => {
    fakeShortcut({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeShortcutConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Shortcut rejected the token. Connect Shortcut again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("delivering to Shortcut", () => {
  it("files a report from /ingest as a bug story with its screenshot uploaded", async () => {
    const sc = fakeShortcut();
    const { me, project } = await setup();
    const conn = await makeShortcutConnection(me.id);
    await makeShortcutDestination(project.id, conn.id);

    const fd = new FormData();
    fd.append(
      "json",
      JSON.stringify({
        projectKey: project.key,
        kind: "bug",
        text: "Invoice total is wrong",
        metadata: {
          url: "https://app.fabrikam.example/invoices/7",
          title: "Invoice 7",
          viewport: { width: 1440, height: 900 },
          devicePixelRatio: 2,
          userAgent: "Mozilla/5.0 Chrome/130",
          language: "en-US",
          timezone: "America/New_York",
          consoleErrors: ["TypeError: total is undefined"],
          identity: { id: "u-9", name: "Ana Lima", email: "ana@fabrikam.example" },
        },
      }),
    );
    fd.append("screenshot", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "s.png", { type: "image/png" }));
    const res = await app.request("/ingest", { method: "POST", body: fd });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const [delivery] = await settled(id);
    expect(delivery).toMatchObject({
      status: "sent",
      provider: "shortcut",
      externalId: "100",
      externalUrl: "https://app.shortcut.com/acme/story/100",
    });
    const upload = sc.calls.find((c) => c.path === "/api/v3/files");
    expect(upload?.body).toEqual(["screenshot.png"]);
    const [story] = sc.created();
    expect(story).toMatchObject({
      name: "Invoice total is wrong",
      story_type: "bug",
      workflow_state_id: READY,
      group_id: "g-web",
      labels: [{ name: "tellfix" }],
      file_ids: [9000],
    });
    const description = String(story?.description);
    expect(description).toContain("![Screenshot](https://media.app.shortcut.com/");
    expect(description).not.toContain("/f/");
    expect(description).toContain("TypeError: total is undefined");
  });

  it("files a feature request as a feature", async () => {
    const sc = fakeShortcut();
    const { me, project } = await setup();
    const conn = await makeShortcutConnection(me.id);
    await makeShortcutDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, {
      kind: "feature",
      importance: "important",
      text: "Bulk export",
      screenshotKey: null,
    });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery?.status).toBe("sent");
    expect(sc.created()[0]).toMatchObject({ story_type: "feature", name: "Bulk export" });
  });

  it("marks a connection whose token is rejected, and stops calling until it is reconnected", async () => {
    const sc = fakeShortcut({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeShortcutConnection(me.id);
    await makeShortcutDestination(project.id, conn.id);

    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Shortcut rejected the token. Connect Shortcut again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

    const callsBefore = sc.calls.length;
    const [skipped] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(skipped?.status).toBe("failed");
    expect(sc.calls).toHaveLength(callsBefore);
  });

  it("sends a test report through the saved destination and links its story", async () => {
    const sc = fakeShortcut();
    const { me, project, headers } = await setup();
    const conn = await makeShortcutConnection(me.id);
    await makeShortcutDestination(project.id, conn.id);
    const res = await app.request(`/api/projects/${project.id}/destinations/shortcut/test`, {
      method: "POST",
      headers,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ externalId: "100", url: "https://app.shortcut.com/acme/story/100" });
    expect(sc.created()[0]?.name).toBe("Test report from Tellfix");
  });
});

/** A report already filed as a Shortcut story, in Ready for Dev. */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const sc = fakeShortcut();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const conn = await makeShortcutConnection(me.id);
  await makeShortcutDestination(project.id, conn.id, {
    config: { ...SHORTCUT_CONFIG, ...(opts.syncStatus !== undefined && { syncStatus: opts.syncStatus }) },
  });
  const issue = await makeIssue(project.id, { screenshotKey: null });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  const storyId = Number(delivery?.externalId);
  return { sc, conn, issue, storyId, cookie: await authCookie(me.id) };
}

async function statusOf(issueId: string) {
  const issue = await getStore().issues.get(issueId);
  return { status: issue?.status, closeReason: issue?.closeReason };
}

function triage(issueId: string, cookie: string, body: unknown) {
  return app.request(`/api/issues/${issueId}`, {
    method: "PATCH",
    headers: { cookie, ...JSON_HEADERS },
    body: JSON.stringify(body),
  });
}

describe("Tellfix to Shortcut", () => {
  it("moves the story to the done state when the report is resolved, and back when it is reopened", async () => {
    const { sc, issue, storyId, cookie } = await filed();
    expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(sc.moves()).toHaveLength(1));
    expect(sc.moves()[0]).toEqual({ path: `/api/v3/stories/${storyId}`, state: DONE });

    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(sc.moves()).toHaveLength(2));
    expect(sc.moves()[1]?.state).toBe(READY);
  });

  const pushToShortcut = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
    pushStatusEverywhere(testDeps, before, issue);

  it("leaves a story already on that side where it is", async () => {
    const { sc, issue, storyId } = await filed();
    sc.stories.get(storyId)!.workflow_state_id = DEPLOYED;
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToShortcut("new", (await getStore().issues.get(issue.id))!);
    // Deployed is done already: not moved back to Done.
    expect(sc.moves()).toEqual([]);
  });

  it("uses the story's own workflow when it has moved to another", async () => {
    const { sc, issue, storyId } = await filed();
    Object.assign(sc.stories.get(storyId)!, { workflow_id: 500000020, workflow_state_id: 500000021 });
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToShortcut("new", (await getStore().issues.get(issue.id))!);
    expect(sc.moves()).toEqual([{ path: `/api/v3/stories/${storyId}`, state: 500000023 }]);
  });

  it("does nothing within a side, or with sync off", async () => {
    const { sc, issue } = await filed();
    const row = (await getStore().issues.get(issue.id))!;
    const at = (status: IssueStatus) => ({ ...row, status });
    await pushToShortcut("new", at("in_progress"));
    await pushToShortcut("resolved", at("closed"));
    expect(sc.calls.filter((c) => c.path.startsWith("/api/v3/stories/"))).toEqual([]);

    const off = await filed({ syncStatus: false });
    await pushToShortcut("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.sc.moves()).toEqual([]);
  });

  it("marks the connection when Shortcut rejects the token, and logs without throwing", async () => {
    const { conn, issue } = await filed();
    vi.unstubAllGlobals();
    fakeShortcut({ rejectAll: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToShortcut("new", (await getStore().issues.get(issue.id))!);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Unauthorized"));
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    error.mockRestore();
  });
});

describe("Shortcut to Tellfix", () => {
  it("resolves the report when its story moves to a done state, and reopens it when it moves out", async () => {
    const { sc, conn, issue, storyId } = await filed();
    sc.stories.get(storyId)!.workflow_state_id = DEPLOYED;
    const res = await sendShortcutEvent(conn.id, storyMoved(storyId, READY, DEPLOYED), conn.creds.webhookSecret);
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect(await getStore().triage.listEvents(issue.id)).toMatchObject([
      { kind: "status", from: "new", to: "resolved", actorId: null },
    ]);

    sc.stories.get(storyId)!.workflow_state_id = IN_PROGRESS;
    await sendShortcutEvent(conn.id, storyMoved(storyId, DEPLOYED, IN_PROGRESS), conn.creds.webhookSecret);
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
  });

  it("finds a story filed before the workspace's URL slug changed", async () => {
    const sc = fakeShortcut();
    const { me, project, headers } = await setup();
    const conn = await makeShortcutConnection(me.id, { slug: "acme-old" });
    await makeShortcutDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery?.externalUrl).toMatch(/\/acme-old\/story\/\d+$/);

    // Reconnected after the rename: new stories link under the new slug.
    await connect(headers, project.teamId, SC_TOKEN);
    const creds = await openShortcut(
      testDeps.integrations.shortcut!,
      (await getStore().integrations.getConnection(conn.id))!,
    );
    expect(creds).toMatchObject({ slug: "acme", pastSlugs: ["acme-old"] });

    const storyId = Number(delivery?.externalId);
    sc.stories.get(storyId)!.workflow_state_id = DONE;
    await sendShortcutEvent(conn.id, storyMoved(storyId, READY, DONE), creds.webhookSecret);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
  });

  it("goes by where the story is now, so a late or repeated event changes nothing", async () => {
    const { conn, issue, storyId } = await filed();
    // Moved to Done and back before the event arrives.
    const event = storyMoved(storyId, READY, DONE);
    await sendShortcutEvent(conn.id, event, conn.creds.webhookSecret);
    await sendShortcutEvent(conn.id, event, conn.creds.webhookSecret);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("doesn't bounce Tellfix's own move back", async () => {
    const { sc, conn, issue, storyId, cookie } = await filed();
    await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" });
    await vi.waitFor(() => expect(sc.moves()).toHaveLength(1));
    // Shortcut tells us about the move Tellfix just made.
    await sendShortcutEvent(conn.id, storyMoved(storyId, READY, DONE), conn.creds.webhookSecret);
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
    expect(sc.moves()).toHaveLength(1);
  });

  it("refuses a bad signature, and an unknown connection", async () => {
    const { conn, storyId } = await filed();
    const event = storyMoved(storyId, READY, DONE);
    expect((await sendShortcutEvent(conn.id, event, "wrong-secret")).status).toBe(400);
    const unsigned = await app.request(`/webhooks/shortcut/${conn.id}`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(event),
    });
    expect(unsigned.status).toBe(400);
    expect((await sendShortcutEvent("no-such-connection", event, conn.creds.webhookSecret)).status).toBe(404);
  });

  it("ignores other events, other stories, another connection's stories, and sync off", async () => {
    const { sc, conn, issue, storyId } = await filed();
    sc.stories.get(storyId)!.workflow_state_id = DONE;
    const secret = conn.creds.webhookSecret;
    await sendShortcutEvent(
      conn.id,
      { actions: [{ id: storyId, entity_type: "story", action: "update", changes: { name: {} } }] },
      secret,
    );
    await sendShortcutEvent(conn.id, storyMoved(999999, READY, DONE), secret);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
    expect(sc.calls.filter((c) => c.method === "GET" && c.path.startsWith("/api/v3/stories/"))).toEqual([]);

    // Another Team's connection to the same workspace.
    const stranger = await makeShortcutConnection((await makeUser()).id, { webhookSecret: "other-secret" });
    await sendShortcutEvent(stranger.id, storyMoved(storyId, READY, DONE), "other-secret");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });

    const off = await filed({ syncStatus: false });
    off.sc.stories.get(off.storyId)!.workflow_state_id = DONE;
    await sendShortcutEvent(off.conn.id, storyMoved(off.storyId, READY, DONE), off.conn.creds.webhookSecret);
    expect(await statusOf(off.issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("marks the connection, and answers 200, when the token has been revoked", async () => {
    const { conn, issue, storyId } = await filed();
    vi.unstubAllGlobals();
    fakeShortcut({ rejectAll: true });
    const res = await sendShortcutEvent(conn.id, storyMoved(storyId, READY, DONE), conn.creds.webhookSecret);
    expect(res.status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });
});

describe("Shortcut and GitHub together", () => {
  it("moves the GitHub issue when the story moves, and the story when the GitHub issue moves", async () => {
    const sc = fakeShortcut();
    const github = fakeGithub();
    const me = await makeUser();
    const project = await makeProject(me.id);
    const scConn = await makeShortcutConnection(me.id);
    await makeShortcutDestination(project.id, scConn.id);
    await makeDestination(project.id, (await makeConnection(me.id, "4242")).id, {
      config: { owner: "acme", repo: "web", labels: [] },
    });
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const deliveries = await deliverIssue(testDeps, issue.id);
    const storyId = Number(deliveries.find((d) => d.provider === "shortcut")?.externalId);
    const githubUrl = deliveries.find((d) => d.provider === "github")?.externalUrl;
    const number = Number(githubUrl?.split("/").pop());

    // Done in Shortcut: the report resolves, and its GitHub issue closes.
    sc.stories.get(storyId)!.workflow_state_id = DONE;
    await sendShortcutEvent(scConn.id, storyMoved(storyId, READY, DONE), scConn.creds.webhookSecret);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await vi.waitFor(() => expect(github.stateCalls()).toHaveLength(1));
    expect(github.stateCalls()[0]?.body).toMatchObject({ state: "closed", state_reason: "completed" });
    // Shortcut, where the change came from, isn't asked again.
    expect(sc.moves()).toEqual([]);

    // Reopened on GitHub: the report reopens, and its story leaves Done.
    github.setIssue(number, "open", "reopened");
    await sendGithubEvent(
      { action: "reopened", installation: { id: 4242 }, issue: { html_url: githubUrl }, sender: { login: "octocat" } },
      { event: "issues" },
    );
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
    await vi.waitFor(() => expect(sc.moves()).toHaveLength(1));
    expect(sc.moves()[0]).toEqual({ path: `/api/v3/stories/${storyId}`, state: READY });
    expect(github.stateCalls()).toHaveLength(1);
  });
});

describe("Linear, Shortcut and GitHub together", () => {
  it("moves the other two when one moves, never back to where the change came from", async () => {
    const sc = fakeShortcut();
    const github = fakeGithub();
    const linear = fakeLinear();
    const me = await makeUser();
    const project = await makeProject(me.id);
    const scConn = await makeShortcutConnection(me.id);
    await makeShortcutDestination(project.id, scConn.id);
    await makeLinearDestination(project.id, (await makeLinearConnection(me.id)).id);
    await makeDestination(project.id, (await makeConnection(me.id, "4242")).id, {
      config: { owner: "acme", repo: "web", labels: [] },
    });
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const deliveries = await deliverIssue(testDeps, issue.id);
    expect(deliveries.map((d) => [d.provider, d.status]).sort()).toEqual([
      ["github", "sent"],
      ["linear", "sent"],
      ["shortcut", "sent"],
    ]);
    const storyId = Number(deliveries.find((d) => d.provider === "shortcut")?.externalId);
    const linearId = deliveries.find((d) => d.provider === "linear")!.externalId!;

    // Completed in Linear: the report resolves, its GitHub issue closes and
    // its story moves to Done; Linear isn't asked to move again.
    linear.move(linearId, "st-done");
    const res = await sendLinearEvent({
      type: "Issue",
      action: "update",
      data: { id: linearId },
      updatedFrom: { stateId: "st-triage" },
    });
    expect(res.status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await vi.waitFor(() => expect(github.stateCalls()).toHaveLength(1));
    expect(github.stateCalls()[0]?.body).toMatchObject({ state: "closed", state_reason: "completed" });
    await vi.waitFor(() => expect(sc.moves()).toHaveLength(1));
    expect(sc.moves()[0]).toEqual({ path: `/api/v3/stories/${storyId}`, state: DONE });
    expect(linear.moves()).toEqual([]);

    // Back to Ready in Shortcut: the report reopens, GitHub reopens and the
    // Linear issue leaves Done; the story isn't moved again.
    sc.stories.get(storyId)!.workflow_state_id = READY;
    await sendShortcutEvent(scConn.id, storyMoved(storyId, DONE, READY), scConn.creds.webhookSecret);
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
    await vi.waitFor(() => expect(github.stateCalls()).toHaveLength(2));
    expect(github.stateCalls()[1]?.body).toMatchObject({ state: "open" });
    await vi.waitFor(() => expect(linear.moves()).toEqual(["st-todo"]));
    expect(sc.moves()).toHaveLength(1);
  });
});
