import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import type { EmailMessage } from "../src/email/types.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { pushStatusEverywhere } from "../src/integrations/syncs.ts";
import { openToken } from "../src/integrations/tokens.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeIntercomConnection,
  makeIntercomDestination,
  makeIssue,
  makeProject,
  makeUser,
  REPORT_METADATA,
  settled,
} from "./helpers.ts";
import { conversationEvent, fakeIntercom, IC_ME, IC_TOKEN, sendIntercomEvent } from "./intercom-fake.ts";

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
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/intercom/callback`;
const conversationUrl = (id: string) => `https://app.intercom.com/a/inbox/ws1/inbox/conversation/${id}`;

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string) {
  return app.request("/api/integrations/intercom/install", {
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
  return app.request(`/api/integrations/intercom/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

function put(headers: Record<string, string>, projectId: string, connectionId: string, config: unknown) {
  return app.request(`/api/projects/${projectId}/destinations/intercom`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ connectionId, config }),
  });
}

describe("Intercom availability", () => {
  it("restricts discovery, install and callbacks to the review team while the app is private", async () => {
    const ic = fakeIntercom();
    const review = await setup();
    const other = await setup();
    const options = fromEnv();
    const restricted = createApp({
      ...options,
      integrations: {
        ...options.integrations,
        intercom: { ...options.integrations!.intercom!, reviewTeamId: review.project.teamId },
      },
    });
    for (const { project, cookie } of [other, review]) {
      const allowed = project.teamId === review.project.teamId;
      const res = await restricted.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
      expect(((await res.json()) as { intercom: unknown }).intercom).toEqual({ available: allowed });
      const install = await restricted.request("/api/integrations/intercom/install", {
        method: "POST",
        headers: { cookie, ...JSON_HEADERS },
        body: JSON.stringify({ projectId: project.id }),
      });
      expect(install.status).toBe(allowed ? 200 : 503);
      // A legitimate state issued before the restriction must also respect it.
      const state = await stateFor(cookie, project.id);
      const result = await restricted.request(
        `/api/integrations/intercom/callback?${new URLSearchParams({ code: "good-code", state })}`,
        { headers: { cookie } },
      );
      expect(result.headers.get("location")).toBe(
        `${DASHBOARD}/projects/${project.id}/settings?intercom=${allowed ? "connected" : "error"}`,
      );
      expect(await stored.connections(project.teamId)).toHaveLength(allowed ? 1 : 0);
      if (!allowed) expect(ic.calls).toHaveLength(0);
    }
  });

  it("reports Intercom as available, and a connection without its token", async () => {
    const { me, project, cookie } = await setup();
    await makeIntercomConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { intercom: unknown; connections: unknown[] };
    expect(body.intercom).toEqual({ available: true });
    expect(body.connections).toMatchObject([{ provider: "intercom", externalId: "ws1", auth: "oauth" }]);
    expect(raw).not.toContain(IC_TOKEN);
  });

  it("says Intercom isn't available, and 503s, on a deployment without an Intercom app", async () => {
    const { integrations: { intercom: _intercom, ...integrations } = {}, ...options } = fromEnv();
    const without = createApp({ ...options, integrations });
    const { project, cookie } = await setup();
    const res = await without.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    expect(((await res.json()) as { intercom: unknown }).intercom).toEqual({ available: false });
    const install = await without.request("/api/integrations/intercom/install", {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(install.status).toBe(503);
  });
});

describe("connecting Intercom", () => {
  it("builds Intercom's authorize URL with a signed state, for admins only", async () => {
    const { me, project, cookie } = await setup();
    const res = await startInstall(cookie, project.id);
    const url = new URL(((await res.json()) as { url: string }).url);
    expect(url.origin + url.pathname).toBe("https://app.intercom.com/oauth");
    expect(url.searchParams.get("client_id")).toBe(testEnv.INTERCOM_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.toString()).not.toContain(testEnv.INTERCOM_CLIENT_SECRET);
    expect(JSON.parse(verify(url.searchParams.get("state")!, testEnv.AUTH_SECRET!)!)).toMatchObject({
      uid: me.id,
      projectId: project.id,
      provider: "intercom",
    });
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code, seals the token, and stores the workspace as a connection", async () => {
    const ic = fakeIntercom();
    const { project, cookie } = await setup();
    const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?intercom=connected`);
    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "intercom",
      externalId: "ws1",
      label: "Acme",
      auth: "oauth",
      status: "active",
    });
    expect(JSON.stringify(conn?.credentials)).not.toContain(IC_TOKEN);
    expect(await openToken(KEY, conn!)).toBe(IC_TOKEN);
    expect(ic.calls[0]).toEqual({
      method: "POST",
      path: "/auth/eagle/token",
      body: { code: "good-code", client_id: testEnv.INTERCOM_CLIENT_ID, client_secret: testEnv.INTERCOM_CLIENT_SECRET },
    });
  });

  it("reconnecting as another teammate moves the workspace's destinations to them", async () => {
    fakeIntercom({ me: { ...IC_ME, id: "992", name: "Ada Lovelace" } });
    const { me, project, cookie } = await setup();
    const conn = await makeIntercomConnection(me.id);
    await makeIntercomDestination(project.id, conn.id, { config: { team: { id: "55", name: "Support" } } });
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    const [d] = await getStore().integrations.listDestinationsByConnection(conn.id);
    expect(d).toMatchObject({
      provider: "intercom",
      enabled: true,
      config: { admin: { id: "992", name: "Ada Lovelace" }, team: { id: "55" } },
    });
  });

  it("goes back to Settings saying how it ended, and 400s a forged or another person's state", async () => {
    fakeIntercom();
    const { project, cookie } = await setup();
    const back = async (params: Record<string, string>) => {
      const res = await callback(cookie, { ...params, state: await stateFor(cookie, project.id) });
      return new URL(res.headers.get("location")!).searchParams.get("intercom");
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

describe("Intercom pickers and saving", () => {
  it("lists the workspace's teams", async () => {
    fakeIntercom();
    const { me, headers } = await setup();
    const conn = await makeIntercomConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/intercom-teams`, { headers });
    expect(await res.json()).toEqual([
      { id: "56", name: "Billing" },
      { id: "55", name: "Support" },
    ]);
  });

  it("saves the workspace, the admin who connected, and the team", async () => {
    fakeIntercom();
    const { me, project, headers } = await setup();
    const conn = await makeIntercomConnection(me.id);
    const res = await put(headers, project.id, conn.id, { teamId: "55" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: unknown }).config).toEqual({
      workspace: { id: "ws1", name: "Acme" },
      admin: { id: "991", name: "Grace Hopper" },
      team: { id: "55", name: "Support" },
    });
  });

  it("422s a team the workspace doesn't have, or a token for another workspace, and marks a rejected token", async () => {
    fakeIntercom();
    const { me, project, headers } = await setup();
    const conn = await makeIntercomConnection(me.id);
    expect((await put(headers, project.id, conn.id, { teamId: "99" })).status).toBe(422);
    expect((await put(headers, project.id, conn.id, { teamId: "../55" })).status).toBe(400);
    vi.unstubAllGlobals();
    fakeIntercom({ me: { ...IC_ME, app: { id_code: "other", name: "Other" } } });
    expect((await put(headers, project.id, conn.id, {})).status).toBe(422);
    vi.unstubAllGlobals();
    fakeIntercom({ rejectAll: true });
    const rejected = await put(headers, project.id, conn.id, {});
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({
      error: "Intercom rejected the token. Connect Intercom again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("delivering to Intercom", () => {
  it("files a report from /ingest as a conversation from a new lead for the reporter, with the report as a note", async () => {
    const ic = fakeIntercom();
    const { me, project } = await setup();
    const conn = await makeIntercomConnection(me.id);
    await makeIntercomDestination(project.id, conn.id, { config: { team: { id: "55", name: "Support" } } });
    // The project emails its reporters, so Intercom may too.
    await getStore().projects.update(project.id, { sendResolutionEmail: true });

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
          identity: { id: "u_7", email: "ada@fabrikam.example", name: "Ada" },
        },
      }),
    );
    fd.append("screenshot", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "s.png", { type: "image/png" }));
    const res = await app.request("/ingest", { method: "POST", body: fd });
    const { id } = (await res.json()) as { id: string };

    const [delivery] = await settled(id);
    expect(delivery).toMatchObject({
      status: "sent",
      provider: "intercom",
      externalId: "7001",
      externalUrl: conversationUrl("7001"),
    });
    // Never matched to a contact the workspace has: nothing proves who sent it.
    expect([...ic.contacts.values()]).toEqual([{ id: "c1", role: "lead", email: "ada@fabrikam.example", name: "Ada" }]);
    expect(ic.calls.some((c) => c.path === "/contacts/search")).toBe(false);
    const conversation = ic.conversations.get("7001")!;
    expect(conversation).toMatchObject({ from: { type: "lead", id: "c1" }, body: "Invoice total is wrong" });
    const [note, assignment] = conversation.parts;
    expect(note).toMatchObject({ message_type: "note", admin_id: "991" });
    expect(String(note!.body)).toContain("TypeError: total is undefined");
    expect(note!.attachment_urls).toEqual([expect.stringContaining("/f/")]);
    expect(assignment).toEqual({ message_type: "assignment", type: "team", admin_id: "991", assignee_id: "55" });
  });

  it("gives the lead no email while the project doesn't email its reporters, either way round", async () => {
    const ic = fakeIntercom();
    const { me, project } = await setup();
    const conn = await makeIntercomConnection(me.id);
    await makeIntercomDestination(project.id, conn.id);
    const identity = { id: "u_7", email: "ada@fabrikam.example", name: "Ada" };
    const report = () => makeIssue(project.id, { screenshotKey: null, metadata: { ...REPORT_METADATA, identity } });

    // Off, the default: nothing proves the address is the sender's, so Intercom never emails it.
    await deliverIssue(testDeps, (await report()).id);
    expect([...ic.contacts.values()]).toEqual([{ id: "c1", role: "lead", name: "Ada" }]);
    // Teammates still see who it was in the report's note.
    expect(String(ic.conversations.get("7001")!.parts[0]!.body)).toContain("ada@fabrikam.example");

    // A receipt email is opting in as much as a resolution email.
    await getStore().projects.update(project.id, { sendReceiptEmail: true });
    await deliverIssue(testDeps, (await report()).id);
    expect([...ic.contacts.values()][1]).toEqual({
      id: "c2",
      role: "lead",
      name: "Ada",
      email: "ada@fabrikam.example",
    });
  });

  it("marks a connection whose token is revoked, and stops calling until it is reconnected", async () => {
    const ic = fakeIntercom({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeIntercomConnection(me.id);
    await makeIntercomDestination(project.id, conn.id);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Intercom rejected the token. Connect Intercom again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    const before = ic.calls.length;
    await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(ic.calls).toHaveLength(before);
  });

  it("sends a test report through the saved destination and links its conversation", async () => {
    const ic = fakeIntercom();
    const { me, project, headers } = await setup();
    const conn = await makeIntercomConnection(me.id);
    await makeIntercomDestination(project.id, conn.id);
    const res = await app.request(`/api/projects/${project.id}/destinations/intercom/test`, {
      method: "POST",
      headers,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ externalId: "7001", url: conversationUrl("7001") });
    // No email or id: a lead, as an anonymous visitor is.
    expect([...ic.contacts.values()]).toMatchObject([{ role: "lead", name: "Tellfix" }]);
  });
});

/** A report already filed as an open Intercom conversation. */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const ic = fakeIntercom();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const conn = await makeIntercomConnection(me.id);
  await makeIntercomDestination(project.id, conn.id, {
    config: opts.syncStatus !== undefined ? { syncStatus: opts.syncStatus } : {},
  });
  const issue = await makeIssue(project.id, { screenshotKey: null });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  return { ic, conn, project, issue, conversationId: delivery!.externalId!, cookie: await authCookie(me.id) };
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

const pushToIntercom = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
  pushStatusEverywhere(testDeps, before, issue);

describe("Tellfix to Intercom", () => {
  it("closes the conversation when the report is resolved, and opens it when the report is reopened", async () => {
    const { ic, issue, conversationId, cookie } = await filed();
    await triage(issue.id, cookie, { status: "resolved" });
    await vi.waitFor(() => expect(ic.moves()).toHaveLength(1));
    expect(ic.moves()[0]).toEqual({ path: `/conversations/${conversationId}/parts`, type: "close" });
    expect(ic.conversations.get(conversationId)!.parts.at(-1)).toMatchObject({ admin_id: "991" });

    await triage(issue.id, cookie, { status: "open" });
    await vi.waitFor(() => expect(ic.moves()).toHaveLength(2));
    expect(ic.moves()[1]?.type).toBe("open");
  });

  it("leaves a conversation already on that side, and does nothing with sync off", async () => {
    const { ic, issue, conversationId } = await filed();
    ic.conversations.get(conversationId)!.state = "closed";
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToIntercom("new", (await getStore().issues.get(issue.id))!);
    expect(ic.moves()).toEqual([]);

    const off = await filed({ syncStatus: false });
    await pushToIntercom("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.ic.moves()).toEqual([]);
  });
});

describe("Intercom to Tellfix", () => {
  it("resolves the report when its conversation is closed, and reopens it when the customer replies", async () => {
    const { ic, issue, conversationId } = await filed();
    ic.conversations.get(conversationId)!.state = "closed";
    const res = await sendIntercomEvent(conversationEvent("conversation.admin.closed", conversationId));
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });

    ic.conversations.get(conversationId)!.state = "open";
    await sendIntercomEvent(conversationEvent("conversation.user.replied", conversationId));
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
  });

  it("emails the reporter once when a closed conversation resolves their report, as a dashboard Resolve does", async () => {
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
    const { ic, project } = await filed();
    await getStore().projects.update(project.id, { sendResolutionEmail: true });
    const issue = await makeIssue(project.id, {
      screenshotKey: null,
      metadata: { ...REPORT_METADATA, identity: { id: "7", email: "reporter@example.com" } },
    });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const conversationId = delivery!.externalId!;
    const send = (topic: string) => sendIntercomEvent(conversationEvent(topic, conversationId), undefined, withMail);

    ic.conversations.get(conversationId)!.state = "closed";
    expect((await send("conversation.admin.closed")).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await vi.waitFor(() => expect(sent.map((m) => m.to)).toEqual(["reporter@example.com"]));
    await vi.waitFor(async () => expect((await getStore().issues.get(issue.id))?.resolutionEmailSentAt).toBeTruthy());

    // Reopened by a reply, closed again, and the same notification twice: no second email.
    ic.conversations.get(conversationId)!.state = "open";
    await send("conversation.user.replied");
    ic.conversations.get(conversationId)!.state = "closed";
    await send("conversation.admin.closed");
    await send("conversation.admin.closed");
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toHaveLength(1);
  });

  it("drops a notification made over an hour ago: a replay changes nothing", async () => {
    const { ic, issue, conversationId } = await filed();
    ic.conversations.get(conversationId)!.state = "closed";
    const old = {
      ...conversationEvent("conversation.admin.closed", conversationId),
      created_at: Math.floor(Date.now() / 1000) - 2 * 3600,
    };
    expect(await (await sendIntercomEvent(old)).json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("goes by where the conversation is now: snoozed isn't done, and Tellfix's own change doesn't bounce", async () => {
    const { ic, issue, conversationId, cookie } = await filed();
    ic.conversations.get(conversationId)!.state = "snoozed";
    await sendIntercomEvent(conversationEvent("conversation.admin.closed", conversationId));
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });

    await triage(issue.id, cookie, { status: "closed", closeReason: "duplicate" });
    await vi.waitFor(() => expect(ic.moves()).toHaveLength(1));
    await sendIntercomEvent(conversationEvent("conversation.admin.closed", conversationId));
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "duplicate" });
  });

  it("refuses a bad or missing signature, and ignores the ping, other topics, other workspaces and sync off", async () => {
    const { ic, issue, conversationId } = await filed();
    ic.conversations.get(conversationId)!.state = "closed";
    const event = conversationEvent("conversation.admin.closed", conversationId);
    expect((await sendIntercomEvent(event, "wrong-secret")).status).toBe(400);
    const unsigned = await app.request("/webhooks/intercom", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(event),
    });
    expect(unsigned.status).toBe(400);
    expect(
      (await sendIntercomEvent({ type: "notification_event", app_id: "ws1", topic: "ping", data: {} })).status,
    ).toBe(200);
    await sendIntercomEvent({ ...event, topic: "conversation.admin.noted" });
    await sendIntercomEvent(conversationEvent("conversation.admin.closed", conversationId, "other-workspace"));
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });

    const off = await filed({ syncStatus: false });
    off.ic.conversations.get(off.conversationId)!.state = "closed";
    await sendIntercomEvent(conversationEvent("conversation.admin.closed", off.conversationId));
    expect(await statusOf(off.issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("marks the connection, and answers 200, when the app was uninstalled", async () => {
    const { conn, issue, conversationId } = await filed();
    vi.unstubAllGlobals();
    fakeIntercom({ rejectAll: true });
    const res = await sendIntercomEvent(conversationEvent("conversation.admin.closed", conversationId));
    expect(res.status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });
});
