import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { openWebhookSecret } from "../src/integrations/clickup.ts";
import { pushStatusEverywhere } from "../src/integrations/syncs.ts";
import { openToken } from "../src/integrations/tokens.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeClickupConnection,
  makeClickupDestination,
  makeIssue,
  makeLinearConnection,
  makeLinearDestination,
  makeProject,
  makeUser,
  settled,
} from "./helpers.ts";
import { CU_TOKEN, fakeClickup, sendClickupEvent, statusUpdated } from "./clickup-fake.ts";
import { fakeLinear, sendLinearEvent } from "./linear-fake.ts";

vi.mock("../src/lib/transcription.ts", () => ({
  transcribeAudio: vi.fn(),
  transcriptionEnabled: () => false,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const JSON_HEADERS = { "content-type": "application/json" };
const DASHBOARD = testEnv.DASHBOARD_ORIGIN ?? "http://localhost:5173";
const KEY = testEnv.INTEGRATIONS_ENCRYPTION_KEY!;
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/clickup/callback`;

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string) {
  return app.request("/api/integrations/clickup/install", {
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
  return app.request(`/api/integrations/clickup/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

describe("ClickUp availability", () => {
  it("reports ClickUp as available, and a connection without its token", async () => {
    const { me, project, cookie } = await setup();
    await makeClickupConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { clickup: unknown; connections: unknown[] };
    expect(body.clickup).toEqual({ available: true });
    expect(body.connections).toMatchObject([
      { provider: "clickup", externalId: "183", auth: "oauth", status: "active" },
    ]);
    expect(raw).not.toContain(CU_TOKEN);
  });

  it("says ClickUp isn't available, and 503s, on a deployment without a ClickUp app", async () => {
    const { integrations: { clickup: _clickup, ...integrations } = {}, ...options } = fromEnv();
    const without = createApp({ ...options, integrations });
    const { project, cookie, headers } = await setup();
    const res = await without.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    expect(((await res.json()) as { clickup: unknown }).clickup).toEqual({ available: false });
    const install = await without.request("/api/integrations/clickup/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(install.status).toBe(503);
  });
});

describe("connecting ClickUp", () => {
  it("builds ClickUp's authorize URL with a signed state, for admins only", async () => {
    const { me, project, cookie } = await setup();
    const res = await startInstall(cookie, project.id);
    expect(res.status).toBe(200);
    const url = new URL(((await res.json()) as { url: string }).url);
    expect(url.origin + url.pathname).toBe("https://app.clickup.com/api");
    expect(url.searchParams.get("client_id")).toBe(testEnv.CLICKUP_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.toString()).not.toContain(testEnv.CLICKUP_CLIENT_SECRET);
    expect(JSON.parse(verify(url.searchParams.get("state")!, testEnv.AUTH_SECRET!)!)).toMatchObject({
      uid: me.id,
      teamId: project.teamId,
      projectId: project.id,
      provider: "clickup",
    });

    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code, seals the token, and stores the ClickUp user as a connection", async () => {
    const cu = fakeClickup();
    const { project, cookie } = await setup();
    const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?clickup=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "clickup",
      externalId: "183",
      label: "Acme",
      auth: "oauth",
      status: "active",
    });
    expect(JSON.stringify(conn?.credentials)).not.toContain(CU_TOKEN);
    expect(await openToken(KEY, conn!)).toBe(CU_TOKEN);
    expect(cu.calls[0]).toEqual({
      method: "POST",
      path: "/api/v2/oauth/token",
      body: { client_id: testEnv.CLICKUP_CLIENT_ID, client_secret: testEnv.CLICKUP_CLIENT_SECRET, code: "good-code" },
    });
  });

  it("reconnects a connection whose token was revoked, keeping its destination", async () => {
    fakeClickup();
    const { me, project, cookie } = await setup();
    const old = await makeClickupConnection(me.id, "cu-revoked");
    await makeClickupDestination(project.id, old);
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    const rows = await stored.connections(project.teamId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, status: "active" });
    expect(await openToken(KEY, rows[0]!)).toBe(CU_TOKEN);
    expect(await stored.destinations()).toHaveLength(1);
  });

  it("goes back to Settings saying how it ended", async () => {
    const { project, cookie } = await setup();
    const back = async (params: Record<string, string>) => {
      const res = await callback(cookie, { ...params, state: await stateFor(cookie, project.id) });
      return new URL(res.headers.get("location")!).searchParams.get("clickup");
    };
    fakeClickup();
    expect(await back({ error: "access_denied" })).toBe("cancelled");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await back({ code: "bad-code" })).toBe("error");
    expect(await back({})).toBe("error");
    vi.unstubAllGlobals();
    fakeClickup({ teams: [] });
    expect(await back({ code: "good-code" })).toBe("no_workspace");
    error.mockRestore();
    expect(await stored.connections(project.teamId)).toEqual([]);
  });

  it("400s a forged state, another person's, and one signed for Slack", async () => {
    fakeClickup();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    expect((await callback(cookie, { code: "good-code", state: `${state}x` })).status).toBe(400);
    expect((await callback(await authCookie((await makeUser()).id), { code: "good-code", state })).status).toBe(400);
    const slack = await app.request("/api/integrations/slack/install", {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ projectId: project.id }),
    });
    const slackState = new URL(((await slack.json()) as { url: string }).url).searchParams.get("state")!;
    expect((await callback(cookie, { code: "good-code", state: slackState })).status).toBe(400);
  });
});

