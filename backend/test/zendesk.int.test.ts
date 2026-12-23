import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import type { EmailMessage } from "../src/email/types.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { pushStatusEverywhere } from "../src/integrations/syncs.ts";
import { openToken } from "../src/integrations/tokens.ts";
import { openWebhookSecret } from "../src/integrations/zendesk.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeIssue,
  makeProject,
  makeTeamProject,
  makeUser,
  makeZendeskConnection,
  makeZendeskDestination,
  REPORT_METADATA,
  settled,
} from "./helpers.ts";
import { fakeZendesk, sendZendeskEvent, ZD_TOKEN } from "./zendesk-fake.ts";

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
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/zendesk/callback`;

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, body: Record<string, unknown>) {
  return app.request("/api/integrations/zendesk/install", {
    method: "POST",
    headers: { cookie, ...JSON_HEADERS },
    body: JSON.stringify(body),
  });
}

async function stateFor(cookie: string, projectId: string, subdomain = "acme") {
  const { url } = (await (await startInstall(cookie, { projectId, subdomain })).json()) as { url: string };
  return new URL(url).searchParams.get("state")!;
}

function callback(cookie: string, params: Record<string, string>) {
  return app.request(`/api/integrations/zendesk/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

function put(headers: Record<string, string>, projectId: string, connectionId: string, config: unknown) {
  return app.request(`/api/projects/${projectId}/destinations/zendesk`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ connectionId, config }),
  });
}

describe("Zendesk availability", () => {
  it("reports Zendesk as available, and a connection without its token", async () => {
    const { me, project, cookie } = await setup();
    await makeZendeskConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { zendesk: unknown; connections: unknown[] };
    expect(body.zendesk).toEqual({ available: true });
    expect(body.connections).toMatchObject([
      { provider: "zendesk", externalId: "acme", label: "acme.zendesk.com", auth: "oauth" },
    ]);
    expect(raw).not.toContain(ZD_TOKEN);
  });

  it("says Zendesk isn't available, and 503s, on a deployment without a Zendesk client", async () => {
    const { integrations: { zendesk: _zendesk, ...integrations } = {}, ...options } = fromEnv();
    const without = createApp({ ...options, integrations });
    const { project, cookie } = await setup();
    const res = await without.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    expect(((await res.json()) as { zendesk: unknown }).zendesk).toEqual({ available: false });
    const install = await without.request("/api/integrations/zendesk/install", {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ projectId: project.id, subdomain: "acme" }),
    });
    expect(install.status).toBe(503);
  });
});

