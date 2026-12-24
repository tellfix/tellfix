import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import type { EmailMessage } from "../src/email/types.ts";
import { fromEnv } from "../src/from-env.ts";
import { asanaPkce, newWebhookKey } from "../src/integrations/asana.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { openStoredTokens, type OAuthTokenSet } from "../src/integrations/oauth-tokens.ts";
import { pushStatusEverywhere } from "../src/integrations/syncs.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { AS_USER, AS_TOKEN, fakeAsana, sendAsanaEvent, taskCompleted, type FakeHook } from "./asana-fake.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeAsanaConnection,
  makeAsanaDestination,
  makeIssue,
  makeProject,
  makeUser,
  REPORT_METADATA,
  settled,
} from "./helpers.ts";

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
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/asana/callback`;

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string) {
  return app.request("/api/integrations/asana/install", {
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
  return app.request(`/api/integrations/asana/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

describe("Asana availability", () => {
  it("reports Asana as available, and a connection without its tokens", async () => {
    const { me, project, cookie } = await setup();
    await makeAsanaConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { asana: unknown; connections: unknown[] };
    expect(body.asana).toEqual({ available: true });
    expect(body.connections).toMatchObject([
      { provider: "asana", externalId: AS_USER.gid, auth: "oauth", status: "active" },
    ]);
    expect(raw).not.toContain(AS_TOKEN);
    expect(raw).not.toContain("as-refresh-1");
  });

  it("says Asana isn't available, and 503s, on a deployment without an Asana app", async () => {
    const { integrations: { asana: _asana, ...integrations } = {}, ...options } = fromEnv();
    const without = createApp({ ...options, integrations });
    const { project, cookie, headers } = await setup();
    const res = await without.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    expect(((await res.json()) as { asana: unknown }).asana).toEqual({ available: false });
    const install = await without.request("/api/integrations/asana/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(install.status).toBe(503);
  });
});

describe("connecting Asana", () => {
  it("builds Asana's authorize URL with granular scopes, PKCE and a signed state, for admins only", async () => {
    const { me, project, cookie } = await setup();
    const url = await authorizeUrl(cookie, project.id);
    expect(url.origin + url.pathname).toBe("https://app.asana.com/-/oauth_authorize");
    expect(url.searchParams.get("client_id")).toBe(testEnv.ASANA_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe(
      "tasks:read tasks:write attachments:write workspaces:read projects:read users:read webhooks:read webhooks:write webhooks:delete",
    );
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.toString()).not.toContain(testEnv.ASANA_CLIENT_SECRET);
    const stateToken = url.searchParams.get("state")!;
    const state = JSON.parse(verify(stateToken, testEnv.AUTH_SECRET!)!) as unknown;
    expect(state).toMatchObject({ uid: me.id, teamId: project.teamId, projectId: project.id, provider: "asana" });
    // The challenge is the one for the verifier only this backend can make from the state.
    const { verifier } = await asanaPkce(testEnv.AUTH_SECRET!, stateToken);
    expect(url.searchParams.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(url.toString()).not.toContain(verifier);

    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code with the verifier, seals both tokens, and stores the user as a connection", async () => {
    const as = fakeAsana();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    const res = await callback(cookie, { code: "good-code", state });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?asana=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "asana",
      externalId: AS_USER.gid,
      label: "Ada Lovelace",
      auth: "oauth",
      status: "active",
    });
    expect(String(conn?.credentials)).not.toContain("as-access");
    const tokens = await openStoredTokens<OAuthTokenSet>(KEY, conn!);
    expect(tokens).toMatchObject({ accessToken: "as-access-2", refreshToken: "as-refresh-2" });
    expect(tokens.expiresAt).toBeGreaterThan(Date.now() + 3_500_000);

    expect(as.calls[0]).toMatchObject({
      method: "POST",
      path: "/-/oauth_token",
      body: {
        grant_type: "authorization_code",
        code: "good-code",
        code_verifier: (await asanaPkce(testEnv.AUTH_SECRET!, state)).verifier,
        redirect_uri: CALLBACK,
        client_id: testEnv.ASANA_CLIENT_ID,
        client_secret: testEnv.ASANA_CLIENT_SECRET,
      },
    });
  });

  it("reconnects a connection that needs it, keeping its destination", async () => {
    fakeAsana();
    const { me, project, cookie } = await setup();
    const old = await makeAsanaConnection(me.id, { accessToken: "as-revoked" });
    await makeAsanaDestination(project.id, old);
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    const rows = await stored.connections(project.teamId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, status: "active" });
    expect((await openStoredTokens<OAuthTokenSet>(KEY, rows[0]!)).accessToken).toBe("as-access-2");
    expect(await stored.destinations()).toHaveLength(1);
  });

  it("makes a reconnected destination's webhook again when the old grant's went with it, and keeps one that still delivers", async () => {
    const as = fakeAsana();
    const { me, project, cookie, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const [first] = [...as.hooks.keys()];
    await getStore().integrations.setConnectionStatus(conn.id, "needs_reauth");

    // Still delivering: kept as it is.
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await new Promise((r) => setTimeout(r, 100));
    expect([...as.hooks.keys()]).toEqual([first]);

    // Revoking the grant removed it in Asana: connecting again makes a new one, and the destination names it.
    as.hooks.delete(first!);
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await vi.waitFor(() => expect(as.hooks.size).toBe(1));
    const [second] = [...as.hooks.keys()];
    expect(second).not.toBe(first);
    await vi.waitFor(async () => {
      const [dest] = await getStore().integrations.listDestinations(project.id);
      expect(dest?.provider === "asana" && dest.config.webhook?.id).toBe(second);
    });
  });

  it("goes back to Settings saying how it ended", async () => {
    const { project, cookie } = await setup();
    const back = async (params: Record<string, string>) => {
      const res = await callback(cookie, { ...params, state: await stateFor(cookie, project.id) });
      return new URL(res.headers.get("location")!).searchParams.get("asana");
    };
    fakeAsana();
    expect(await back({ error: "access_denied" })).toBe("cancelled");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await back({ code: "bad-code" })).toBe("error");
    expect(await back({})).toBe("error");
    error.mockRestore();
    expect(await stored.connections(project.teamId)).toEqual([]);
  });

  it("400s a forged state, another person's, and one signed for Trello", async () => {
    fakeAsana();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    expect((await callback(cookie, { code: "good-code", state: `${state}x` })).status).toBe(400);
    expect((await callback(await authCookie((await makeUser()).id), { code: "good-code", state })).status).toBe(400);
    const trello = await app.request("/api/integrations/trello/install", {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ projectId: project.id }),
    });
    const trelloState = new URL(((await trello.json()) as { url: string }).url).searchParams.get("state")!;
    expect((await callback(cookie, { code: "good-code", state: trelloState })).status).toBe(400);
  });
});

