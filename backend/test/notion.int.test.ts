import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus, NotionDestinationConfig } from "@tellfix/shared";

import { app } from "../src/app.ts";
import type { EmailMessage } from "../src/email/types.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { openStoredTokens, type OAuthTokenSet } from "../src/integrations/oauth-tokens.ts";
import { pushStatusEverywhere } from "../src/integrations/syncs.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeIssue,
  makeNotionConnection,
  makeNotionDestination,
  makeProject,
  makeUser,
  REPORT_METADATA,
  settled,
} from "./helpers.ts";
import { NO_DS, NO_TOKEN, NO_WORKSPACE, fakeNotion, propertiesUpdated, sendNotionEvent } from "./notion-fake.ts";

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
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/notion/callback`;

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string) {
  return app.request("/api/integrations/notion/install", {
    method: "POST",
    headers: { cookie, ...JSON_HEADERS },
    body: JSON.stringify({ projectId }),
  });
}

async function authorizeUrl(cookie: string, projectId: string) {
  const { url } = (await (await startInstall(cookie, projectId)).json()) as { url: string };
  return new URL(url);
}

async function stateFor(cookie: string, projectId: string) {
  return (await authorizeUrl(cookie, projectId)).searchParams.get("state")!;
}

function callback(cookie: string, params: Record<string, string>) {
  return app.request(`/api/integrations/notion/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

describe("Notion availability", () => {
  it("reports Notion as available, and a connection without its tokens", async () => {
    const { me, project, cookie } = await setup();
    await makeNotionConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { notion: unknown; connections: unknown[] };
    expect(body.notion).toEqual({ available: true, webhooks: true });
    expect(body.connections).toMatchObject([
      { provider: "notion", externalId: NO_WORKSPACE.id, label: NO_WORKSPACE.name, auth: "oauth" },
    ]);
    expect(raw).not.toContain(NO_TOKEN);
  });

  it("says Notion isn't available, and 503s, on a deployment without its integration", async () => {
    const { project, cookie } = await setup();
    const bare = createApp({
      ...fromEnv(),
      integrations: { ...fromEnv().integrations, notion: undefined },
    } as Parameters<typeof createApp>[0]);
    const state = (await (
      await bare.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } })
    ).json()) as { notion: unknown };
    expect(state.notion).toEqual({ available: false, webhooks: false });
    const res = await bare.request("/api/integrations/notion/install", {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(res.status).toBe(503);
  });
});

