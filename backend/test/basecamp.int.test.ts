import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import type { EmailMessage } from "../src/email/types.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { newWebhookKey } from "../src/integrations/basecamp.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { openStoredTokens, type OAuthTokenSet } from "../src/integrations/oauth-tokens.ts";
import { pushStatusEverywhere } from "../src/integrations/syncs.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { BC_TOKEN, fakeBasecamp, sendBasecampEvent, todoEvent, type FakeHook } from "./basecamp-fake.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeBasecampConnection,
  makeBasecampDestination,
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
  vi.restoreAllMocks();
});

const JSON_HEADERS = { "content-type": "application/json" };
const DASHBOARD = testEnv.DASHBOARD_ORIGIN ?? "http://localhost:5173";
const KEY = testEnv.INTEGRATIONS_ENCRYPTION_KEY!;
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/basecamp/callback`;

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string) {
  return app.request("/api/integrations/basecamp/install", {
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
  return app.request(`/api/integrations/basecamp/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

describe("Basecamp availability", () => {
  it("reports Basecamp as available, and a connection without its tokens", async () => {
    const { me, project, cookie } = await setup();
    await makeBasecampConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { basecamp: unknown; connections: unknown[] };
    expect(body.basecamp).toEqual({ available: true });
    expect(body.connections).toMatchObject([
      { provider: "basecamp", externalId: "1100", auth: "oauth", status: "active" },
    ]);
    expect(raw).not.toContain(BC_TOKEN);
    expect(raw).not.toContain("bc-refresh-1");
  });

  it("says Basecamp isn't available, and 503s, on a deployment without a Basecamp app", async () => {
    const { integrations: { basecamp: _basecamp, ...integrations } = {}, ...options } = fromEnv();
    const without = createApp({ ...options, integrations });
    const { project, cookie, headers } = await setup();
    const res = await without.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    expect(((await res.json()) as { basecamp: unknown }).basecamp).toEqual({ available: false });
    const install = await without.request("/api/integrations/basecamp/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(install.status).toBe(503);
    expect((await without.request("/webhooks/basecamp/c/p/k", { method: "POST", body: "{}" })).status).toBe(503);
  });
});

describe("connecting Basecamp", () => {
  it("builds Launchpad's authorize URL with a signed state, for admins only", async () => {
    const { me, project, cookie } = await setup();
    const url = await authorizeUrl(cookie, project.id);
    expect(url.origin + url.pathname).toBe("https://launchpad.37signals.com/authorization/new");
    expect(url.searchParams.get("client_id")).toBe(testEnv.BASECAMP_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.toString()).not.toContain(testEnv.BASECAMP_CLIENT_SECRET);
    const state = JSON.parse(verify(url.searchParams.get("state")!, testEnv.AUTH_SECRET!)!) as object;
    expect(state).toMatchObject({ uid: me.id, teamId: project.teamId, projectId: project.id, provider: "basecamp" });

    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code, seals both tokens, and stores the 37signals identity as a connection", async () => {
    const bc = fakeBasecamp();
    const { project, cookie } = await setup();
    const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?basecamp=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "basecamp",
      externalId: "1100",
      label: "Ada Lovelace",
      auth: "oauth",
      status: "active",
    });
    expect(String(conn?.credentials)).not.toContain("bc-access");
    const tokens = await openStoredTokens<OAuthTokenSet>(KEY, conn!);
    expect(tokens).toMatchObject({ accessToken: "bc-access-2", refreshToken: "bc-refresh-2" });
    expect(tokens.expiresAt).toBeGreaterThan(Date.now() + 1_209_000_000);

    expect(bc.calls[0]).toMatchObject({
      method: "POST",
      path: "/authorization/token",
      body: {
        grant_type: "authorization_code",
        code: "good-code",
        redirect_uri: CALLBACK,
        client_id: testEnv.BASECAMP_CLIENT_ID,
        client_secret: testEnv.BASECAMP_CLIENT_SECRET,
      },
    });
    // Every call names Tellfix and how to reach it.
    for (const call of bc.calls) expect(call.userAgent).toMatch(/^Tellfix \(https:\/\/.+\)$/);
  });

  it("reconnects a connection that needs it, keeping its destination", async () => {
    fakeBasecamp();
    const { me, project, cookie } = await setup();
    const old = await makeBasecampConnection(me.id, { accessToken: "bc-revoked" });
    await makeBasecampDestination(project.id, old);
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    const rows = await stored.connections(project.teamId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, status: "active" });
    expect((await openStoredTokens<OAuthTokenSet>(KEY, rows[0]!)).accessToken).toBe("bc-access-2");
    expect(await stored.destinations()).toHaveLength(1);
  });

  it("makes a syncing destination's webhook again on reconnect when Basecamp has lost or turned it off, and keeps one it still delivers to", async () => {
    const bc = fakeBasecamp();
    const { me, project, cookie, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    expect((await put(headers, project.id, conn.id, input)).status).toBe(200);
    const [first] = [...bc.hooks.keys()];

    // Still delivering: reconnecting keeps it.
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    // The check runs in the background: give it time to (not) act.
    await vi.waitFor(() =>
      expect(bc.calls.some((c) => c.method === "GET" && c.path === `/999/webhooks/${first}.json`)).toBe(true),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect([...bc.hooks.keys()]).toEqual([first]);

    // The grant was revoked, and the webhook went with it.
    bc.hooks.clear();
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await vi.waitFor(() => expect(bc.hooks.size).toBe(1));
    const [made] = [...bc.hooks.values()];
    expect(made!.payloadUrl).toMatch(
      new RegExp(`^${testEnv.PUBLIC_API_URL}/webhooks/basecamp/${conn.id}/${project.id}/[0-9a-f]{64}$`),
    );
    await vi.waitFor(async () => {
      const [dest] = await stored.destinations();
      expect(dest?.config).toMatchObject({ webhook: { id: String(made!.id) } });
    });

    // Turned off after failed deliveries: swapped for a new one, the old one removed.
    made!.active = false;
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await vi.waitFor(() => expect([...bc.hooks.values()].map((h) => h.active)).toEqual([true]));
    expect(bc.hooks.has(made!.id)).toBe(false);
  });

  it("goes back to Settings saying how it ended", async () => {
    const { project, cookie } = await setup();
    const back = async (params: Record<string, string>) => {
      const res = await callback(cookie, { ...params, state: await stateFor(cookie, project.id) });
      return new URL(res.headers.get("location")!).searchParams.get("basecamp");
    };
    fakeBasecamp();
    expect(await back({ error: "access_denied" })).toBe("cancelled");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await back({ code: "bad-code" })).toBe("error");
    expect(await back({})).toBe("error");
    expect(await back({ error: "server_error" })).toBe("error");
    expect(await stored.connections(project.teamId)).toEqual([]);
  });

  it("doesn't connect someone with no Basecamp 4 account", async () => {
    const bc = fakeBasecamp();
    const { project, cookie } = await setup();
    const realFetch = globalThis.fetch;
    // Only the Basecamp 2 account on Launchpad.
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const res = await realFetch(input, init);
      if (!String(input).endsWith("/authorization.json")) return res;
      const body = (await res.json()) as { accounts: Array<{ product: string }> };
      return Response.json({ ...body, accounts: body.accounts.filter((a) => a.product !== "bc3") });
    });
    const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    expect(new URL(res.headers.get("location")!).searchParams.get("basecamp")).toBe("no_account");
    expect(await stored.connections(project.teamId)).toEqual([]);
    expect(bc.calls.some((c) => c.path === "/authorization.json")).toBe(true);
  });

  it("400s a forged state, another person's, and one signed for Asana", async () => {
    fakeBasecamp();
    const { project, cookie } = await setup();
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

describe("refreshing Basecamp tokens", () => {
  it("refreshes an expired access token once, stores the new pair, and uses it", async () => {
    const bc = fakeBasecamp();
    bc.state.access = "bc-access-0";
    const { me, headers } = await setup();
    const conn = await makeBasecampConnection(me.id, { accessToken: "bc-access-0", expiresAt: Date.now() - 1000 });
    const res = await app.request(`/api/integrations/connections/${conn.id}/basecamp-accounts`, { headers });
    expect(res.status).toBe(200);
    expect(bc.refreshes()).toHaveLength(1);
    expect(bc.refreshes()[0]?.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "bc-refresh-1" });
    const now = (await getStore().integrations.getConnection(conn.id))!;
    expect(await openStoredTokens<OAuthTokenSet>(KEY, now)).toMatchObject({
      accessToken: "bc-access-2",
      refreshToken: "bc-refresh-2",
    });

    await app.request(`/api/integrations/connections/${conn.id}/basecamp-accounts`, { headers });
    expect(bc.refreshes()).toHaveLength(1);
  });

  it("marks the connection when the refresh token has lapsed or was revoked, and answers 409", async () => {
    fakeBasecamp({ deadGrant: true });
    const { me, headers } = await setup();
    const conn = await makeBasecampConnection(me.id, { expiresAt: Date.now() - 1000 });
    const res = await app.request(`/api/integrations/connections/${conn.id}/basecamp-accounts`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("Basecamp pickers", () => {
  it("lists Basecamp 4 accounts, an account's projects with To-dos, and a project's to-do lists across pages", async () => {
    fakeBasecamp();
    const { me, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    const get = async (path: string) => {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await get("basecamp-accounts")).toEqual([{ id: "999", name: "Fabrikam" }]);
    expect(await get("basecamp-accounts/999/projects")).toEqual([{ id: "2001", name: "Website" }]);
    expect(await get("basecamp-accounts/999/projects/2001/todolists")).toEqual([
      { id: "2101", name: "Bugs" },
      { id: "2102", name: "Ideas" },
    ]);
  });

  it("marks the connection when Basecamp rejects its token, never answering 401", async () => {
    fakeBasecamp({ rejectAll: true });
    const { me, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/basecamp-accounts/999/projects`, {
      headers,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("404s an account or project id that could step out of its API path, without calling Basecamp", async () => {
    const bc = fakeBasecamp();
    const { me, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    for (const bad of ["..", "999%2F..%2F888", "999%3Fx", "fabrikam"]) {
      const projects = await app.request(`/api/integrations/connections/${conn.id}/basecamp-accounts/${bad}/projects`, {
        headers,
      });
      expect(projects.status, bad).toBe(404);
      const lists = await app.request(
        `/api/integrations/connections/${conn.id}/basecamp-accounts/999/projects/${bad}/todolists`,
        { headers },
      );
      expect(lists.status, bad).toBe(404);
    }
    expect(bc.calls).toEqual([]);
  });

  it("answers 404 for an account the sign-in no longer reaches, leaving the connection alone", async () => {
    fakeBasecamp();
    const { me, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    for (const path of ["basecamp-accounts/888/projects", "basecamp-accounts/888/projects/2001/todolists"]) {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: expect.stringContaining("can't reach that account") });
    }
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("active");
  });

  it("is for the Team's admins", async () => {
    fakeBasecamp();
    const { me, project } = await setup();
    const conn = await makeBasecampConnection(me.id);
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    const res = await app.request(`/api/integrations/connections/${conn.id}/basecamp-accounts`, {
      headers: { cookie: await authCookie(member.id) },
    });
    expect(res.status).toBe(403);
  });
});

const input = { accountId: "999", projectId: "2001", todolistId: "2101", featureTodolistId: "2102" };

function put(headers: Record<string, string>, projectId: string, connectionId: string, config: unknown) {
  return app.request(`/api/projects/${projectId}/destinations/basecamp`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ connectionId, config }),
  });
}

/** The webhook the fake made, by id. */
function hookOf(bc: ReturnType<typeof fakeBasecamp>, id: string | undefined): FakeHook {
  const hook = id ? bc.hooks.get(Number(id)) : undefined;
  if (!hook) throw new Error(`no webhook ${id}`);
  return hook;
}

describe("saving a Basecamp destination", () => {
  it("names the picks, and adds a webhook for the project's to-dos at an address no one can guess", async () => {
    const bc = fakeBasecamp();
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    const raw = await res.text();
    const saved = JSON.parse(raw) as { config: Record<string, unknown> };
    expect(saved.config).toMatchObject({
      account: { id: "999", name: "Fabrikam" },
      project: { id: "2001", name: "Website" },
      todolist: { id: "2101", name: "Bugs" },
      featureTodolist: { id: "2102", name: "Ideas" },
    });
    const [hook] = [...bc.hooks.values()];
    expect(hook).toMatchObject({ project: 2001, types: ["Todo"] });
    expect(hook!.payloadUrl).toMatch(
      new RegExp(`^${testEnv.PUBLIC_API_URL}/webhooks/basecamp/${conn.id}/${project.id}/[0-9a-f]{64}$`),
    );
    // Only the key's hash is kept, and the dashboard gets neither.
    const key = hook!.payloadUrl.split("/").pop()!;
    expect(saved.config.webhook).toEqual({ id: String(hook!.id) });
    const [dest] = await stored.destinations();
    expect(dest?.provider === "basecamp" && dest.config.webhook?.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(dest?.config)).not.toContain(key);
  });

  it("keeps the webhook on a save for the same project, and makes it again once Basecamp turned it off", async () => {
    const bc = fakeBasecamp();
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const [first] = [...bc.hooks.keys()];
    await put(headers, project.id, conn.id, { ...input, featureTodolistId: undefined });
    expect([...bc.hooks.keys()]).toEqual([first]);
    // Ten failed deliveries: Basecamp turns it off. The next save swaps it.
    bc.hooks.get(first!)!.active = false;
    await put(headers, project.id, conn.id, input);
    expect(bc.hooks.size).toBe(1);
    expect([...bc.hooks.keys()]).not.toEqual([first]);
  });

  it("removes the webhook when sync is turned off, the destination removed, or the project deleted", async () => {
    const bc = fakeBasecamp();
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    await put(headers, project.id, conn.id, input);
    expect(bc.hooks.size).toBe(1);
    const off = (await (await put(headers, project.id, conn.id, { ...input, syncStatus: false })).json()) as {
      config: object;
    };
    expect(off.config).not.toHaveProperty("webhook");
    expect(off.config).toMatchObject({ syncStatus: false });
    expect(bc.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect(bc.hooks.size).toBe(1);
    expect(
      (await app.request(`/api/projects/${project.id}/destinations/basecamp`, { method: "DELETE", headers })).status,
    ).toBe(200);
    expect(bc.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect(bc.hooks.size).toBe(1);
    expect((await app.request(`/api/projects/${project.id}`, { method: "DELETE", headers })).status).toBe(200);
    expect(bc.hooks.size).toBe(0);
  });

  it("removes the connection's webhooks when it is disconnected", async () => {
    const bc = fakeBasecamp();
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, input);
    // Someone else's webhook on the project stays.
    bc.hooks.set(5999, {
      id: 5999,
      project: 2001,
      payloadUrl: "https://example.com/hook",
      types: ["all"],
      active: true,
    });
    expect(bc.hooks.size).toBe(3);
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect([...bc.hooks.keys()]).toEqual([5999]);
  });

  it("still removes the other webhooks on disconnect when Basecamp won't delete one", async () => {
    const bc = fakeBasecamp();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, input);
    const [stuck, rest] = [...bc.hooks.keys()];
    bc.failDeletes.add(stuck!);
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect([...bc.hooks.keys()]).toEqual([stuck]);
    expect(bc.hooks.has(rest!)).toBe(false);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(`could not remove Basecamp webhook ${stuck}`),
      expect.any(String),
    );
  });

  it("still saves when Basecamp won't add the webhook, without one", async () => {
    fakeBasecamp({ failWebhooks: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: object }).config).not.toHaveProperty("webhook");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("would not add the webhook"),
      expect.stringContaining("HTTPS"),
    );
  });

  it("422s an account out of reach, an archived project, one without To-dos, an unknown one, and lists not in the project", async () => {
    fakeBasecamp();
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    const status = async (config: object) => (await put(headers, project.id, conn.id, config)).status;
    expect(await status({ ...input, accountId: "998" })).toBe(422);
    expect(await status({ ...input, projectId: "2009" })).toBe(422);
    expect(await status({ ...input, projectId: "2008" })).toBe(422);
    expect(await status({ ...input, projectId: "2077" })).toBe(422);
    expect(await status({ ...input, todolistId: "2199" })).toBe(422);
    expect(await status({ ...input, featureTodolistId: "2199" })).toBe(422);
    expect(await status({ ...input, projectId: "not-an-id" })).toBe(400);
    expect(await stored.destinations()).toEqual([]);
  });

  it("422s when the token now speaks for another 37signals person than the connection's", async () => {
    fakeBasecamp();
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id, {}, "1234");
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(422);
    expect(await stored.destinations()).toEqual([]);
  });

  it("takes a to-do list it reads on its own, past the pages the picker reads", async () => {
    const bc = fakeBasecamp();
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    expect(bc.calls.some((c) => c.path.includes("/todosets/"))).toBe(false);
    expect(bc.calls.filter((c) => /^\/999\/todolists\/\d+\.json$/.test(c.path)).map((c) => c.path)).toEqual([
      "/999/todolists/2101.json",
      "/999/todolists/2102.json",
    ]);
  });

  it("removes the webhook it just made when the destination can't be saved", async () => {
    const bc = fakeBasecamp();
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    const failing = vi
      .spyOn(getStore().integrations, "saveDestination")
      .mockRejectedValueOnce(new Error("database went away"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(500);
    expect(bc.calls.some((c) => c.method === "POST" && c.path.endsWith("/webhooks.json"))).toBe(true);
    expect(bc.calls.some((c) => c.method === "DELETE" && c.path.includes("/webhooks/"))).toBe(true);
    expect(bc.hooks.size).toBe(0);
    failing.mockRestore();
    error.mockRestore();
  });

  it("marks the connection when its token is rejected on save", async () => {
    fakeBasecamp({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Basecamp rejected the connection. Connect Basecamp again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("delivering to Basecamp", () => {
  it("files a report from /ingest as a to-do in its list, the screenshot uploaded and placed in the description", async () => {
    const bc = fakeBasecamp();
    const { me, project } = await setup();
    const conn = await makeBasecampConnection(me.id);
    await makeBasecampDestination(project.id, conn);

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
      provider: "basecamp",
      externalId: "3001",
      externalUrl: "https://3.basecamp.com/999/buckets/2001/todos/3001",
    });
    const todo = bc.todos.get(3001)!;
    expect(todo).toMatchObject({ list: 2101, content: "Invoice total is wrong" });
    const [sgid] = [...bc.attachments.keys()];
    expect(bc.attachments.get(sgid!)).toEqual({ name: "screenshot.png", used: true });
    expect(todo.description).toContain(`<bc-attachment sgid="${sgid}" caption="Screenshot"></bc-attachment>`);
    expect(todo.description).toContain("TypeError: total is undefined");
    expect(todo.description).not.toContain("/f/");
  });

  it("puts a feature request in the feature list", async () => {
    const bc = fakeBasecamp();
    const { me, project } = await setup();
    const conn = await makeBasecampConnection(me.id);
    await makeBasecampDestination(project.id, conn, { config: { featureTodolist: { id: "2102", name: "Ideas" } } });
    await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null, kind: "feature" })).id);
    expect(bc.todos.get(3001)?.list).toBe(2102);
  });

  it("links the screenshot when it won't upload, or Basecamp won't put it in the to-do", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const opts of [{ failUploads: true }, { refuseAttachments: true }]) {
      vi.unstubAllGlobals();
      const bc = fakeBasecamp(opts);
      const { me, project } = await setup();
      const conn = await makeBasecampConnection(me.id);
      await makeBasecampDestination(project.id, conn);
      const issue = await makeIssue(project.id);
      const [delivery] = await deliverIssue(testDeps, issue.id);
      expect(delivery?.status).toBe("sent");
      const [todo] = [...bc.todos.values()];
      expect(todo?.description).not.toContain("bc-attachment");
      expect(todo?.description).toContain("View the screenshot");
    }
  });

  it("refreshes an expired token before filing", async () => {
    const bc = fakeBasecamp();
    bc.state.access = "bc-access-0";
    const { me, project } = await setup();
    const conn = await makeBasecampConnection(me.id, { accessToken: "bc-access-0", expiresAt: Date.now() - 1000 });
    await makeBasecampDestination(project.id, conn);
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(delivery?.status).toBe("sent");
    expect(bc.refreshes()).toHaveLength(1);
  });

  it("marks a connection whose token is revoked, and stops calling until it is reconnected", async () => {
    const bc = fakeBasecamp({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeBasecampConnection(me.id);
    await makeBasecampDestination(project.id, conn);

    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Basecamp rejected the token. Connect Basecamp again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

    const callsBefore = bc.calls.length;
    const [skipped] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(skipped?.status).toBe("failed");
    expect(bc.calls).toHaveLength(callsBefore);
  });

  it("marks a connection whose refresh token has lapsed", async () => {
    fakeBasecamp({ deadGrant: true });
    const { me, project } = await setup();
    const conn = await makeBasecampConnection(me.id, { expiresAt: Date.now() - 1000 });
    await makeBasecampDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Basecamp rejected the token. Connect Basecamp again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("sends a test report through the saved destination and links its to-do", async () => {
    const bc = fakeBasecamp();
    const { me, project, headers } = await setup();
    const conn = await makeBasecampConnection(me.id);
    await makeBasecampDestination(project.id, conn);
    const res = await app.request(`/api/projects/${project.id}/destinations/basecamp/test`, {
      method: "POST",
      headers,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ externalId: "3001", url: "https://3.basecamp.com/999/buckets/2001/todos/3001" });
    expect(bc.created()[0]?.content).toBe("Test report from Tellfix");
  });
});

/** A report already filed as a Basecamp to-do, through a destination saved
 *  with sync on (so it has its webhook). */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const bc = fakeBasecamp();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  const headers = { cookie, ...JSON_HEADERS };
  const conn = await makeBasecampConnection(me.id);
  const saved = await put(headers, project.id, conn.id, {
    ...input,
    ...(opts.syncStatus !== undefined && { syncStatus: opts.syncStatus }),
  });
  const webhookId = ((await saved.json()) as { config: { webhook?: { id: string } } }).config.webhook?.id;
  const issue = await makeIssue(project.id, { screenshotKey: null });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  const todo = bc.todos.get(Number(delivery!.externalId))!;
  return { bc, me, conn, project, issue, todo, cookie, headers, hook: webhookId ? hookOf(bc, webhookId) : null };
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

const pushToBasecamp = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
  pushStatusEverywhere(testDeps, before, issue);

describe("Tellfix to Basecamp", () => {
  it("completes the to-do when the report is resolved, and uncompletes it when it is reopened", async () => {
    const { bc, issue, todo, cookie } = await filed();
    expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(bc.completions()).toHaveLength(1));
    expect(bc.completions()[0]).toEqual({ path: `/999/todos/${todo.id}/completion.json`, completed: true });
    expect(todo.completed).toBe(true);

    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(bc.completions()).toHaveLength(2));
    expect(bc.completions()[1]?.completed).toBe(false);
    expect(todo.completed).toBe(false);
  });

  it("leaves a to-do already on that side as it is", async () => {
    const { bc, issue, todo } = await filed();
    todo.completed = true;
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToBasecamp("new", (await getStore().issues.get(issue.id))!);
    expect(bc.completions()).toEqual([]);
  });

  it("does nothing within a side, or with sync off", async () => {
    const { bc, issue } = await filed();
    const row = (await getStore().issues.get(issue.id))!;
    await pushToBasecamp("new", { ...row, status: "in_progress" });
    await pushToBasecamp("resolved", { ...row, status: "closed" });
    expect(bc.completions()).toEqual([]);

    vi.unstubAllGlobals();
    const off = await filed({ syncStatus: false });
    await pushToBasecamp("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.bc.completions()).toEqual([]);
  });

  it("marks the connection when Basecamp rejects the token, and logs without throwing", async () => {
    const { conn, issue } = await filed();
    vi.unstubAllGlobals();
    fakeBasecamp({ rejectAll: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToBasecamp("new", (await getStore().issues.get(issue.id))!);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Basecamp rejected the token"));
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("Basecamp to Tellfix", () => {
  it("resolves the report when its to-do is completed, and reopens it when it is uncompleted, reading the to-do first", async () => {
    const { bc, issue, todo, hook } = await filed();
    todo.completed = true;
    const res = await sendBasecampEvent(hook!.payloadUrl, todoEvent(todo.id));
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect(await getStore().triage.listEvents(issue.id)).toMatchObject([
      { kind: "status", from: "new", to: "resolved", actorId: null },
    ]);
    expect(bc.calls.some((c) => c.method === "GET" && c.path === `/999/todos/${todo.id}.json`)).toBe(true);

    todo.completed = false;
    await sendBasecampEvent(hook!.payloadUrl, todoEvent(todo.id, "todo_uncompleted"));
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
  });

  it("goes by whether the to-do is completed now, so a forged, late or repeated event changes nothing", async () => {
    const { issue, todo, hook } = await filed();
    // Says completed; Basecamp says it isn't.
    await sendBasecampEvent(hook!.payloadUrl, todoEvent(todo.id));
    await sendBasecampEvent(hook!.payloadUrl, todoEvent(todo.id));
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("doesn't bounce Tellfix's own change back", async () => {
    const { bc, issue, todo, cookie, hook } = await filed();
    await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" });
    await vi.waitFor(() => expect(bc.completions()).toHaveLength(1));
    // Basecamp tells the webhook about the completion Tellfix made.
    await sendBasecampEvent(hook!.payloadUrl, todoEvent(todo.id));
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
    expect(bc.completions()).toHaveLength(1);
  });

  it("404s an address whose key isn't the destination's: a guess, a replaced webhook, another connection's", async () => {
    const { bc, conn, project, issue, todo, headers, hook } = await filed();
    todo.completed = true;
    const base = `${testEnv.PUBLIC_API_URL}/webhooks/basecamp/${conn.id}/${project.id}`;
    expect((await sendBasecampEvent(`${base}/${newWebhookKey()}`, todoEvent(todo.id))).status).toBe(404);
    expect((await sendBasecampEvent(`${base}/not-hex`, todoEvent(todo.id))).status).toBe(404);
    const key = hook!.payloadUrl.split("/").pop()!;
    expect(
      (
        await sendBasecampEvent(
          `${testEnv.PUBLIC_API_URL}/webhooks/basecamp/other-conn/${project.id}/${key}`,
          todoEvent(todo.id),
        )
      ).status,
    ).toBe(404);

    // Turned off in Basecamp, and replaced by the next save: the old address is dead.
    bc.hooks.get(hook!.id)!.active = false;
    await put(headers, project.id, conn.id, input);
    expect((await sendBasecampEvent(hook!.payloadUrl, todoEvent(todo.id))).status).toBe(404);

    // Gone with its destination.
    const current = [...bc.hooks.values()].find((h) => h.active)!;
    await getStore().integrations.deleteDestination(project.id, "basecamp");
    expect((await sendBasecampEvent(current.payloadUrl, todoEvent(todo.id))).status).toBe(404);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("ignores other events, and to-dos Tellfix didn't file", async () => {
    const { issue, todo, hook } = await filed();
    todo.completed = true;
    const created = { ...todoEvent(todo.id), kind: "todo_created" };
    expect((await sendBasecampEvent(hook!.payloadUrl, created)).status).toBe(200);
    expect((await sendBasecampEvent(hook!.payloadUrl, todoEvent(3999))).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("finds the report by the to-do's id, not a link rebuilt from the event's project", async () => {
    const { issue, todo, hook } = await filed();
    todo.completed = true;
    // Moved to another project in Basecamp since it was filed.
    expect((await sendBasecampEvent(hook!.payloadUrl, todoEvent(todo.id, "todo_completed", 2999))).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
  });

  it("keeps syncing both ways while the destination is paused", async () => {
    const { bc, issue, todo, hook, project, conn, cookie } = await filed();
    const [dest] = await stored.destinations();
    const paused = await getStore().integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "basecamp",
      config: dest!.config as never,
      enabled: false,
    });
    expect(paused.id).toBe(dest!.id);
    todo.completed = true;
    expect((await sendBasecampEvent(hook!.payloadUrl, todoEvent(todo.id))).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() =>
      expect(bc.completions().at(-1)).toEqual({ path: `/999/todos/${todo.id}/completion.json`, completed: false }),
    );
    expect(todo.completed).toBe(false);
  });

  it("emails the reporter once when a to-do completed in Basecamp resolves their report, as a dashboard Resolve does", async () => {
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
    const bc = fakeBasecamp();
    const { me, project, headers } = await setup();
    await getStore().projects.update(project.id, { sendResolutionEmail: true });
    const conn = await makeBasecampConnection(me.id);
    const saved = (await (await put(headers, project.id, conn.id, input)).json()) as {
      config: { webhook?: { id: string } };
    };
    const hook = hookOf(bc, saved.config.webhook?.id);
    const issue = await makeIssue(project.id, {
      screenshotKey: null,
      metadata: { ...REPORT_METADATA, identity: { id: "7", email: "reporter@example.com" } },
    });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const todo = bc.todos.get(Number(delivery!.externalId))!;

    todo.completed = true;
    expect((await sendBasecampEvent(hook.payloadUrl, todoEvent(todo.id), withMail)).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await vi.waitFor(() => expect(sent.map((m) => m.to)).toEqual(["reporter@example.com"]));
    await vi.waitFor(async () => expect((await getStore().issues.get(issue.id))?.resolutionEmailSentAt).toBeTruthy());

    // Uncompleted and completed again in Basecamp: no second email.
    todo.completed = false;
    await sendBasecampEvent(hook.payloadUrl, todoEvent(todo.id, "todo_uncompleted"), withMail);
    expect((await statusOf(issue.id)).status).toBe("open");
    todo.completed = true;
    await sendBasecampEvent(hook.payloadUrl, todoEvent(todo.id), withMail);
    expect((await statusOf(issue.id)).status).toBe("resolved");
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toHaveLength(1);
  });

  it("answers 200 for a to-do it can no longer read, so Basecamp keeps the webhook", async () => {
    const { issue, todo, hook } = await filed();
    todo.completed = true;
    todo.status = "trashed";
    expect((await sendBasecampEvent(hook!.payloadUrl, todoEvent(todo.id))).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("marks the connection, and answers 200, when the token has been revoked", async () => {
    const { conn, issue, todo, hook } = await filed();
    vi.unstubAllGlobals();
    fakeBasecamp({ rejectAll: true });
    const res = await sendBasecampEvent(hook!.payloadUrl, todoEvent(todo.id));
    expect(res.status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("does nothing with sync off", async () => {
    const { conn, project, issue, todo } = await filed({ syncStatus: false });
    todo.completed = true;
    // No webhook was made; even a destination naming one ignores events with sync off.
    const key = newWebhookKey();
    await makeBasecampDestination(project.id, conn, { config: { syncStatus: false }, webhook: { id: "5900", key } });
    const res = await sendBasecampEvent(
      `${testEnv.PUBLIC_API_URL}/webhooks/basecamp/${conn.id}/${project.id}/${key}`,
      todoEvent(todo.id),
    );
    expect(res.status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });
});