describe("ClickUp pickers", () => {
  it("lists Workspaces, spaces, lists in and out of folders, tags and a list's statuses", async () => {
    fakeClickup();
    const { me, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    const get = async (path: string) => {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await get("clickup-workspaces")).toEqual([{ id: "108", name: "Acme" }]);
    expect(await get("clickup-workspaces/108/spaces")).toEqual([{ id: "s1", name: "Product" }]);
    expect(await get("clickup-spaces/s1/lists")).toEqual([
      { id: "900100", name: "Bugs", folder: { id: "f1", name: "Engineering" } },
      { id: "900200", name: "Inbox" },
    ]);
    expect(await get("clickup-spaces/s1/tags")).toEqual([{ name: "tellfix" }, { name: "ux" }]);
    expect(await get("clickup-lists/900200")).toEqual({
      id: "900200",
      name: "Inbox",
      space: { id: "s1", name: "Product" },
      statuses: [
        { name: "new", type: "open" },
        { name: "triaged", type: "custom" },
        { name: "closed", type: "closed" },
      ],
    });
  });

  it("marks the connection when ClickUp rejects its token, never answering 401", async () => {
    fakeClickup({ rejectAll: true });
    const { me, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/clickup-workspaces`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("is for the Team's admins", async () => {
    fakeClickup();
    const { me, project } = await setup();
    const conn = await makeClickupConnection(me.id);
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    const res = await app.request(`/api/integrations/connections/${conn.id}/clickup-workspaces`, {
      headers: { cookie: await authCookie(member.id) },
    });
    expect(res.status).toBe(403);
  });
});

const input = { workspaceId: "108", spaceId: "s1", folderId: "f1", listId: "900100", tags: ["tellfix", " ux "] };

function put(headers: Record<string, string>, projectId: string, connectionId: string, config: unknown) {
  return app.request(`/api/projects/${projectId}/destinations/clickup`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ connectionId, config }),
  });
}

describe("saving a ClickUp destination", () => {
  it("names the picks, defaults done to the list's closed status, and adds a webhook for the list", async () => {
    const cu = fakeClickup();
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    const saved = (await res.json()) as { config: Record<string, unknown> };
    expect(saved.config).toEqual({
      workspace: { id: "108", name: "Acme" },
      space: { id: "s1", name: "Product" },
      folder: { id: "f1", name: "Engineering" },
      list: { id: "900100", name: "Bugs" },
      doneStatus: "complete",
      tags: ["tellfix", "ux"],
      // The dashboard sees the webhook's id, never its secret.
      webhook: { id: "wh-1" },
    });
    expect([...cu.hooks.values()]).toMatchObject([
      {
        teamId: "108",
        listId: "900100",
        events: ["taskStatusUpdated", "taskDeleted"],
        endpoint: `${testEnv.PUBLIC_API_URL}/webhooks/clickup/${conn.id}/${project.id}`,
      },
    ]);
    // Kept sealed, and it opens to ClickUp's secret.
    const [row] = await stored.destinations();
    const webhook = row?.provider === "clickup" ? row.config.webhook : undefined;
    expect(webhook?.secret).toMatch(/^v1\./);
    expect(await openWebhookSecret(testDeps.integrations.clickup!, conn, project.id, webhook!)).toBe("whsec-1");
    const listed = await app.request(`/api/projects/${project.id}/destinations`, { headers });
    expect(await listed.text()).not.toContain(webhook!.secret!);
  });

  it("keeps the webhook on a save for the same list, and swaps it for another list", async () => {
    const cu = fakeClickup();
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    await put(headers, project.id, conn.id, input);
    await put(headers, project.id, conn.id, { ...input, tags: [] });
    expect([...cu.hooks.keys()]).toEqual(["wh-1"]);

    const res = await put(headers, project.id, conn.id, {
      ...input,
      folderId: undefined,
      listId: "900200",
      status: "triaged",
      doneStatus: "closed",
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: unknown }).config).toMatchObject({
      list: { id: "900200", name: "Inbox" },
      status: "triaged",
      doneStatus: "closed",
      webhook: { id: "wh-2" },
    });
    expect([...cu.hooks.values()].map((h) => [h.id, h.listId])).toEqual([["wh-2", "900200"]]);
  });

  it("makes the webhook again on a save when ClickUp suspended it or it is gone", async () => {
    const cu = fakeClickup();
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    await put(headers, project.id, conn.id, input);
    cu.hooks.get("wh-1")!.health = "suspended";
    const res = await put(headers, project.id, conn.id, input);
    expect(((await res.json()) as { config: unknown }).config).toMatchObject({ webhook: { id: "wh-2" } });
    expect([...cu.hooks.keys()]).toEqual(["wh-2"]);

    cu.hooks.clear();
    const again = await put(headers, project.id, conn.id, input);
    expect(((await again.json()) as { config: unknown }).config).toMatchObject({ webhook: { id: "wh-3" } });
    expect([...cu.hooks.keys()]).toEqual(["wh-3"]);
  });

  it("removes the webhook when the project is deleted", async () => {
    const cu = fakeClickup();
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    await put(headers, project.id, conn.id, input);
    expect(cu.hooks.size).toBe(1);
    const res = await app.request(`/api/projects/${project.id}`, { method: "DELETE", headers });
    expect(res.status).toBe(200);
    expect(cu.hooks.size).toBe(0);
  });

  it("removes the webhook when sync is turned off, or the destination removed", async () => {
    const cu = fakeClickup();
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const off = await put(headers, project.id, conn.id, { ...input, syncStatus: false });
    expect(((await off.json()) as { config: Record<string, unknown> }).config).not.toHaveProperty("webhook");
    expect(cu.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect(cu.hooks.size).toBe(1);
    const del = await app.request(`/api/projects/${project.id}/destinations/clickup`, { method: "DELETE", headers });
    expect(del.status).toBe(200);
    expect(cu.hooks.size).toBe(0);
  });

  it("removes the connection's webhooks when it is disconnected", async () => {
    const cu = fakeClickup();
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, input);
    expect(cu.hooks.size).toBe(2);
    const res = await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers });
    expect(res.status).toBe(200);
    expect(cu.hooks.size).toBe(0);
    expect(await stored.destinations()).toEqual([]);
  });

  it("removes only the named connection's destination and webhook, and only its webhooks on disconnect", async () => {
    const cu = fakeClickup();
    const { me, project, headers } = await setup();
    const mine = await makeClickupConnection(me.id);
    // Another ClickUp user's connection in the same Team, sending another project.
    const theirs = await makeClickupConnection(me.id, CU_TOKEN, "184");
    const other = await makeProject(me.id);
    await put(headers, project.id, mine.id, input);
    await put(headers, other.id, theirs.id, input);
    expect(cu.hooks.size).toBe(2);
    const hookOf = (connectionId: string) =>
      [...cu.hooks.values()].find((h) => h.endpoint.includes(`/${connectionId}/`));

    // Stopping the other connection's destination on this project: there is none, so nothing goes.
    const wrong = await app.request(`/api/projects/${project.id}/destinations/clickup?connectionId=${theirs.id}`, {
      method: "DELETE",
      headers,
    });
    expect(wrong.status).toBe(200);
    expect(cu.hooks.size).toBe(2);
    expect((await stored.destinations()).map((d) => d.projectId).sort()).toEqual([project.id, other.id].sort());

    const right = await app.request(`/api/projects/${project.id}/destinations/clickup?connectionId=${mine.id}`, {
      method: "DELETE",
      headers,
    });
    expect(right.status).toBe(200);
    expect(hookOf(mine.id)).toBeUndefined();
    expect(hookOf(theirs.id)).toBeDefined();

    // Disconnecting one connection leaves the other's webhook in place.
    await put(headers, project.id, mine.id, input);
    expect(cu.hooks.size).toBe(2);
    expect((await app.request(`/api/integrations/connections/${mine.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect(hookOf(mine.id)).toBeUndefined();
    expect(hookOf(theirs.id)).toBeDefined();
  });

  it("400s ids that aren't ClickUp's before calling ClickUp", async () => {
    const cu = fakeClickup();
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    for (const bad of [
      { listId: "../team/108" },
      { spaceId: "s1/../../x" },
      { workspaceId: "108?x=1" },
      { folderId: "f1#" },
    ]) {
      expect((await put(headers, project.id, conn.id, { ...input, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect(cu.calls).toEqual([]);
  });

  it("still saves when ClickUp won't add the webhook, without one", async () => {
    fakeClickup({ failWebhooks: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: Record<string, unknown> }).config).not.toHaveProperty("webhook");
    error.mockRestore();
  });

  it("422s a list outside the space, unknown statuses, and a done status that isn't closed", async () => {
    fakeClickup();
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    const refused = async (config: unknown) => {
      const res = await put(headers, project.id, conn.id, config);
      expect(res.status).toBe(422);
      return ((await res.json()) as { error: string }).error;
    };
    expect(await refused({ ...input, workspaceId: "999" })).toMatch(/can't reach that Workspace/);
    expect(await refused({ ...input, spaceId: "s0" })).toMatch(/isn't in Acme/);
    expect(await refused({ ...input, listId: "404404" })).toMatch(/isn't in ClickUp any more/);
    expect(await refused({ ...input, status: "nope" })).toMatch(/no status called nope/);
    expect(await refused({ ...input, status: "complete" })).toMatch(/can't start in complete/);
    expect(await refused({ ...input, doneStatus: "in progress" })).toMatch(/isn't a closed or done status/);
    expect(await stored.destinations()).toEqual([]);
  });

  it("removes the webhook it just made when the destination can't be saved", async () => {
    const cu = fakeClickup();
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    const failing = vi
      .spyOn(getStore().integrations, "saveDestination")
      .mockRejectedValueOnce(new Error("database went away"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(500);
    expect(cu.calls.some((c) => c.method === "POST" && c.path.endsWith("/webhook"))).toBe(true);
    expect(cu.calls.some((c) => c.method === "DELETE" && c.path.includes("/webhook/"))).toBe(true);
    expect(cu.hooks.size).toBe(0);
    failing.mockRestore();
    error.mockRestore();
  });

  it("marks the connection when its token is rejected on save", async () => {
    fakeClickup({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "ClickUp rejected the token. Connect ClickUp again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("delivering to ClickUp", () => {
  it("files a report from /ingest as a task, its screenshot uploaded and shown in place of the public link", async () => {
    const cu = fakeClickup();
    const { me, project } = await setup();
    const conn = await makeClickupConnection(me.id);
    await makeClickupDestination(project.id, conn);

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
      provider: "clickup",
      externalId: "86t1",
      externalUrl: "https://app.clickup.com/t/86t1",
    });
    const [task] = cu.created();
    expect(task).toMatchObject({ name: "Invoice total is wrong", tags: ["tellfix"] });
    expect(task).not.toHaveProperty("status");
    expect(String(task?.markdown_content)).toContain("TypeError: total is undefined");
    expect(cu.calls.find((c) => c.path === "/api/v2/task/86t1/attachment")?.body).toEqual(["screenshot.png"]);
    const markdown = cu.tasks.get("86t1")!.markdown;
    expect(markdown).toContain("![Screenshot](https://t.clickup-attachments.com/att1/screenshot.png)");
    expect(markdown).not.toContain("/f/");
  });

  it("starts tasks in the destination's status", async () => {
    const cu = fakeClickup();
    const { me, project } = await setup();
    const conn = await makeClickupConnection(me.id);
    await makeClickupDestination(project.id, conn, { config: { status: "in progress" } });
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(delivery?.status).toBe("sent");
    expect(cu.created()[0]).toMatchObject({ status: "in progress" });
  });

  it("marks a connection whose token is revoked, and stops calling until it is reconnected", async () => {
    const cu = fakeClickup({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeClickupConnection(me.id);
    await makeClickupDestination(project.id, conn);

    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "ClickUp rejected the token. Connect ClickUp again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

    const callsBefore = cu.calls.length;
    const [skipped] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(skipped?.status).toBe("failed");
    expect(cu.calls).toHaveLength(callsBefore);
  });

  it("sends a test report through the saved destination and links its task", async () => {
    const cu = fakeClickup();
    const { me, project, headers } = await setup();
    const conn = await makeClickupConnection(me.id);
    await makeClickupDestination(project.id, conn);
    const res = await app.request(`/api/projects/${project.id}/destinations/clickup/test`, { method: "POST", headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ externalId: "86t1", url: "https://app.clickup.com/t/86t1" });
    expect(cu.created()[0]?.name).toBe("Test report from Tellfix");
  });
});

const HOOK = { id: "wh-test", secret: "whsec-test" };

/** A report already filed as a ClickUp task in "to do", with the destination's webhook. */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const cu = fakeClickup();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const conn = await makeClickupConnection(me.id);
  await makeClickupDestination(project.id, conn, {
    config: opts.syncStatus !== undefined ? { syncStatus: opts.syncStatus } : {},
    webhook: HOOK,
  });
  const issue = await makeIssue(project.id, { screenshotKey: null });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  const taskId = delivery!.externalId!;
  return { cu, conn, project, issue, taskId, cookie: await authCookie(me.id) };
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

const pushToClickup = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
  pushStatusEverywhere(testDeps, before, issue);

describe("Tellfix to ClickUp", () => {
  it("moves the task to the done status when the report is resolved, and back when it is reopened", async () => {
    const { cu, issue, taskId, cookie } = await filed();
    expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(cu.moves()).toHaveLength(1));
    expect(cu.moves()[0]).toEqual({ path: `/api/v2/task/${taskId}`, status: "complete" });

    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(cu.moves()).toHaveLength(2));
    // No start status set: the list's first.
    expect(cu.moves()[1]?.status).toBe("to do");
  });

  it("leaves a task already on that side where it is", async () => {
    const { cu, issue, taskId } = await filed();
    cu.tasks.get(taskId)!.status = "shipped";
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToClickup("new", (await getStore().issues.get(issue.id))!);
    expect(cu.moves()).toEqual([]);
  });

  it("uses the task's own list when it has moved to another", async () => {
    const { cu, issue, taskId } = await filed();
    Object.assign(cu.tasks.get(taskId)!, { listId: "900200", status: "triaged" });
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToClickup("new", (await getStore().issues.get(issue.id))!);
    expect(cu.moves()).toEqual([{ path: `/api/v2/task/${taskId}`, status: "closed" }]);
  });

  it("does nothing within a side, or with sync off", async () => {
    const { cu, issue } = await filed();
    const row = (await getStore().issues.get(issue.id))!;
    await pushToClickup("new", { ...row, status: "in_progress" });
    await pushToClickup("resolved", { ...row, status: "closed" });
    expect(cu.calls.filter((c) => c.path.startsWith("/api/v2/task/"))).toEqual([]);

    const off = await filed({ syncStatus: false });
    await pushToClickup("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.cu.moves()).toEqual([]);
  });

  it("marks the connection when ClickUp rejects the token, and logs without throwing", async () => {
    const { conn, issue } = await filed();
    vi.unstubAllGlobals();
    fakeClickup({ rejectAll: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToClickup("new", (await getStore().issues.get(issue.id))!);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Token invalid"));
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    error.mockRestore();
  });
});

describe("ClickUp to Tellfix", () => {
  it("resolves the report when its task moves to a closed status, and reopens it when it moves out", async () => {
    const { cu, conn, project, issue, taskId } = await filed();
    cu.tasks.get(taskId)!.status = "complete";
    const res = await sendClickupEvent(
      conn.id,
      project.id,
      statusUpdated(HOOK.id, taskId, "to do", "complete"),
      HOOK.secret,
    );
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect(await getStore().triage.listEvents(issue.id)).toMatchObject([
      { kind: "status", from: "new", to: "resolved", actorId: null },
    ]);

    cu.tasks.get(taskId)!.status = "in progress";
    await sendClickupEvent(conn.id, project.id, statusUpdated(HOOK.id, taskId, "complete", "in progress"), HOOK.secret);
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
  });

  it("goes by where the task is now, so a late or repeated event changes nothing", async () => {
    const { conn, project, issue, taskId } = await filed();
    const event = statusUpdated(HOOK.id, taskId, "to do", "complete");
    await sendClickupEvent(conn.id, project.id, event, HOOK.secret);
    await sendClickupEvent(conn.id, project.id, event, HOOK.secret);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("doesn't bounce Tellfix's own change back", async () => {
    const { cu, conn, project, issue, taskId, cookie } = await filed();
    await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" });
    await vi.waitFor(() => expect(cu.moves()).toHaveLength(1));
    await sendClickupEvent(conn.id, project.id, statusUpdated(HOOK.id, taskId, "to do", "complete"), HOOK.secret);
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
    expect(cu.moves()).toHaveLength(1);
  });

  it("refuses a bad or missing signature, and an address with no ClickUp destination", async () => {
    const { conn, project, taskId } = await filed();
    const event = statusUpdated(HOOK.id, taskId, "to do", "complete");
    expect((await sendClickupEvent(conn.id, project.id, event, "wrong-secret")).status).toBe(400);
    const unsigned = await app.request(`/webhooks/clickup/${conn.id}/${project.id}`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(event),
    });
    expect(unsigned.status).toBe(400);
    expect((await sendClickupEvent("no-such-connection", project.id, event, HOOK.secret)).status).toBe(404);
    expect((await sendClickupEvent(conn.id, "no-such-project", event, HOOK.secret)).status).toBe(404);
  });

  it("ignores another webhook's events, deletions, unknown tasks and sync off", async () => {
    const { cu, conn, project, issue, taskId } = await filed();
    cu.tasks.get(taskId)!.status = "complete";
    // An older webhook signs with its own secret: taken, so ClickUp doesn't count a failure.
    const old = await sendClickupEvent(
      conn.id,
      project.id,
      statusUpdated("wh-old", taskId, "to do", "complete"),
      "whsec-old",
    );
    expect(old.status).toBe(200);
    await sendClickupEvent(
      conn.id,
      project.id,
      { event: "taskDeleted", task_id: taskId, webhook_id: HOOK.id },
      HOOK.secret,
    );
    await sendClickupEvent(conn.id, project.id, statusUpdated(HOOK.id, "86zzz", "to do", "complete"), HOOK.secret);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });

    const off = await filed({ syncStatus: false });
    off.cu.tasks.get(off.taskId)!.status = "complete";
    await sendClickupEvent(
      off.conn.id,
      off.project.id,
      statusUpdated(HOOK.id, off.taskId, "to do", "complete"),
      HOOK.secret,
    );
    expect(await statusOf(off.issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("marks the connection, and answers 200, when the token has been revoked", async () => {
    const { conn, project, issue, taskId } = await filed();
    vi.unstubAllGlobals();
    fakeClickup({ rejectAll: true });
    const res = await sendClickupEvent(
      conn.id,
      project.id,
      statusUpdated(HOOK.id, taskId, "to do", "complete"),
      HOOK.secret,
    );
    expect(res.status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });
});

describe("ClickUp and Linear together", () => {
  it("moves the other when one moves, never back to where the change came from", async () => {
    const cu = fakeClickup();
    const linear = fakeLinear();
    const me = await makeUser();
    const project = await makeProject(me.id);
    const conn = await makeClickupConnection(me.id);
    await makeClickupDestination(project.id, conn, { webhook: HOOK });
    await makeLinearDestination(project.id, (await makeLinearConnection(me.id)).id);
    const issue = await makeIssue(project.id, { text: "Broken", screenshotKey: null });
    const deliveries = await deliverIssue(testDeps, issue.id);
    expect(deliveries.map((d) => [d.provider, d.status]).sort()).toEqual([
      ["clickup", "sent"],
      ["linear", "sent"],
    ]);
    const taskId = deliveries.find((d) => d.provider === "clickup")!.externalId!;
    const linearId = deliveries.find((d) => d.provider === "linear")!.externalId!;
    const taskReads = () => cu.calls.filter((c) => c.method === "GET" && c.path === `/api/v2/task/${taskId}`).length;

    // Closed in ClickUp: the report resolves and the Linear issue moves to
    // done. ClickUp is read once, for the event, and not pushed to.
    cu.tasks.get(taskId)!.status = "complete";
    const res = await sendClickupEvent(
      conn.id,
      project.id,
      statusUpdated(HOOK.id, taskId, "to do", "complete"),
      HOOK.secret,
    );
    expect(res.status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await vi.waitFor(() => expect(linear.moves()).toEqual(["st-done"]));
    await new Promise((r) => setTimeout(r, 50));
    expect(taskReads()).toBe(1);
    expect(cu.moves()).toEqual([]);

    // Reopened in Linear: the report reopens and the task goes back to the
    // list's first status; Linear isn't moved again.
    linear.move(linearId, "st-todo");
    const reopened = await sendLinearEvent({
      type: "Issue",
      action: "update",
      data: { id: linearId },
      updatedFrom: { stateId: "st-done" },
    });
    expect(reopened.status).toBe(200);
    expect((await statusOf(issue.id)).status).toBe("open");
    await vi.waitFor(() => expect(cu.moves()).toEqual([{ path: `/api/v2/task/${taskId}`, status: "to do" }]));
    expect(linear.moves()).toEqual(["st-done"]);
  });
});