describe("connecting Zendesk", () => {
  it("sends the browser to the account's own sign-in with a signed state and PKCE, for admins only", async () => {
    const { me, project, cookie } = await setup();
    const res = await startInstall(cookie, { projectId: project.id, subdomain: "https://Acme.zendesk.com/agent" });
    expect(res.status).toBe(200);
    const url = new URL(((await res.json()) as { url: string }).url);
    expect(url.origin + url.pathname).toBe("https://acme.zendesk.com/oauth/authorizations/new");
    expect(url.searchParams.get("client_id")).toBe(testEnv.ZENDESK_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.searchParams.get("scope")).toBe("read write");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.toString()).not.toContain(testEnv.ZENDESK_CLIENT_SECRET);
    expect(JSON.parse(verify(url.searchParams.get("state")!, testEnv.AUTH_SECRET!)!)).toMatchObject({
      uid: me.id,
      teamId: project.teamId,
      projectId: project.id,
      provider: "zendesk",
      subdomain: "acme",
    });

    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), { projectId: project.id, subdomain: "acme" })).status).toBe(
      403,
    );
  });

  it("400s a subdomain that isn't one", async () => {
    const { project, cookie } = await setup();
    for (const subdomain of ["", "acme.evil.com/x", "a b", "-acme"]) {
      expect((await startInstall(cookie, { projectId: project.id, subdomain })).status).toBe(400);
    }
  });

  it("exchanges the code at the account, seals the token, and stores the account as a connection", async () => {
    const zd = fakeZendesk();
    const { project, cookie } = await setup();
    const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?zendesk=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "zendesk",
      externalId: "acme",
      label: "acme.zendesk.com",
      auth: "oauth",
      status: "active",
    });
    expect(JSON.stringify(conn?.credentials)).not.toContain(ZD_TOKEN);
    expect(await openToken(KEY, conn!)).toBe(ZD_TOKEN);
    expect(zd.calls[0]).toMatchObject({ method: "POST", host: "acme.zendesk.com", path: "/oauth/tokens" });
    expect(zd.calls[0]!.body).toMatchObject({ client_secret: testEnv.ZENDESK_CLIENT_SECRET, redirect_uri: CALLBACK });
  });

  it("reconnects a connection whose token was revoked, keeping its destination", async () => {
    fakeZendesk();
    const { me, project, cookie } = await setup();
    const old = await makeZendeskConnection(me.id, "zd-revoked");
    await makeZendeskDestination(project.id, old);
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    const rows = await stored.connections(project.teamId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, status: "active" });
    expect(await openToken(KEY, rows[0]!)).toBe(ZD_TOKEN);
    expect(await stored.destinations()).toHaveLength(1);
  });

  it("goes back to Settings saying how it ended, and 400s a forged or another person's state", async () => {
    fakeZendesk();
    const { project, cookie } = await setup();
    const back = async (params: Record<string, string>) => {
      const res = await callback(cookie, { ...params, state: await stateFor(cookie, project.id) });
      return new URL(res.headers.get("location")!).searchParams.get("zendesk");
    };
    expect(await back({ error: "access_denied" })).toBe("cancelled");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await back({ code: "bad-code" })).toBe("error");
    error.mockRestore();
    expect(await stored.connections(project.teamId)).toEqual([]);

    const state = await stateFor(cookie, project.id);
    expect((await callback(cookie, { code: "good-code", state: `${state}x` })).status).toBe(400);
    expect((await callback(await authCookie((await makeUser()).id), { code: "good-code", state })).status).toBe(400);
  });
});