describe("refreshing Asana tokens", () => {
  it("refreshes an expired access token once, stores the new pair, and uses it", async () => {
    const as = fakeAsana();
    as.state.access = "as-access-0";
    const { me, headers } = await setup();
    const conn = await makeAsanaConnection(me.id, { accessToken: "as-access-0", expiresAt: Date.now() - 1000 });
    const res = await app.request(`/api/integrations/connections/${conn.id}/asana-workspaces`, { headers });
    expect(res.status).toBe(200);
    expect(as.refreshes()).toHaveLength(1);
    expect(as.refreshes()[0]?.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "as-refresh-1" });
    const now = (await getStore().integrations.getConnection(conn.id))!;
    expect(await openStoredTokens<OAuthTokenSet>(KEY, now)).toMatchObject({
      accessToken: "as-access-2",
      refreshToken: "as-refresh-2",
    });

    await app.request(`/api/integrations/connections/${conn.id}/asana-workspaces`, { headers });
    expect(as.refreshes()).toHaveLength(1);
  });

  it("marks the connection when the refresh token is refused, and answers 409", async () => {
    fakeAsana({ deadGrant: true });
    const { me, headers } = await setup();
    const conn = await makeAsanaConnection(me.id, { expiresAt: Date.now() - 1000 });
    const res = await app.request(`/api/integrations/connections/${conn.id}/asana-workspaces`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("Asana pickers", () => {
  it("lists workspaces, a workspace's projects that aren't archived, and a project's sections", async () => {
    fakeAsana();
    const { me, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    const get = async (path: string) => {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await get("asana-workspaces")).toEqual([{ id: "1001", name: "Fabrikam" }]);
    expect(await get("asana-workspaces/1001/projects")).toEqual([{ id: "2001", name: "Website" }]);
    expect(await get("asana-projects/2001/sections")).toEqual([
      { id: "2101", name: "Inbox" },
      { id: "2102", name: "Ideas" },
    ]);
  });

  it("marks the connection when Asana rejects its token, never answering 401", async () => {
    fakeAsana({ rejectAll: true });
    const { me, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/asana-workspaces`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("404s a workspace or project id that could step out of its API path, without calling Asana", async () => {
    const as = fakeAsana();
    const { me, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    for (const bad of ["..", "1001%2F..%2Fusers", "1001%3Fx", "abc"]) {
      const projects = await app.request(`/api/integrations/connections/${conn.id}/asana-workspaces/${bad}/projects`, {
        headers,
      });
      expect(projects.status, bad).toBe(404);
      const sections = await app.request(`/api/integrations/connections/${conn.id}/asana-projects/${bad}/sections`, {
        headers,
      });
      expect(sections.status, bad).toBe(404);
    }
    expect(as.calls).toEqual([]);
  });

  it("is for the Team's admins", async () => {
    fakeAsana();
    const { me, project } = await setup();
    const conn = await makeAsanaConnection(me.id);
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    const res = await app.request(`/api/integrations/connections/${conn.id}/asana-workspaces`, {
      headers: { cookie: await authCookie(member.id) },
    });
    expect(res.status).toBe(403);
  });
});

const input = { workspaceId: "1001", projectId: "2001", sectionId: "2101", featureSectionId: "2102" };

function put(headers: Record<string, string>, projectId: string, connectionId: string, config: unknown) {
  return app.request(`/api/projects/${projectId}/destinations/asana`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ connectionId, config }),
  });
}

/** The webhook the fake made, by gid. */
function hookOf(as: ReturnType<typeof fakeAsana>, gid: string | undefined): FakeHook {
  const hook = gid ? as.hooks.get(gid) : undefined;
  if (!hook) throw new Error(`no webhook ${gid}`);
  return hook;
}

describe("saving an Asana destination", () => {
  it("names the picks, and adds a webhook for the project after Asana's handshake", async () => {
    const as = fakeAsana();
    const { me, project, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    const raw = await res.text();
    const saved = JSON.parse(raw) as { config: Record<string, unknown> };
    expect(saved.config).toMatchObject({
      workspace: { id: "1001", name: "Fabrikam" },
      project: { id: "2001", name: "Website" },
      section: { id: "2101", name: "Inbox" },
      featureSection: { id: "2102", name: "Ideas" },
    });
    const [hook] = [...as.hooks.values()];
    expect(hook).toMatchObject({
      resource: "2001",
      filters: [{ resource_type: "task", action: "changed", fields: ["completed"] }],
    });
    expect(hook!.target).toMatch(
      new RegExp(`^${testEnv.PUBLIC_API_URL}/webhooks/asana/${conn.id}/${project.id}/[0-9a-z]+-[0-9a-f]{32}$`),
    );
    // The secret is kept sealed, and never sent to the dashboard, nor the key.
    expect(saved.config.webhook).toEqual({ id: hook!.gid });
    expect(raw).not.toContain(hook!.secret);
    const [dest] = await stored.destinations();
    expect(dest?.provider === "asana" && dest.config.webhook?.secret).toBeTruthy();
    expect(JSON.stringify(dest?.config)).not.toContain(hook!.secret);
  });

  it("keeps the webhook on a save for the same project, and swaps it for another project's, or when Asana deleted it", async () => {
    const as = fakeAsana();
    const { me, project, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const [first] = [...as.hooks.keys()];
    await put(headers, project.id, conn.id, { ...input, sectionId: undefined });
    expect([...as.hooks.keys()]).toEqual([first]);
    // Asana deletes one it couldn't deliver to for 24 hours: the next save makes it again.
    as.hooks.delete(first!);
    await put(headers, project.id, conn.id, input);
    expect(as.hooks.size).toBe(1);
    expect([...as.hooks.keys()]).not.toEqual([first]);
  });

  it("removes the webhook when sync is turned off, the destination removed, or the project deleted", async () => {
    const as = fakeAsana();
    const { me, project, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    await put(headers, project.id, conn.id, input);
    expect(as.hooks.size).toBe(1);
    const off = (await (await put(headers, project.id, conn.id, { ...input, syncStatus: false })).json()) as {
      config: object;
    };
    expect(off.config).not.toHaveProperty("webhook");
    expect(as.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect(as.hooks.size).toBe(1);
    expect(
      (await app.request(`/api/projects/${project.id}/destinations/asana`, { method: "DELETE", headers })).status,
    ).toBe(200);
    expect(as.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect(as.hooks.size).toBe(1);
    expect((await app.request(`/api/projects/${project.id}`, { method: "DELETE", headers })).status).toBe(200);
    expect(as.hooks.size).toBe(0);
  });

  it("removes the connection's webhooks when it is disconnected", async () => {
    const as = fakeAsana();
    const { me, project, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, input);
    // Another connection's webhook stays.
    as.hooks.set("5999", {
      gid: "5999",
      resource: "2001",
      target: `${testEnv.PUBLIC_API_URL}/webhooks/asana/someone-else/p/k`,
      secret: "s",
      active: true,
      filters: [],
    });
    expect(as.hooks.size).toBe(3);
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect([...as.hooks.keys()]).toEqual(["5999"]);
  });

  it("still removes the rest of a disconnected connection's webhooks when one won't go", async () => {
    const probe = fakeAsana();
    const { me, project, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, input);
    const [stuck, rest] = [...probe.hooks.values()];
    vi.unstubAllGlobals();
    const as = fakeAsana({ failDeleteOf: stuck!.gid });
    as.hooks.set(stuck!.gid, stuck!);
    as.hooks.set(rest!.gid, rest!);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect([...as.hooks.keys()]).toEqual([stuck!.gid]);
    error.mockRestore();
  });

  it("still saves when Asana won't add the webhook, without one", async () => {
    fakeAsana({ failWebhooks: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: object }).config).not.toHaveProperty("webhook");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("would not add the webhook"),
      expect.stringContaining("handshake"),
    );
    error.mockRestore();
  });

  it("still saves when the webhook times out, without one", async () => {
    fakeAsana({ hangWebhooks: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: object }).config).not.toHaveProperty("webhook");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("would not add the webhook"),
      expect.stringContaining("timeout"),
    );
    error.mockRestore();
  });

  it("422s a workspace out of reach, an archived or unknown project, and sections not in the project", async () => {
    fakeAsana();
    const { me, project, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    const status = async (config: object) => (await put(headers, project.id, conn.id, config)).status;
    expect(await status({ ...input, workspaceId: "1999" })).toBe(422);
    expect(await status({ ...input, projectId: "2009", sectionId: undefined, featureSectionId: undefined })).toBe(422);
    expect(await status({ ...input, projectId: "2077" })).toBe(422);
    expect(await status({ ...input, sectionId: "2199" })).toBe(422);
    expect(await status({ ...input, projectId: "not-a-gid" })).toBe(400);
    expect(await stored.destinations()).toEqual([]);
  });

  it("removes the webhook it just made when the destination can't be saved", async () => {
    const as = fakeAsana();
    const { me, project, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    const failing = vi
      .spyOn(getStore().integrations, "saveDestination")
      .mockRejectedValueOnce(new Error("database went away"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(500);
    expect(as.calls.some((c) => c.method === "POST" && c.path.startsWith("/api/1.0/webhooks"))).toBe(true);
    expect(as.calls.some((c) => c.method === "DELETE" && c.path.startsWith("/api/1.0/webhooks/"))).toBe(true);
    expect(as.hooks.size).toBe(0);
    failing.mockRestore();
    error.mockRestore();
  });

  it("marks the connection when its token is rejected on save", async () => {
    fakeAsana({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Asana rejected the connection. Connect Asana again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("delivering to Asana", () => {
  it("files a report from /ingest as a task in its section, the screenshot uploaded and shown inline", async () => {
    const as = fakeAsana();
    const { me, project } = await setup();
    const conn = await makeAsanaConnection(me.id);
    await makeAsanaDestination(project.id, conn);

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
      provider: "asana",
      externalId: "3001",
      externalUrl: "https://app.asana.com/1/1001/task/3001",
    });
    const [created] = as.created();
    expect(created).toMatchObject({ name: "Invoice total is wrong", projects: ["2001"] });
    const task = as.tasks.get("3001")!;
    expect(task.section).toBe("2101");
    expect(task.attachments).toEqual(["screenshot.png"]);
    expect(task.html_notes).toContain('<img data-asana-gid="4001"/>');
    expect(task.html_notes).toContain("TypeError: total is undefined");
    expect(task.html_notes).not.toContain("/f/");
  });

  it("puts a feature request in the feature section", async () => {
    const as = fakeAsana();
    const { me, project } = await setup();
    const conn = await makeAsanaConnection(me.id);
    await makeAsanaDestination(project.id, conn, { config: { featureSection: { id: "2102", name: "Ideas" } } });
    await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null, kind: "feature" })).id);
    expect(as.tasks.get("3001")?.section).toBe("2102");
  });

  it("files the report as plain notes when Asana won't take the rich text", async () => {
    const as = fakeAsana({ refuseRichText: true });
    const { me, project } = await setup();
    const conn = await makeAsanaConnection(me.id);
    await makeAsanaDestination(project.id, conn);
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(delivery?.status).toBe("sent");
    expect(as.tasks.get("3001")?.notes).toContain("Open in Tellfix");
  });

  it("refreshes an expired token before filing", async () => {
    const as = fakeAsana();
    as.state.access = "as-access-0";
    const { me, project } = await setup();
    const conn = await makeAsanaConnection(me.id, { accessToken: "as-access-0", expiresAt: Date.now() - 1000 });
    await makeAsanaDestination(project.id, conn);
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(delivery?.status).toBe("sent");
    expect(as.refreshes()).toHaveLength(1);
  });

  it("marks a connection whose token is revoked, and stops calling until it is reconnected", async () => {
    const as = fakeAsana({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeAsanaConnection(me.id);
    await makeAsanaDestination(project.id, conn);

    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Asana rejected the token. Connect Asana again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

    const callsBefore = as.calls.length;
    const [skipped] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(skipped?.status).toBe("failed");
    expect(as.calls).toHaveLength(callsBefore);
  });

  it("marks a connection whose refresh token is refused", async () => {
    fakeAsana({ deadGrant: true });
    const { me, project } = await setup();
    const conn = await makeAsanaConnection(me.id, { expiresAt: Date.now() - 1000 });
    await makeAsanaDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Asana rejected the token. Connect Asana again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("sends a test report through the saved destination and links its task", async () => {
    const as = fakeAsana();
    const { me, project, headers } = await setup();
    const conn = await makeAsanaConnection(me.id);
    await makeAsanaDestination(project.id, conn);
    const res = await app.request(`/api/projects/${project.id}/destinations/asana/test`, { method: "POST", headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ externalId: "3001", url: "https://app.asana.com/1/1001/task/3001" });
    expect(as.created()[0]?.name).toBe("Test report from Tellfix");
  });
});

/** A report already filed as an Asana task, through a destination saved with
 *  sync on (so it has its webhook, made through the handshake). */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const as = fakeAsana();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  const headers = { cookie, ...JSON_HEADERS };
  const conn = await makeAsanaConnection(me.id);
  const saved = await put(headers, project.id, conn.id, {
    ...input,
    ...(opts.syncStatus !== undefined && { syncStatus: opts.syncStatus }),
  });
  const webhookId = ((await saved.json()) as { config: { webhook?: { id: string } } }).config.webhook?.id;
  const issue = await makeIssue(project.id, { screenshotKey: null });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  const task = as.tasks.get(delivery!.externalId!)!;
  return { as, me, conn, project, issue, task, cookie, headers, hook: webhookId ? hookOf(as, webhookId) : null };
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

const pushToAsana = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
  pushStatusEverywhere(testDeps, before, issue);

describe("Tellfix to Asana", () => {
  it("marks the task complete when the report is resolved, and incomplete when it is reopened", async () => {
    const { as, issue, task, cookie } = await filed();
    expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(as.completions()).toHaveLength(1));
    expect(as.completions()[0]).toEqual({ path: `/api/1.0/tasks/${task.gid}?opt_fields=completed`, completed: true });

    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(as.completions()).toHaveLength(2));
    expect(as.completions()[1]?.completed).toBe(false);
  });

  it("leaves a task already on that side as it is", async () => {
    const { as, issue, task } = await filed();
    task.completed = true;
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToAsana("new", (await getStore().issues.get(issue.id))!);
    expect(as.completions()).toEqual([]);
  });

  it("does nothing within a side, or with sync off", async () => {
    const { as, issue } = await filed();
    const row = (await getStore().issues.get(issue.id))!;
    await pushToAsana("new", { ...row, status: "in_progress" });
    await pushToAsana("resolved", { ...row, status: "closed" });
    expect(as.completions()).toEqual([]);

    vi.unstubAllGlobals();
    const off = await filed({ syncStatus: false });
    await pushToAsana("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.as.completions()).toEqual([]);
  });

  it("marks the connection when Asana rejects the token, and logs without throwing", async () => {
    const { conn, issue } = await filed();
    vi.unstubAllGlobals();
    fakeAsana({ rejectAll: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToAsana("new", (await getStore().issues.get(issue.id))!);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Not Authorized"));
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    error.mockRestore();
  });
});

describe("Asana to Tellfix", () => {
  it("echoes the handshake's secret only for one of its connections making a webhook", async () => {
    const { conn, project } = await filed();
    const key = newWebhookKey();
    const shake = await app.request(`/webhooks/asana/${conn.id}/${project.id}/${key}`, {
      method: "POST",
      headers: { "x-hook-secret": "s3cret" },
    });
    expect(shake.status).toBe(200);
    expect(shake.headers.get("x-hook-secret")).toBe("s3cret");
    const stranger = await app.request(`/webhooks/asana/no-such-connection/${project.id}/${key}`, {
      method: "POST",
      headers: { "x-hook-secret": "s3cret" },
    });
    expect(stranger.status).toBe(404);
    expect(stranger.headers.get("x-hook-secret")).toBeNull();
    const old = newWebhookKey(Date.now() - 3_600_000);
    expect(
      (
        await app.request(`/webhooks/asana/${conn.id}/${project.id}/${old}`, {
          method: "POST",
          headers: { "x-hook-secret": "s" },
        })
      ).status,
    ).toBe(404);
  });

  it("answers a heartbeat", async () => {
    const { hook } = await filed();
    const res = await sendAsanaEvent(hook!, { events: [] });
    expect(res.status).toBe(200);
  });

  it("resolves the report when its task is marked complete, and reopens it when it is marked incomplete", async () => {
    const { issue, task, hook } = await filed();
    task.completed = true;
    const res = await sendAsanaEvent(hook!, taskCompleted(task.gid));
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect(await getStore().triage.listEvents(issue.id)).toMatchObject([
      { kind: "status", from: "new", to: "resolved", actorId: null },
    ]);

    task.completed = false;
    await sendAsanaEvent(hook!, taskCompleted(task.gid));
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
  });

  it("emails the reporter once when a task marked complete resolves their report, as a dashboard Resolve does", async () => {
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
    const { as, project, hook } = await filed();
    await getStore().projects.update(project.id, { sendResolutionEmail: true });
    const issue = await makeIssue(project.id, {
      screenshotKey: null,
      metadata: { ...REPORT_METADATA, identity: { id: "7", email: "reporter@example.com" } },
    });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const task = as.tasks.get(delivery!.externalId!)!;

    task.completed = true;
    expect((await sendAsanaEvent(hook!, taskCompleted(task.gid), hook!.secret, withMail)).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await vi.waitFor(() => expect(sent.map((m) => m.to)).toEqual(["reporter@example.com"]));
    await vi.waitFor(async () => expect((await getStore().issues.get(issue.id))?.resolutionEmailSentAt).toBeTruthy());

    // Reopened and completed again in Asana: no second email.
    task.completed = false;
    await sendAsanaEvent(hook!, taskCompleted(task.gid), hook!.secret, withMail);
    task.completed = true;
    await sendAsanaEvent(hook!, taskCompleted(task.gid), hook!.secret, withMail);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toHaveLength(1);
  });

  it("goes by whether the task is complete now, so a late or repeated event changes nothing", async () => {
    const { issue, task, hook } = await filed();
    await sendAsanaEvent(hook!, taskCompleted(task.gid));
    await sendAsanaEvent(hook!, taskCompleted(task.gid));
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("doesn't bounce Tellfix's own change back", async () => {
    const { as, issue, task, cookie, hook } = await filed();
    await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" });
    await vi.waitFor(() => expect(as.completions()).toHaveLength(1));
    await sendAsanaEvent(hook!, taskCompleted(task.gid));
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
    expect(as.completions()).toHaveLength(1);
  });

  it("refuses a bad or missing signature", async () => {
    const { task, hook } = await filed();
    task.completed = true;
    expect((await sendAsanaEvent(hook!, taskCompleted(task.gid), "0".repeat(64))).status).toBe(400);
    const unsigned = await app.request(hook!.target.slice(testEnv.PUBLIC_API_URL!.length), {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(taskCompleted(task.gid)),
    });
    expect(unsigned.status).toBe(400);
  });

  it("answers 410 for a webhook whose destination changed or went, so Asana deletes it", async () => {
    const { as, me, conn, project, issue, task, headers, hook } = await filed();
    task.completed = true;
    // Replaced by a save for another project's webhook (here: the same one made again).
    as.hooks.delete(hook!.gid);
    await put(headers, project.id, conn.id, input);
    expect((await sendAsanaEvent(hook!, taskCompleted(task.gid))).status).toBe(410);

    // Moved to another connection, whose own webhook is newer.
    const current = [...as.hooks.values()][0]!;
    const other = await makeAsanaConnection(me.id, {}, "1199");
    await makeAsanaDestination(project.id, other, {
      webhook: { id: "5900", key: newWebhookKey(Date.now() + 1000), secret: "other" },
    });
    expect((await sendAsanaEvent(current, taskCompleted(task.gid))).status).toBe(410);

    // Gone, and made long ago.
    await getStore().integrations.deleteDestination(project.id, "asana");
    const old = {
      target: `${testEnv.PUBLIC_API_URL}/webhooks/asana/${conn.id}/${project.id}/${newWebhookKey(Date.now() - 3_600_000)}`,
      secret: "s",
    };
    expect((await sendAsanaEvent(old, taskCompleted(task.gid))).status).toBe(410);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("keeps a webhook whose destination is still being saved", async () => {
    const { conn, project } = await filed();
    const fresh = {
      target: `${testEnv.PUBLIC_API_URL}/webhooks/asana/${conn.id}/${project.id}/${newWebhookKey()}`,
      secret: "s",
    };
    expect((await sendAsanaEvent(fresh, { events: [] })).status).toBe(200);
  });

  it("ignores other changes and tasks Tellfix didn't file", async () => {
    const { issue, task, hook } = await filed();
    task.completed = true;
    const renamed = taskCompleted(task.gid);
    renamed.events[0]!.change.field = "name";
    expect((await sendAsanaEvent(hook!, renamed)).status).toBe(200);
    expect((await sendAsanaEvent(hook!, taskCompleted("3999"))).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("answers 200 for a task it can no longer read, so Asana keeps the webhook", async () => {
    const { issue, task, hook } = await filed();
    task.completed = true;
    task.hidden = true;
    expect((await sendAsanaEvent(hook!, taskCompleted(task.gid))).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("marks the connection, and answers 200, when the token has been revoked", async () => {
    const { conn, issue, task, hook } = await filed();
    vi.unstubAllGlobals();
    fakeAsana({ rejectAll: true });
    const res = await sendAsanaEvent(hook!, taskCompleted(task.gid));
    expect(res.status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });
});