describe("connecting Notion", () => {
  it("builds Notion's authorize URL as the user, with a signed state, for admins only", async () => {
    const { me, project, cookie } = await setup();
    const url = await authorizeUrl(cookie, project.id);
    expect(url.origin + url.pathname).toBe("https://api.notion.com/v1/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe(testEnv.NOTION_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("owner")).toBe("user");
    expect(url.searchParams.has("code_challenge")).toBe(false);
    expect(url.toString()).not.toContain(testEnv.NOTION_CLIENT_SECRET);
    const state = JSON.parse(verify(url.searchParams.get("state")!, testEnv.AUTH_SECRET!)!) as unknown;
    expect(state).toMatchObject({ uid: me.id, teamId: project.teamId, projectId: project.id, provider: "notion" });

    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code with HTTP Basic, seals both tokens, and stores the workspace as a connection", async () => {
    const no = fakeNotion();
    const { project, cookie } = await setup();
    const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?notion=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "notion",
      externalId: NO_WORKSPACE.id,
      label: NO_WORKSPACE.name,
      auth: "oauth",
      status: "active",
    });
    expect(String(conn?.credentials)).not.toContain("no-access");
    expect(await openStoredTokens<OAuthTokenSet>(KEY, conn!)).toMatchObject({
      accessToken: "no-access-2",
      refreshToken: "no-refresh-2",
    });
    expect(no.calls[0]).toMatchObject({
      method: "POST",
      path: "/v1/oauth/token",
      headers: { "notion-version": "2026-12-01" },
      body: { grant_type: "authorization_code", code: "good-code", redirect_uri: CALLBACK },
    });
    expect(JSON.stringify(no.calls[0]?.body)).not.toContain(testEnv.NOTION_CLIENT_SECRET);
  });

  it("keeps a grant that came with no refresh token, with no expiry, and uses it as it is", async () => {
    const no = fakeNotion({ noRefreshToken: true });
    const { project, cookie } = await setup();
    const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?notion=connected`);
    const [conn] = await stored.connections(project.teamId);
    expect(await openStoredTokens<OAuthTokenSet>(KEY, conn!)).toEqual({ accessToken: "no-access-2" });
    const lists = await app.request(`/api/integrations/connections/${conn!.id}/notion-data-sources`, {
      headers: { cookie },
    });
    expect(lists.status).toBe(200);
    expect(no.calls.filter((c) => c.path === "/v1/oauth/token")).toHaveLength(1);
  });

  it("reconnects a connection that needs it, keeping its destination", async () => {
    fakeNotion();
    const { me, project, cookie } = await setup();
    const old = await makeNotionConnection(me.id, { accessToken: "no-revoked" });
    await makeNotionDestination(project.id, old);
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    const rows = await stored.connections(project.teamId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, status: "active" });
    expect(await stored.destinations()).toHaveLength(1);
  });

  it("goes back to Settings saying how it ended, and 400s a state that isn't its own", async () => {
    fakeNotion();
    const { project, cookie } = await setup();
    const back = async (params: Record<string, string>) => {
      const res = await callback(cookie, { ...params, state: await stateFor(cookie, project.id) });
      return new URL(res.headers.get("location")!).searchParams.get("notion");
    };
    expect(await back({ error: "access_denied" })).toBe("cancelled");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await back({ code: "bad-code" })).toBe("error");
    expect(await back({})).toBe("error");
    error.mockRestore();
    expect(await stored.connections(project.teamId)).toEqual([]);

    const state = await stateFor(cookie, project.id);
    expect((await callback(cookie, { code: "good-code", state: `${state}x` })).status).toBe(400);
    expect((await callback(await authCookie((await makeUser()).id), { code: "good-code", state })).status).toBe(400);
    const asana = await app.request("/api/integrations/asana/install", {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ projectId: project.id }),
    });
    const asanaState = new URL(((await asana.json()) as { url: string }).url).searchParams.get("state")!;
    expect((await callback(cookie, { code: "good-code", state: asanaState })).status).toBe(400);
  });
});

describe("refreshing Notion tokens", () => {
  it("refreshes an expired access token once, and stores the new pair Notion rotated to", async () => {
    const no = fakeNotion();
    no.state.access = "no-access-0";
    const { me, headers } = await setup();
    const conn = await makeNotionConnection(me.id, { accessToken: "no-access-0", expiresAt: Date.now() - 1000 });
    expect(
      (await app.request(`/api/integrations/connections/${conn.id}/notion-data-sources`, { headers })).status,
    ).toBe(200);
    expect(no.refreshes()).toHaveLength(1);
    expect(no.refreshes()[0]?.body).toEqual({ grant_type: "refresh_token", refresh_token: "no-refresh-1" });
    const now = (await getStore().integrations.getConnection(conn.id))!;
    expect(await openStoredTokens<OAuthTokenSet>(KEY, now)).toMatchObject({
      accessToken: "no-access-2",
      refreshToken: "no-refresh-2",
    });

    await app.request(`/api/integrations/connections/${conn.id}/notion-data-sources`, { headers });
    expect(no.refreshes()).toHaveLength(1);
  });

  it("marks the connection when the refresh token is refused, and answers 409", async () => {
    fakeNotion({ deadGrant: true });
    const { me, headers } = await setup();
    const conn = await makeNotionConnection(me.id, { expiresAt: Date.now() - 1000 });
    const res = await app.request(`/api/integrations/connections/${conn.id}/notion-data-sources`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("Notion pickers", () => {
  it("lists the data sources shared with it, and one's properties for the mapping step", async () => {
    fakeNotion();
    const { me, headers } = await setup();
    const conn = await makeNotionConnection(me.id);
    const get = async (path: string) => {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await get("notion-data-sources")).toEqual([{ id: NO_DS, name: "Bugs" }]);
    const schema = (await get(`notion-data-sources/${NO_DS}`)) as {
      name: string;
      properties: Array<{ name: string; type: string }>;
    };
    expect(schema.name).toBe("Bugs");
    expect(schema.properties.map((p) => `${p.name}:${p.type}`)).toEqual([
      "Name:title",
      "Status:status",
      "Kind:select",
      "Importance:multi_select",
      "Fixed:checkbox",
      "Notes:rich_text",
    ]);
    expect(schema.properties[1]).toMatchObject({
      options: [{ id: "o-new", group: "To-do" }, { id: "o-doing" }, { id: "o-done", group: "Complete" }],
    });
  });

  it("404s a data source id that could step out of its API path, without calling Notion", async () => {
    const no = fakeNotion();
    const { me, headers } = await setup();
    const conn = await makeNotionConnection(me.id);
    for (const bad of ["..", `${NO_DS}%2F..%2Fusers`, `${NO_DS}%3Fx`, "bugs"]) {
      const res = await app.request(`/api/integrations/connections/${conn.id}/notion-data-sources/${bad}`, { headers });
      expect(res.status, bad).toBe(404);
    }
    expect(no.calls).toEqual([]);
  });

  it("marks the connection when Notion rejects its token, never answering 401, and is for admins", async () => {
    fakeNotion({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeNotionConnection(me.id);
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect(
      (
        await app.request(`/api/integrations/connections/${conn.id}/notion-data-sources`, {
          headers: { cookie: await authCookie(member.id) },
        })
      ).status,
    ).toBe(403);
    const res = await app.request(`/api/integrations/connections/${conn.id}/notion-data-sources`, { headers });
    expect(res.status).toBe(409);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

const input = {
  dataSourceId: NO_DS,
  titlePropertyId: "title",
  status: { propertyId: "st%3A", doneOptionId: "o-done", openOptionId: "o-new" },
  kindPropertyId: "kd",
  importancePropertyId: "im",
};

function put(headers: Record<string, string>, projectId: string, connectionId: string, config: unknown) {
  return app.request(`/api/projects/${projectId}/destinations/notion`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ connectionId, config }),
  });
}

describe("saving a Notion destination", () => {
  it("names each pick from the data source's schema", async () => {
    fakeNotion();
    const { me, project, headers } = await setup();
    const conn = await makeNotionConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: unknown }).config).toEqual({
      workspace: NO_WORKSPACE,
      dataSource: { id: NO_DS, name: "Bugs" },
      title: { id: "title", name: "Name", type: "title" },
      status: {
        property: { id: "st%3A", name: "Status", type: "status" },
        done: { id: "o-done", name: "Done" },
        open: { id: "o-new", name: "Not started" },
      },
      kind: { id: "kd", name: "Kind", type: "select" },
      importance: { id: "im", name: "Importance", type: "multi_select" },
    });
  });

  it("takes a checkbox as the status, and no status at all", async () => {
    fakeNotion();
    const { me, project, headers } = await setup();
    const conn = await makeNotionConnection(me.id);
    const box = await put(headers, project.id, conn.id, {
      dataSourceId: NO_DS,
      titlePropertyId: "title",
      status: { propertyId: "fx" },
      syncStatus: false,
    });
    expect(((await box.json()) as { config: unknown }).config).toMatchObject({
      status: { property: { type: "checkbox", name: "Fixed" } },
      syncStatus: false,
    });
    const none = await put(headers, project.id, conn.id, { dataSourceId: NO_DS, titlePropertyId: "title" });
    expect(((await none.json()) as { config: Record<string, unknown> }).config.status).toBeUndefined();
  });

  it("422s a mapping that doesn't fit the schema", async () => {
    fakeNotion();
    const { me, project, headers } = await setup();
    const conn = await makeNotionConnection(me.id);
    const refused = async (config: object) => {
      const res = await put(headers, project.id, conn.id, { ...input, ...config });
      expect(res.status).toBe(422);
      return ((await res.json()) as { error: string }).error;
    };
    expect(await refused({ dataSourceId: "99999999-2222-4333-8444-555555555555" })).toContain(
      "can't reach that database",
    );
    expect(await refused({ titlePropertyId: "kd" })).toContain("title property");
    expect(await refused({ status: { propertyId: "st%3A", doneOptionId: "o-done" } })).toContain(
      "which a new page starts with",
    );
    expect(await refused({ status: { propertyId: "st%3A", doneOptionId: "o-gone", openOptionId: "o-new" } })).toContain(
      "isn't one of Status's",
    );
    expect(await refused({ status: { propertyId: "st%3A", doneOptionId: "o-new", openOptionId: "o-new" } })).toContain(
      "different value",
    );
    expect(await refused({ status: { propertyId: "nt" } })).toContain("isn't a status, select or checkbox");
    expect(await refused({ kindPropertyId: "fx" })).toContain("isn't a select or multi-select");
    expect(await refused({ importancePropertyId: "kd" })).toContain("one thing only");
    expect(await stored.destinations()).toEqual([]);
  });

  it("marks the connection when its token is rejected on save", async () => {
    fakeNotion({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeNotionConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Notion rejected the connection. Connect Notion again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

function ingest(projectKey: string, extra: Record<string, unknown> = {}) {
  const fd = new FormData();
  fd.append(
    "json",
    JSON.stringify({
      projectKey,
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
      ...extra,
    }),
  );
  fd.append("screenshot", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "s.png", { type: "image/png" }));
  return app.request("/ingest", { method: "POST", body: fd });
}

describe("delivering to Notion", () => {
  it("files a report from /ingest as a page with the mapped properties, the screenshot uploaded and shown", async () => {
    const no = fakeNotion();
    const { me, project } = await setup();
    const conn = await makeNotionConnection(me.id);
    await makeNotionDestination(project.id, conn);
    const res = await ingest(project.key);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const [delivery] = await settled(id);
    const page = [...no.pages.values()][0]!;
    expect(delivery).toMatchObject({
      status: "sent",
      provider: "notion",
      externalId: page.id,
      externalUrl: `https://www.notion.so/${page.id.replaceAll("-", "")}`,
    });
    expect(no.created()[0]).toMatchObject({
      parent: { type: "data_source_id", data_source_id: NO_DS },
      properties: {
        title: { title: [{ type: "text", text: { content: "Invoice total is wrong" } }] },
        "st%3A": { status: { id: "o-new" } },
        kd: { select: { name: "Bug" } },
      },
    });
    expect(page.children[0]).toMatchObject({ type: "image", image: { type: "file_upload" } });
    expect(JSON.stringify(page.children)).toContain("TypeError: total is undefined");
    expect(JSON.stringify(page.children)).not.toContain("/f/");
  });

  it("links the public screenshot when the workspace won't take the upload", async () => {
    const no = fakeNotion({ uploadTooBig: true });
    const { me, project } = await setup();
    const conn = await makeNotionConnection(me.id);
    await makeNotionDestination(project.id, conn);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const [delivery] = await settled(((await (await ingest(project.key)).json()) as { id: string }).id);
    error.mockRestore();
    expect(delivery?.status).toBe("sent");
    expect([...no.pages.values()][0]!.children[0]).toMatchObject({ type: "image", image: { type: "external" } });
  });

  it("fails with a clear error when a mapped property was deleted in Notion", async () => {
    const no = fakeNotion();
    const { me, project } = await setup();
    const conn = await makeNotionConnection(me.id);
    await makeNotionDestination(project.id, conn);
    delete no.schema.Kind;
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(delivery).toMatchObject({
      status: "failed",
      error: 'The Notion property "Kind" was deleted. Map it again in Settings.',
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("active");
  });

  it("refreshes an expired token before filing", async () => {
    const no = fakeNotion();
    no.state.access = "no-access-0";
    const { me, project } = await setup();
    const conn = await makeNotionConnection(me.id, { accessToken: "no-access-0", expiresAt: Date.now() - 1000 });
    await makeNotionDestination(project.id, conn);
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(delivery?.status).toBe("sent");
    expect(no.refreshes()).toHaveLength(1);
  });

  it("marks a connection whose token is revoked, and stops calling until it is reconnected", async () => {
    const no = fakeNotion({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeNotionConnection(me.id);
    await makeNotionDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Notion rejected the token. Connect Notion again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    const before = no.calls.length;
    await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(no.calls).toHaveLength(before);
  });

  it("marks a connection whose refresh token is refused", async () => {
    fakeNotion({ deadGrant: true });
    const { me, project } = await setup();
    const conn = await makeNotionConnection(me.id, { expiresAt: Date.now() - 1000 });
    await makeNotionDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed?.status).toBe("failed");
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("sends a test report through the saved destination and links its page", async () => {
    const no = fakeNotion();
    const { me, project, headers } = await setup();
    const conn = await makeNotionConnection(me.id);
    await makeNotionDestination(project.id, conn);
    const res = await app.request(`/api/projects/${project.id}/destinations/notion/test`, { method: "POST", headers });
    expect(res.status).toBe(200);
    const page = [...no.pages.values()][0]!;
    expect(await res.json()).toEqual({
      externalId: page.id,
      url: `https://www.notion.so/${page.id.replaceAll("-", "")}`,
    });
  });
});

/** A report already filed as a Notion page, through a destination saved with
 *  `config` (sync on unless it says). */
async function filed(config: Partial<NotionDestinationConfig> = {}) {
  const no = fakeNotion();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  const conn = await makeNotionConnection(me.id);
  await makeNotionDestination(project.id, conn, { config });
  const issue = await makeIssue(project.id, { screenshotKey: null });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  const page = no.pages.get(delivery!.externalId!)!;
  return { no, me, conn, project, issue, page, cookie };
}

async function statusOf(issueId: string) {
  return (await getStore().issues.get(issueId))?.status;
}

function triage(issueId: string, cookie: string, body: unknown) {
  return app.request(`/api/issues/${issueId}`, {
    method: "PATCH",
    headers: { cookie, ...JSON_HEADERS },
    body: JSON.stringify(body),
  });
}

const pushToNotion = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
  pushStatusEverywhere(testDeps, before, issue);

describe("Tellfix to Notion", () => {
  it("sets the done option when the report is resolved, and the open one when it is reopened", async () => {
    const { no, issue, page, cookie } = await filed();
    expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(no.updates()).toHaveLength(1));
    expect(no.updates()[0]).toEqual({
      path: `/v1/pages/${page.id}`,
      body: { properties: { "st%3A": { status: { id: "o-done" } } } },
    });

    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(no.updates()).toHaveLength(2));
    expect(no.updates()[1]?.body).toEqual({ properties: { "st%3A": { status: { id: "o-new" } } } });
  });

  it("checks and unchecks a checkbox status", async () => {
    const { no, issue } = await filed({ status: { property: { id: "fx", name: "Fixed", type: "checkbox" } } });
    await getStore().triage.apply([issue.id], { status: "closed", closeReason: "wont_fix" }, null);
    await pushToNotion("new", (await getStore().issues.get(issue.id))!);
    expect(no.updates()[0]?.body).toEqual({ properties: { fx: { checkbox: true } } });
  });

  it("leaves a page already on that side, does nothing within a side, or with sync off", async () => {
    const { no, issue, page } = await filed();
    no.setStatus(page.id, "o-done");
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    const row = (await getStore().issues.get(issue.id))!;
    await pushToNotion("new", row);
    await pushToNotion("resolved", { ...row, status: "closed" });
    expect(no.updates()).toEqual([]);

    vi.unstubAllGlobals();
    const off = await filed({ syncStatus: false });
    await pushToNotion("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.no.updates()).toEqual([]);
  });

  it("leaves a page in the trash alone", async () => {
    const { no, issue, page } = await filed();
    page.in_trash = true;
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToNotion("new", (await getStore().issues.get(issue.id))!);
    expect(no.updates()).toEqual([]);
  });

  it("marks the connection when Notion rejects the token, and logs without throwing", async () => {
    const { conn, issue } = await filed();
    vi.unstubAllGlobals();
    fakeNotion({ rejectAll: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToNotion("new", (await getStore().issues.get(issue.id))!);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("API token is invalid"));
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    error.mockRestore();
  });
});

describe("Notion to Tellfix", () => {
  it("logs the verification token of a new subscription while none is set, and answers 200", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const env = fromEnv();
    const unset = createApp({
      ...env,
      integrations: { ...env.integrations, notion: { ...env.integrations?.notion, webhookToken: undefined } },
    } as Parameters<typeof createApp>[0]);
    const verify = (to: typeof app) =>
      to.request("/webhooks/notion", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ verification_token: "secret_new-one" }),
      });
    const res = await verify(unset);
    expect(res.status).toBe(200);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("secret_new-one"));
    log.mockClear();
    // Once a token is set, anyone else's isn't logged: no flooding the logs, or offering one.
    expect((await verify(app)).status).toBe(200);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("says the deployment doesn't hear from Notion while no webhook token is set", async () => {
    const { project, cookie } = await setup();
    const env = fromEnv();
    const unset = createApp({
      ...env,
      integrations: { ...env.integrations, notion: { ...env.integrations?.notion, webhookToken: undefined } },
    } as Parameters<typeof createApp>[0]);
    const state = (await (
      await unset.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } })
    ).json()) as { notion: unknown };
    expect(state.notion).toEqual({ available: true, webhooks: false });
  });

  it("emails the reporter once when a page set to done resolves their report, as a dashboard Resolve does", async () => {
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
    const no = fakeNotion();
    const me = await makeUser();
    const project = await makeProject(me.id);
    await getStore().projects.update(project.id, { sendResolutionEmail: true });
    const conn = await makeNotionConnection(me.id);
    await makeNotionDestination(project.id, conn);
    const issue = await makeIssue(project.id, {
      screenshotKey: null,
      metadata: { ...REPORT_METADATA, identity: { id: "7", email: "reporter@example.com" } },
    });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const page = no.pages.get(delivery!.externalId!)!;

    no.setStatus(page.id, "o-done");
    expect((await sendNotionEvent(propertiesUpdated(page.id), undefined, withMail)).status).toBe(200);
    expect(await statusOf(issue.id)).toBe("resolved");
    await vi.waitFor(() => expect(sent.map((m) => m.to)).toEqual(["reporter@example.com"]));
    await vi.waitFor(async () => expect((await getStore().issues.get(issue.id))?.resolutionEmailSentAt).toBeTruthy());

    // Moved off done and back in Notion: no second email.
    no.setStatus(page.id, "o-doing");
    await sendNotionEvent(propertiesUpdated(page.id), undefined, withMail);
    expect(await statusOf(issue.id)).toBe("open");
    no.setStatus(page.id, "o-done");
    await sendNotionEvent(propertiesUpdated(page.id), undefined, withMail);
    expect(await statusOf(issue.id)).toBe("resolved");
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toHaveLength(1);
  });

  it("keeps syncing both ways while the destination is paused", async () => {
    const no = fakeNotion();
    const me = await makeUser();
    const project = await makeProject(me.id);
    const cookie = await authCookie(me.id);
    const conn = await makeNotionConnection(me.id);
    const dest = await makeNotionDestination(project.id, conn);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const page = no.pages.get(delivery!.externalId!)!;
    expect((await makeNotionDestination(project.id, conn, { enabled: false })).id).toBe(dest.id);

    no.setStatus(page.id, "o-done");
    await sendNotionEvent(propertiesUpdated(page.id));
    expect(await statusOf(issue.id)).toBe("resolved");
    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() =>
      expect(no.updates().at(-1)?.body).toEqual({ properties: { "st%3A": { status: { id: "o-new" } } } }),
    );
  });

  it("resolves the report when its page is set to done, and reopens it when it is moved off", async () => {
    const { no, issue, page } = await filed();
    no.setStatus(page.id, "o-done");
    const res = await sendNotionEvent(propertiesUpdated(page.id.replaceAll("-", "")));
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toBe("resolved");
    expect(await getStore().triage.listEvents(issue.id)).toMatchObject([
      { kind: "status", from: "new", to: "resolved", actorId: null },
    ]);

    no.setStatus(page.id, "o-doing");
    await sendNotionEvent(propertiesUpdated(page.id));
    expect(await statusOf(issue.id)).toBe("open");
  });

  it("goes by the page as it is now, so a late, batched or repeated event changes nothing", async () => {
    const { issue, page } = await filed();
    await sendNotionEvent(propertiesUpdated(page.id));
    await sendNotionEvent(propertiesUpdated(page.id));
    expect(await statusOf(issue.id)).toBe("new");
  });

  it("doesn't bounce Tellfix's own change back", async () => {
    const { no, issue, page, cookie } = await filed();
    await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" });
    await vi.waitFor(() => expect(no.updates()).toHaveLength(1));
    await sendNotionEvent(propertiesUpdated(page.id));
    expect(await getStore().issues.get(issue.id)).toMatchObject({ status: "closed", closeReason: "wont_fix" });
    expect(no.updates()).toHaveLength(1);
  });

  it("refuses a bad or missing signature", async () => {
    const { no, issue, page } = await filed();
    no.setStatus(page.id, "o-done");
    expect((await sendNotionEvent(propertiesUpdated(page.id), "secret_wrong")).status).toBe(400);
    const unsigned = await app.request("/webhooks/notion", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(propertiesUpdated(page.id)),
    });
    expect(unsigned.status).toBe(400);
    expect(await statusOf(issue.id)).toBe("new");
  });

  it("ignores other events, pages Tellfix didn't file, another workspace, and sync turned off", async () => {
    const { no, issue, page } = await filed();
    no.setStatus(page.id, "o-done");
    expect((await sendNotionEvent({ ...propertiesUpdated(page.id), type: "page.content_updated" })).status).toBe(200);
    expect((await sendNotionEvent(propertiesUpdated("22222222-2222-4222-8222-222222222222"))).status).toBe(200);
    expect((await sendNotionEvent(propertiesUpdated(page.id, "99999999-0000-4000-8000-000000000000"))).status).toBe(
      200,
    );
    expect(await statusOf(issue.id)).toBe("new");

    vi.unstubAllGlobals();
    const off = await filed({ syncStatus: false });
    off.no.setStatus(off.page.id, "o-done");
    await sendNotionEvent(propertiesUpdated(off.page.id));
    expect(await statusOf(off.issue.id)).toBe("new");
  });

  it("answers 200 for a page it can no longer read, or one in the trash", async () => {
    const { no, issue, page } = await filed();
    no.setStatus(page.id, "o-done");
    page.in_trash = true;
    expect((await sendNotionEvent(propertiesUpdated(page.id))).status).toBe(200);
    page.hidden = true;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await sendNotionEvent(propertiesUpdated(page.id))).status).toBe(200);
    error.mockRestore();
    expect(await statusOf(issue.id)).toBe("new");
  });

  it("marks the connection, and answers 200, when the token has been revoked", async () => {
    const { conn, issue, page } = await filed();
    vi.unstubAllGlobals();
    fakeNotion({ rejectAll: true });
    const res = await sendNotionEvent(propertiesUpdated(page.id));
    expect(res.status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await statusOf(issue.id)).toBe("new");
  });
});