describe("Zendesk pickers", () => {
  it("lists the groups tickets can be assigned to, for the Team's admins", async () => {
    fakeZendesk();
    const { me, project, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/zendesk-groups`, { headers });
    expect(await res.json()).toEqual([
      { id: "3", name: "Billing" },
      { id: "2", name: "Support" },
    ]);
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    const denied = await app.request(`/api/integrations/connections/${conn.id}/zendesk-groups`, {
      headers: { cookie: await authCookie(member.id) },
    });
    expect(denied.status).toBe(403);
  });

  it("marks the connection when Zendesk rejects its token, never answering 401", async () => {
    fakeZendesk({ rejectAll: true });
    const { me, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/zendesk-groups`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("saving a Zendesk destination", () => {
  it("names the group, tidies the tags, and makes a webhook and its trigger", async () => {
    const zd = fakeZendesk();
    const { me, project, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    const res = await put(headers, project.id, conn.id, { groupId: "2", tags: ["Feedback", "feedback", "web"] });
    expect(res.status).toBe(200);
    const saved = (await res.json()) as { config: Record<string, unknown> };
    expect(saved.config).toEqual({
      subdomain: "acme",
      group: { id: "2", name: "Support" },
      tags: ["feedback", "web"],
      // The dashboard sees the ids, never the secret.
      webhook: { id: "01WH1", triggerId: "901" },
    });
    expect([...zd.hooks.values()]).toMatchObject([
      { endpoint: `${testEnv.PUBLIC_API_URL}/webhooks/zendesk/${conn.id}/${project.id}` },
    ]);
    expect([...zd.triggers.values()]).toMatchObject([{ webhookId: "01WH1" }]);
    const [row] = await stored.destinations();
    const webhook = row?.provider === "zendesk" ? row.config.webhook : undefined;
    expect(webhook?.secret).toMatch(/^v1\./);
    expect(await openWebhookSecret(testDeps.integrations.zendesk!, conn, project.id, webhook!)).toBe("zdsec-1");
    const listed = await app.request(`/api/projects/${project.id}/destinations`, { headers });
    expect(await listed.text()).not.toContain(webhook!.secret!);
  });

  it("keeps the webhook on a save, makes it again when it is gone, and removes it with sync off or the destination", async () => {
    const zd = fakeZendesk();
    const { me, project, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    await put(headers, project.id, conn.id, { tags: [] });
    await put(headers, project.id, conn.id, { tags: ["x"] });
    expect([...zd.hooks.keys()]).toEqual(["01WH1"]);

    zd.hooks.get("01WH1")!.status = "inactive";
    await put(headers, project.id, conn.id, { tags: [] });
    expect([...zd.hooks.keys()]).toEqual(["01WH2"]);
    expect([...zd.triggers.keys()]).toEqual(["902"]);

    const off = await put(headers, project.id, conn.id, { tags: [], syncStatus: false });
    expect(((await off.json()) as { config: Record<string, unknown> }).config).not.toHaveProperty("webhook");
    expect(zd.hooks.size + zd.triggers.size).toBe(0);

    await put(headers, project.id, conn.id, { tags: [] });
    expect(zd.hooks.size).toBe(1);
    expect(
      (await app.request(`/api/projects/${project.id}/destinations/zendesk`, { method: "DELETE", headers })).status,
    ).toBe(200);
    expect(zd.hooks.size + zd.triggers.size).toBe(0);
  });

  it("makes both again when only the trigger is gone, and cleans up when Zendesk can't be reached", async () => {
    const zd = fakeZendesk();
    const { me, project, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    await put(headers, project.id, conn.id, { tags: [] });
    zd.triggers.clear();
    await put(headers, project.id, conn.id, { tags: [] });
    expect(zd.hooks.size).toBe(1);
    expect(zd.triggers.size).toBe(1);

    vi.unstubAllGlobals();
    const down = fakeZendesk({ failTriggers: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const other = await makeProject(me.id);
    const res = await put(headers, other.id, conn.id, { tags: [] });
    error.mockRestore();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: Record<string, unknown> }).config).not.toHaveProperty("webhook");
    expect(down.hooks.size + down.triggers.size).toBe(0);
  });

  it("removes the webhooks when the project is deleted, or Zendesk disconnected", async () => {
    const zd = fakeZendesk();
    const { me, project, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    await put(headers, project.id, conn.id, { tags: [] });
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, { tags: [] });
    expect(zd.hooks.size).toBe(2);
    expect((await app.request(`/api/projects/${project.id}`, { method: "DELETE", headers })).status).toBe(200);
    expect(zd.hooks.size).toBe(1);
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect(zd.hooks.size + zd.triggers.size).toBe(0);
    expect(await stored.destinations()).toEqual([]);
  });

  it("on disconnect, removes each destination's webhook and trigger on its own: one that fails doesn't keep the rest", async () => {
    const zd = fakeZendesk();
    const { me, project, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    await put(headers, project.id, conn.id, { tags: [] });
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, { tags: [] });
    const [first] = [...zd.triggers.keys()];

    vi.unstubAllGlobals();
    const failing = fakeZendesk({ failTriggerDelete: first });
    for (const [id, hook] of zd.hooks) failing.hooks.set(id, hook);
    for (const [id, trigger] of zd.triggers) failing.triggers.set(id, trigger);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    error.mockRestore();
    // The other destination's trigger and webhook are gone; only the one Zendesk refused stays.
    expect([...failing.triggers.keys()]).toEqual([first]);
    expect([...failing.hooks.values()].map((h) => h.id)).toEqual([failing.triggers.get(first!)!.webhookId]);
  });

  it("makes a destination's webhook and trigger again when Zendesk is connected again and they are gone", async () => {
    const zd = fakeZendesk();
    const { me, project, cookie, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    await put(headers, project.id, conn.id, { tags: [] });
    const before = (await stored.destinations())[0]!.config as { webhook?: { id: string } };
    expect(before.webhook?.id).toBe("01WH1");
    // Revoked, and an admin removed the webhook and trigger meanwhile.
    await getStore().integrations.setConnectionStatus(conn.id, "needs_reauth");
    zd.triggers.clear();
    zd.hooks.clear();

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await vi.waitFor(async () => {
      const config = (await stored.destinations())[0]!.config as { webhook?: { id: string; triggerId?: string } };
      expect(config.webhook?.id).toBe("01WH2");
    });
    expect(zd.hooks.size).toBe(1);
    expect(zd.triggers.size).toBe(1);
  });

  it("still saves, without sync, when the person who connected isn't a Zendesk admin", async () => {
    fakeZendesk({ role: "agent" });
    const { me, project, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await put(headers, project.id, conn.id, { tags: [] });
    error.mockRestore();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: Record<string, unknown> }).config).not.toHaveProperty("webhook");
  });

  it("removes the webhook and trigger it just made when the destination can't be saved", async () => {
    const zd = fakeZendesk();
    const { me, project, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    const failing = vi
      .spyOn(getStore().integrations, "saveDestination")
      .mockRejectedValueOnce(new Error("database went away"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await put(headers, project.id, conn.id, { tags: [] });
    expect(res.status).toBe(500);
    expect(zd.calls.some((c) => c.method === "POST" && c.path === "/api/v2/webhooks")).toBe(true);
    expect(zd.calls.some((c) => c.method === "DELETE" && c.path.startsWith("/api/v2/webhooks/"))).toBe(true);
    expect(zd.hooks.size).toBe(0);
    expect(zd.triggers.size).toBe(0);
    failing.mockRestore();
    error.mockRestore();
  });

  it("400s ids and tags Zendesk wouldn't take, 422s a group it doesn't have, and marks a rejected token", async () => {
    fakeZendesk();
    const { me, project, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    expect((await put(headers, project.id, conn.id, { groupId: "../2", tags: [] })).status).toBe(400);
    expect((await put(headers, project.id, conn.id, { tags: ["two words"] })).status).toBe(400);
    expect((await put(headers, project.id, conn.id, { groupId: "99", tags: [] })).status).toBe(422);

    vi.unstubAllGlobals();
    fakeZendesk({ rejectAll: true });
    const rejected = await put(headers, project.id, conn.id, { groupId: "2", tags: [] });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({
      error: "Zendesk rejected the token. Connect Zendesk again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("delivering to Zendesk", () => {
  it("files a report from /ingest as a ticket, its screenshot uploaded and attached, never as its reporter", async () => {
    const zd = fakeZendesk();
    const { me, project } = await setup();
    const conn = await makeZendeskConnection(me.id);
    await makeZendeskDestination(project.id, conn, { config: { group: { id: "2", name: "Support" }, tags: ["web"] } });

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
          identity: { email: "ada@fabrikam.example", name: "Ada" },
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
      provider: "zendesk",
      externalId: "101",
      externalUrl: "https://acme.zendesk.com/agent/tickets/101",
    });
    const t = zd.tickets.get(101)!;
    expect(t).toMatchObject({ subject: "Invoice total is wrong", groupId: 2, tags: ["tellfix", "web"] });
    // The connected person is the requester: nothing proves who sent it, and Zendesk would email them.
    expect(t.requester).toBeUndefined();
    expect(t.comment).toMatchObject({ public: false, uploads: ["up1"] });
    expect(String(t.comment.html_body)).toContain("TypeError: total is undefined");
    expect(String(t.comment.html_body)).toContain("https://acme.zendesk.com/attachments/token/a1/?name=screenshot.png");
    expect(String(t.comment.html_body)).not.toContain("/f/");
  });

  it("marks a connection whose token is revoked, and stops calling until it is reconnected", async () => {
    const zd = fakeZendesk({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeZendeskConnection(me.id);
    await makeZendeskDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Zendesk rejected the token. Connect Zendesk again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    const before = zd.calls.length;
    await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(zd.calls).toHaveLength(before);
  });

  it("sends a test report through the saved destination and links its ticket", async () => {
    const zd = fakeZendesk();
    const { me, project, headers } = await setup();
    const conn = await makeZendeskConnection(me.id);
    await makeZendeskDestination(project.id, conn);
    const res = await app.request(`/api/projects/${project.id}/destinations/zendesk/test`, { method: "POST", headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ externalId: "101", url: "https://acme.zendesk.com/agent/tickets/101" });
    expect(zd.tickets.get(101)?.subject).toBe("Test report from Tellfix");
  });
});

const HOOK = { id: "01WHtest", triggerId: "900", secret: "zdsec-test" };

/** A report already filed as a new Zendesk ticket, with the destination's webhook. */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const zd = fakeZendesk();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const conn = await makeZendeskConnection(me.id);
  await makeZendeskDestination(project.id, conn, {
    config: opts.syncStatus !== undefined ? { syncStatus: opts.syncStatus } : {},
    webhook: HOOK,
  });
  const issue = await makeIssue(project.id, { screenshotKey: null });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  const ticketId = Number(delivery!.externalId);
  return { zd, conn, project, issue, ticketId, cookie: await authCookie(me.id) };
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

const pushToZendesk = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
  pushStatusEverywhere(testDeps, before, issue);

describe("Tellfix to Zendesk", () => {
  it("solves the ticket when the report is resolved (assigning it), and opens it when the report is reopened", async () => {
    const { zd, issue, ticketId, cookie } = await filed();
    expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(zd.moves()).toHaveLength(1));
    expect(zd.moves()[0]).toEqual({ path: `/api/v2/tickets/${ticketId}`, status: "solved", assignee_id: 501 });

    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(zd.moves()).toHaveLength(2));
    expect(zd.moves()[1]).toEqual({ path: `/api/v2/tickets/${ticketId}`, status: "open" });
  });

  it("leaves a ticket already on that side, and can't reopen a closed one", async () => {
    const { zd, issue, ticketId } = await filed();
    zd.tickets.get(ticketId)!.status = "closed";
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToZendesk("new", (await getStore().issues.get(issue.id))!);
    expect(zd.moves()).toEqual([]);

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await getStore().triage.apply([issue.id], { status: "open" }, null);
    await pushToZendesk("resolved", (await getStore().issues.get(issue.id))!);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("can't reopen a closed ticket"));
    error.mockRestore();
    expect(zd.moves()).toEqual([]);
  });

  it("does nothing within a side, or with sync off", async () => {
    const { zd, issue } = await filed();
    const row = (await getStore().issues.get(issue.id))!;
    await pushToZendesk("new", { ...row, status: "in_progress" });
    await pushToZendesk("resolved", { ...row, status: "closed" });
    expect(zd.calls.filter((c) => c.path.startsWith("/api/v2/tickets/"))).toEqual([]);

    const off = await filed({ syncStatus: false });
    await pushToZendesk("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.zd.moves()).toEqual([]);
  });
});

describe("Zendesk to Tellfix", () => {
  it("resolves the report when its ticket is solved, and reopens it when the ticket is", async () => {
    const { zd, conn, project, issue, ticketId } = await filed();
    zd.tickets.get(ticketId)!.status = "solved";
    const res = await sendZendeskEvent(conn.id, project.id, { ticket_id: String(ticketId) }, HOOK.secret);
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect(await getStore().triage.listEvents(issue.id)).toMatchObject([
      { kind: "status", from: "new", to: "resolved", actorId: null },
    ]);

    zd.tickets.get(ticketId)!.status = "open";
    await sendZendeskEvent(conn.id, project.id, { ticket_id: String(ticketId) }, HOOK.secret);
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
  });

  it("goes by where the ticket is now, and doesn't bounce Tellfix's own change back", async () => {
    const { zd, conn, project, issue, ticketId, cookie } = await filed();
    zd.tickets.get(ticketId)!.status = "pending";
    await sendZendeskEvent(conn.id, project.id, { ticket_id: String(ticketId) }, HOOK.secret);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });

    await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" });
    await vi.waitFor(() => expect(zd.moves()).toHaveLength(1));
    await sendZendeskEvent(conn.id, project.id, { ticket_id: String(ticketId) }, HOOK.secret);
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
    expect(zd.moves()).toHaveLength(1);
  });

  it("emails the reporter once when a solved ticket resolves their report, as a dashboard Resolve does", async () => {
    const sent: EmailMessage[] = [];
    const withMail = createApp({
      ...fromEnv(),
      emailer: {
        send: async (m) => {
          sent.push(m);
          return { id: "msg_1" };
        },
      },
    });
    const { zd, conn, project } = await filed();
    await getStore().projects.update(project.id, { sendResolutionEmail: true });
    const issue = await makeIssue(project.id, {
      screenshotKey: null,
      metadata: { ...REPORT_METADATA, identity: { id: "7", email: "reporter@example.com" } },
    });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const ticketId = Number(delivery!.externalId);
    const event = { ticket_id: String(ticketId) };
    const send = () => sendZendeskEvent(conn.id, project.id, event, HOOK.secret, undefined, { via: withMail });

    zd.tickets.get(ticketId)!.status = "solved";
    expect((await send()).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await vi.waitFor(() => expect(sent.map((m) => m.to)).toEqual(["reporter@example.com"]));
    await vi.waitFor(async () => expect((await getStore().issues.get(issue.id))?.resolutionEmailSentAt).toBeTruthy());

    // Reopened and solved again in Zendesk, and the same call twice: no second email.
    zd.tickets.get(ticketId)!.status = "open";
    await send();
    zd.tickets.get(ticketId)!.status = "solved";
    await send();
    await send();
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toHaveLength(1);
  });

  it("takes and drops a call from another of the project's webhooks, which signs with its own secret", async () => {
    const { zd, conn, project, issue, ticketId } = await filed();
    zd.tickets.get(ticketId)!.status = "solved";
    const event = { ticket_id: String(ticketId) };
    const res = await sendZendeskEvent(conn.id, project.id, event, "an-older-webhooks-secret", undefined, {
      webhookId: "01WHold",
    });
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
    // Its own webhook, named, still counts.
    await sendZendeskEvent(conn.id, project.id, event, HOOK.secret, undefined, { webhookId: HOOK.id });
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
  });

  it("refuses a bad, missing or stale signature, and an address with no Zendesk destination", async () => {
    const { conn, project, ticketId } = await filed();
    const event = { ticket_id: String(ticketId) };
    expect((await sendZendeskEvent(conn.id, project.id, event, "wrong-secret")).status).toBe(400);
    expect((await sendZendeskEvent(conn.id, project.id, event, HOOK.secret, "2020-01-01T00:00:00Z")).status).toBe(400);
    const unsigned = await app.request(`/webhooks/zendesk/${conn.id}/${project.id}`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(event),
    });
    expect(unsigned.status).toBe(400);
    expect((await sendZendeskEvent("no-such-connection", project.id, event, HOOK.secret)).status).toBe(404);
    expect((await sendZendeskEvent(conn.id, "no-such-project", event, HOOK.secret)).status).toBe(404);
  });

  it("ignores unknown tickets, another project's, and sync off", async () => {
    const { zd, conn, project, issue, ticketId } = await filed();
    zd.tickets.get(ticketId)!.status = "solved";
    await sendZendeskEvent(conn.id, project.id, { ticket_id: "999" }, HOOK.secret);
    // The same account's webhook for another project of the Team: that project's tickets only.
    const other = await makeTeamProject(project.teamId);
    await makeZendeskDestination(other.id, conn, { webhook: { ...HOOK, secret: "zdsec-other" } });
    await sendZendeskEvent(conn.id, other.id, { ticket_id: String(ticketId) }, "zdsec-other");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });

    const off = await filed({ syncStatus: false });
    off.zd.tickets.get(off.ticketId)!.status = "solved";
    await sendZendeskEvent(off.conn.id, off.project.id, { ticket_id: String(off.ticketId) }, HOOK.secret);
    expect(await statusOf(off.issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("marks the connection, and answers 200, when the token has been revoked", async () => {
    const { conn, project, issue, ticketId } = await filed();
    vi.unstubAllGlobals();
    fakeZendesk({ rejectAll: true });
    const res = await sendZendeskEvent(conn.id, project.id, { ticket_id: String(ticketId) }, HOOK.secret);
    expect(res.status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });
});
