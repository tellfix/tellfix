import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import type { EmailMessage } from "../src/email/types.ts";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { openStoredTokens } from "../src/integrations/oauth-tokens.ts";
import { pushStatusEverywhere } from "../src/integrations/syncs.ts";
import { newWebhookKey, wrikeWebhookSecret, type StoredWrikeTokens } from "../src/integrations/wrike.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeIssue,
  makeProject,
  REPORT_METADATA,
  makeUser,
  makeWrikeConnection,
  makeWrikeDestination,
  settled,
} from "./helpers.ts";
import {
  WR_FOLDERS,
  WR_SPACE,
  WR_STATUS,
  WR_TOKEN,
  fakeWrike,
  sendWrikeEvents,
  sign,
  statusEvent,
  type FakeHook,
} from "./wrike-fake.ts";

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
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/wrike/callback`;
const API = "/api/v4";

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string) {
  return app.request("/api/integrations/wrike/install", {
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
  return app.request(`/api/integrations/wrike/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

describe("Wrike availability", () => {
  it("reports Wrike as available, and a connection without its tokens", async () => {
    const { me, project, cookie } = await setup();
    await makeWrikeConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { wrike: unknown; connections: unknown[] };
    expect(body.wrike).toEqual({ available: true });
    expect(body.connections).toMatchObject([
      { provider: "wrike", externalId: "IEAAAFAB:KUAAAADA", auth: "oauth", status: "active" },
    ]);
    expect(raw).not.toContain(WR_TOKEN);
    expect(raw).not.toContain("wr-refresh-1");
  });

  it("says Wrike isn't available, and 503s, on a deployment without a Wrike app", async () => {
    const { integrations: { wrike: _wrike, ...integrations } = {}, ...options } = fromEnv();
    const without = createApp({ ...options, integrations });
    const { project, cookie, headers } = await setup();
    const res = await without.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    expect(((await res.json()) as { wrike: unknown }).wrike).toEqual({ available: false });
    const install = await without.request("/api/integrations/wrike/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(install.status).toBe(503);
    expect((await without.request("/webhooks/wrike/c/p/k", { method: "POST", body: "[]" })).status).toBe(503);
  });
});

describe("connecting Wrike", () => {
  it("builds Wrike's v4 authorize URL with a signed state, for admins only", async () => {
    const { me, project, cookie } = await setup();
    const url = await authorizeUrl(cookie, project.id);
    expect(url.origin + url.pathname).toBe("https://login.wrike.com/oauth2/authorize/v4");
    expect(url.searchParams.get("client_id")).toBe(testEnv.WRIKE_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("Default");
    expect(url.toString()).not.toContain(testEnv.WRIKE_CLIENT_SECRET);
    const state = JSON.parse(verify(url.searchParams.get("state")!, testEnv.AUTH_SECRET!)!) as object;
    expect(state).toMatchObject({ uid: me.id, teamId: project.teamId, projectId: project.id, provider: "wrike" });

    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code, seals both tokens with the data centre's host, and stores the user in their account", async () => {
    const wr = fakeWrike({ host: "app-eu.wrike.com" });
    const { project, cookie } = await setup();
    const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?wrike=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "wrike",
      externalId: "IEAAAFAB:KUAAAADA",
      label: "Ada Lovelace (Fabrikam)",
      auth: "oauth",
      status: "active",
    });
    expect(String(conn?.credentials)).not.toContain("wr-access");
    const tokens = await openStoredTokens<StoredWrikeTokens>(KEY, conn!);
    expect(tokens).toMatchObject({
      accessToken: "wr-access-2",
      refreshToken: "wr-refresh-2",
      host: "app-eu.wrike.com",
    });
    expect(tokens.expiresAt).toBeGreaterThan(Date.now() + 3_500_000);

    expect(wr.calls[0]).toMatchObject({
      method: "POST",
      host: "login.wrike.com",
      path: "/oauth2/token",
      body: {
        grant_type: "authorization_code",
        code: "good-code",
        redirect_uri: CALLBACK,
        client_id: testEnv.WRIKE_CLIENT_ID,
        client_secret: testEnv.WRIKE_CLIENT_SECRET,
      },
    });
    // Who signed in is asked of the EU data centre the token named.
    expect(wr.calls.slice(1).map((c) => `${c.host}${c.path}`)).toEqual([
      `app-eu.wrike.com${API}/contacts?me=true`,
      `app-eu.wrike.com${API}/account`,
    ]);
  });

  it("reconnects a connection that needs it, keeping its destination", async () => {
    fakeWrike();
    const { me, project, cookie } = await setup();
    const old = await makeWrikeConnection(me.id, { accessToken: "wr-revoked" });
    await makeWrikeDestination(project.id, old);
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    const rows = await stored.connections(project.teamId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, status: "active" });
    expect((await openStoredTokens<StoredWrikeTokens>(KEY, rows[0]!)).accessToken).toBe("wr-access-2");
    expect(await stored.destinations()).toHaveLength(1);
  });

  it("makes a syncing destination's webhooks again on reconnect when Wrike has lost one, turns a suspended one back on, and keeps ones it still delivers to", async () => {
    const wr = fakeWrike();
    const { me, project, cookie, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    expect((await put(headers, project.id, conn.id, input)).status).toBe(200);
    const first = [...wr.hooks.keys()];
    expect(first).toHaveLength(2);

    // Still delivering: reconnecting keeps them.
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    // The check runs in the background: give it time to (not) act.
    await vi.waitFor(() =>
      expect(wr.calls.some((c) => c.method === "GET" && c.path === `${API}/webhooks/${first[1]}`)).toBe(true),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect([...wr.hooks.keys()]).toEqual(first);

    // Suspended while the token was refused: turned back on.
    wr.hooks.get(first[0]!)!.status = "Suspended";
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await vi.waitFor(() => expect(wr.hooks.get(first[0]!)?.status).toBe("Active"));
    expect([...wr.hooks.keys()]).toEqual(first);

    // The grant was revoked, and a webhook went with it: new ones, the old one removed.
    wr.hooks.delete(first[0]!);
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await vi.waitFor(() => expect([...wr.hooks.keys()].some((k) => first.includes(k))).toBe(false));
    expect([...wr.hooks.values()].map((h) => h.folder).sort()).toEqual([WR_FOLDERS.bugs, WR_FOLDERS.ideas].sort());
    await vi.waitFor(async () => {
      const [dest] = await stored.destinations();
      expect(dest?.provider === "wrike" && dest.config.webhook?.hooks.map((h) => h.id).sort()).toEqual(
        [...wr.hooks.keys()].sort(),
      );
    });
  });

  it("still makes the other destinations' webhooks again on reconnect when one can't be saved", async () => {
    const wr = fakeWrike();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, cookie, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    const other = await makeProject(me.id);
    for (const id of [project.id, other.id]) await put(headers, id, conn.id, { ...input, featureFolderId: undefined });
    const { integrations } = getStore();
    const [first, second] = await integrations.listDestinationsByConnection(conn.id);
    wr.hooks.clear();
    const save = integrations.saveDestination.bind(integrations);
    vi.spyOn(integrations, "saveDestination").mockImplementation((dest) =>
      dest.projectId === first!.projectId ? Promise.reject(new Error("database down")) : save(dest),
    );

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await vi.waitFor(async () => {
      const dest = (await stored.destinations()).find((d) => d.id === second!.id);
      const [hook] = (dest?.provider === "wrike" && dest.config.webhook?.hooks) || [];
      expect(hook && wr.hooks.has(hook.id)).toBe(true);
    });
    expect(error).toHaveBeenCalledWith(expect.stringContaining(`destination ${first!.id}`), "database down");
  });

  it("goes back to Settings saying how it ended", async () => {
    const { project, cookie } = await setup();
    const back = async (params: Record<string, string>) => {
      const res = await callback(cookie, { ...params, state: await stateFor(cookie, project.id) });
      return new URL(res.headers.get("location")!).searchParams.get("wrike");
    };
    fakeWrike();
    expect(await back({ error: "access_denied" })).toBe("cancelled");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await back({ code: "bad-code" })).toBe("error");
    expect(await back({})).toBe("error");
    expect(await back({ error: "server_error" })).toBe("error");
    expect(await stored.connections(project.teamId)).toEqual([]);
  });

  it("refuses a token whose host isn't Wrike's", async () => {
    fakeWrike({ host: "wrike.com.evil.example" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { project, cookie } = await setup();
    const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    expect(new URL(res.headers.get("location")!).searchParams.get("wrike")).toBe("error");
    expect(await stored.connections(project.teamId)).toEqual([]);
  });

  it("400s a forged state, another person's, and one signed for Basecamp", async () => {
    fakeWrike();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    expect((await callback(cookie, { code: "good-code", state: `${state}x` })).status).toBe(400);
    expect((await callback(await authCookie((await makeUser()).id), { code: "good-code", state })).status).toBe(400);
    const other = await app.request("/api/integrations/basecamp/install", {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ projectId: project.id }),
    });
    const otherState = new URL(((await other.json()) as { url: string }).url).searchParams.get("state")!;
    expect((await callback(cookie, { code: "good-code", state: otherState })).status).toBe(400);
  });
});

describe("refreshing Wrike tokens", () => {
  it("refreshes an expired access token at the grant's data centre, stores the rotated pair, and uses it", async () => {
    const wr = fakeWrike({ host: "app-eu.wrike.com" });
    wr.state.access = "wr-access-0";
    const { me, headers } = await setup();
    const conn = await makeWrikeConnection(me.id, {
      accessToken: "wr-access-0",
      expiresAt: Date.now() - 1000,
      host: "app-eu.wrike.com",
    });
    const res = await app.request(`/api/integrations/connections/${conn.id}/wrike-spaces`, { headers });
    expect(res.status).toBe(200);
    expect(wr.refreshes()).toHaveLength(1);
    expect(wr.refreshes()[0]).toMatchObject({
      host: "app-eu.wrike.com",
      body: { grant_type: "refresh_token", refresh_token: "wr-refresh-1" },
    });
    const now = (await getStore().integrations.getConnection(conn.id))!;
    expect(await openStoredTokens<StoredWrikeTokens>(KEY, now)).toMatchObject({
      accessToken: "wr-access-2",
      refreshToken: "wr-refresh-2",
      host: "app-eu.wrike.com",
    });
    // The old refresh token is void now.
    expect(wr.state.refreshes.has("wr-refresh-1")).toBe(false);

    await app.request(`/api/integrations/connections/${conn.id}/wrike-spaces`, { headers });
    expect(wr.refreshes()).toHaveLength(1);
  });

  it("refreshes once when several requests find the token expired at the same time", async () => {
    const wr = fakeWrike();
    wr.state.access = "wr-access-0";
    const { me, headers } = await setup();
    const conn = await makeWrikeConnection(me.id, { accessToken: "wr-access-0", expiresAt: Date.now() - 1000 });
    const all = await Promise.all(
      [1, 2, 3].map(
        async () => (await app.request(`/api/integrations/connections/${conn.id}/wrike-spaces`, { headers })).status,
      ),
    );
    expect(all).toEqual([200, 200, 200]);
    // One new pair. A request that read the connection before it was stored
    // may still try the voided refresh token: Wrike refuses it, and that
    // request uses the pair the first one stored instead of marking anything.
    expect(wr.state.issued).toBe(2);
    expect(
      wr.refreshes().filter((c) => (c.body as { refresh_token?: string }).refresh_token !== "wr-refresh-1"),
    ).toEqual([]);
    const now = (await getStore().integrations.getConnection(conn.id))!;
    expect(now.status).toBe("active");
    expect(await openStoredTokens<StoredWrikeTokens>(KEY, now)).toMatchObject({
      accessToken: "wr-access-2",
      refreshToken: "wr-refresh-2",
    });
  });

  it("marks the connection when the refresh token is refused, and answers 409", async () => {
    fakeWrike({ deadGrant: true });
    const { me, headers } = await setup();
    const conn = await makeWrikeConnection(me.id, { expiresAt: Date.now() - 1000 });
    const res = await app.request(`/api/integrations/connections/${conn.id}/wrike-spaces`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("Wrike pickers", () => {
  it("lists spaces, and a space's folders and projects by path", async () => {
    fakeWrike();
    const { me, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    const get = async (path: string) => {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await get("wrike-spaces")).toEqual([{ id: WR_SPACE, name: "Engineering" }]);
    expect(await get(`wrike-spaces/${WR_SPACE}/folders`)).toEqual([
      { id: WR_FOLDERS.bugs, name: "Bugs", project: false },
      { id: WR_FOLDERS.web, name: "Web", project: false },
      { id: WR_FOLDERS.ideas, name: "Web / Ideas", project: false, parentId: WR_FOLDERS.web },
      { id: WR_FOLDERS.roadmap, name: "Roadmap", project: true },
    ]);
  });

  it("marks the connection when Wrike rejects its token, never answering 401", async () => {
    fakeWrike({ rejectAll: true });
    const { me, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/wrike-spaces`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("404s a space id that could step out of its API path, without calling Wrike", async () => {
    const wr = fakeWrike();
    const { me, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    for (const bad of ["..", `${WR_SPACE}%2F..%2Fcontacts`, `${WR_SPACE}%3Fx`, "bad%20id", "x".repeat(257)]) {
      const res = await app.request(`/api/integrations/connections/${conn.id}/wrike-spaces/${bad}/folders`, {
        headers,
      });
      expect(res.status, bad).toBe(404);
    }
    expect(wr.calls).toEqual([]);
  });

  it("404s a space out of reach, and is for the Team's admins", async () => {
    fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    expect(
      (await app.request(`/api/integrations/connections/${conn.id}/wrike-spaces/IEAAAFABI4SP0077/folders`, { headers }))
        .status,
    ).toBe(404);
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    const res = await app.request(`/api/integrations/connections/${conn.id}/wrike-spaces`, {
      headers: { cookie: await authCookie(member.id) },
    });
    expect(res.status).toBe(403);
  });
});

const input = { spaceId: WR_SPACE, folderId: WR_FOLDERS.bugs, featureFolderId: WR_FOLDERS.ideas };

function put(headers: Record<string, string>, projectId: string, connectionId: string, config: unknown) {
  return app.request(`/api/projects/${projectId}/destinations/wrike`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ connectionId, config }),
  });
}

describe("saving a Wrike destination", () => {
  it("names the picks, and adds a signed webhook on each folder, passing Wrike's handshake", async () => {
    const wr = fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    const raw = await res.text();
    const saved = JSON.parse(raw) as {
      config: { webhook?: { hooks: { id: string; folderId: string }[] } } & Record<string, unknown>;
    };
    expect(saved.config).toMatchObject({
      space: { id: WR_SPACE, name: "Engineering" },
      folder: { id: WR_FOLDERS.bugs, name: "Bugs" },
      featureFolder: { id: WR_FOLDERS.ideas, name: "Web / Ideas" },
    });
    const hooks = [...wr.hooks.values()];
    expect(hooks.map((h) => h.folder)).toEqual([WR_FOLDERS.bugs, WR_FOLDERS.ideas]);
    expect(wr.handshakes).toHaveLength(2);
    expect(wr.handshakes.every((h) => h.ok)).toBe(true);
    for (const hook of hooks) {
      expect(hook.events).toBe("[TaskStatusChanged]");
      expect(hook.hookUrl).toMatch(
        new RegExp(`^${testEnv.PUBLIC_API_URL}/webhooks/wrike/${conn.id}/${project.id}/[0-9a-z]+-[0-9a-f]{32}$`),
      );
    }
    // One address, one secret made for it; neither the key nor the secret is kept or shown.
    expect(new Set(hooks.map((h) => h.hookUrl)).size).toBe(1);
    const key = hooks[0]!.hookUrl.split("/").pop()!;
    expect(hooks[0]!.secret).toBe(wrikeWebhookSecret({ encryptionKey: KEY }, conn.id, project.id, key));
    expect(saved.config.webhook).toEqual({ hooks: hooks.map((h) => ({ id: h.id, folderId: h.folder })) });
    expect(raw).not.toContain(key);
    expect(raw).not.toContain(hooks[0]!.secret);
    const [dest] = await stored.destinations();
    expect(dest?.provider === "wrike" && dest.config.webhook?.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(dest?.config)).not.toContain(key);
  });

  it("keeps the webhooks on a save with the same folders, turns a suspended one back on, and remakes a deleted one", async () => {
    const wr = fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const first = [...wr.hooks.keys()];
    await put(headers, project.id, conn.id, input);
    expect([...wr.hooks.keys()]).toEqual(first);
    // Wrike suspended one after failed deliveries: saving turns it back on.
    wr.hooks.get(first[0]!)!.status = "Suspended";
    await put(headers, project.id, conn.id, input);
    expect([...wr.hooks.keys()]).toEqual(first);
    expect(wr.hooks.get(first[0]!)?.status).toBe("Active");
    // Deleted in Wrike: the next save makes new ones and removes the rest.
    wr.hooks.delete(first[0]!);
    await put(headers, project.id, conn.id, input);
    expect(wr.hooks.size).toBe(2);
    expect([...wr.hooks.keys()].some((k) => first.includes(k))).toBe(false);
    // Fewer folders: new webhooks for the new set, the old ones go.
    await put(headers, project.id, conn.id, { ...input, featureFolderId: undefined });
    expect([...wr.hooks.values()].map((h) => h.folder)).toEqual([WR_FOLDERS.bugs]);
  });

  it("makes new webhooks when Wrike won't turn a suspended one back on", async () => {
    vi.unstubAllGlobals();
    const wr = fakeWrike({ failActivation: true });
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const first = [...wr.hooks.keys()];
    wr.hooks.get(first[0]!)!.status = "Suspended";
    await put(headers, project.id, conn.id, input);
    expect(wr.hooks.size).toBe(2);
    expect([...wr.hooks.keys()].some((k) => first.includes(k))).toBe(false);
  });

  it("removes the webhooks when sync is turned off, the destination removed, or the project deleted", async () => {
    const wr = fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    await put(headers, project.id, conn.id, input);
    expect(wr.hooks.size).toBe(2);
    const off = (await (await put(headers, project.id, conn.id, { ...input, syncStatus: false })).json()) as {
      config: object;
    };
    expect(off.config).not.toHaveProperty("webhook");
    expect(off.config).toMatchObject({ syncStatus: false });
    expect(wr.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect(wr.hooks.size).toBe(2);
    expect(
      (await app.request(`/api/projects/${project.id}/destinations/wrike`, { method: "DELETE", headers })).status,
    ).toBe(200);
    expect(wr.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect((await app.request(`/api/projects/${project.id}`, { method: "DELETE", headers })).status).toBe(200);
    expect(wr.hooks.size).toBe(0);
  });

  it("removes the webhooks only once the destination or project is gone", async () => {
    const wr = fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    const { integrations, projects } = getStore();
    // A delete that fails keeps the row, so its webhooks have to be there still.
    vi.spyOn(console, "error").mockImplementation(() => {});
    await put(headers, project.id, conn.id, input);
    vi.spyOn(integrations, "deleteDestination").mockRejectedValueOnce(new Error("database down"));
    expect(
      (await app.request(`/api/projects/${project.id}/destinations/wrike`, { method: "DELETE", headers })).status,
    ).toBe(500);
    expect(wr.hooks.size).toBe(2);

    vi.spyOn(projects, "delete").mockRejectedValueOnce(new Error("database down"));
    expect((await app.request(`/api/projects/${project.id}`, { method: "DELETE", headers })).status).toBe(500);
    expect(wr.hooks.size).toBe(2);
  });

  it("disconnects a connection that needs reconnecting without calling Wrike", async () => {
    const wr = fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    await put(headers, project.id, conn.id, input);
    await getStore().integrations.setConnectionStatus(conn.id, "needs_reauth");
    const calls = wr.calls.length;
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect(wr.calls.length).toBe(calls);
    expect(await stored.destinations()).toEqual([]);
  });

  it("removes the connection's webhooks when it is disconnected", async () => {
    const wr = fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, { ...input, featureFolderId: undefined });
    expect(wr.hooks.size).toBe(3);
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect(wr.hooks.size).toBe(0);
  });

  it("still removes the other webhooks on disconnect when Wrike won't remove one", async () => {
    const wr = fakeWrike();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, { ...input, featureFolderId: undefined });
    const [stuck] = [...wr.hooks.keys()];
    wr.failDeletes.add(stuck!);
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect([...wr.hooks.keys()]).toEqual([stuck]);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(`could not remove Wrike webhook ${stuck}`),
      expect.any(String),
    );
  });

  it("422s when the token now speaks for another Wrike user or account than the connection's", async () => {
    const wr = fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    wr.who.user = { id: "KUAAAAZZ", firstName: "Grace", lastName: "Hopper" };
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toContain(
      "another Wrike user or account than Grace Hopper (Fabrikam)",
    );
    wr.who.user = { ...wr.who.user, id: "KUAAAADA" };
    wr.who.account = { id: "IEAAAFZZ", name: "Contoso" };
    expect((await put(headers, project.id, conn.id, input)).status).toBe(422);
    expect(await stored.destinations()).toEqual([]);
    expect(wr.hooks.size).toBe(0);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("active");
  });

  it("puts one webhook on a feature folder's outer folder, as Wrike's are recursive, and still syncs the inner one's tasks", async () => {
    const wr = fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    const res = await put(headers, project.id, conn.id, { ...input, folderId: WR_FOLDERS.web });
    expect(res.status).toBe(200);
    expect([...wr.hooks.values()].map((h) => h.folder)).toEqual([WR_FOLDERS.web]);
    const saved = (await res.json()) as { config: { webhook?: { hooks: { folderId: string }[] } } };
    expect(saved.config.webhook?.hooks.map((h) => h.folderId)).toEqual([WR_FOLDERS.web]);
    // Saving again keeps it.
    const [first] = [...wr.hooks.keys()];
    await put(headers, project.id, conn.id, { ...input, folderId: WR_FOLDERS.web });
    expect([...wr.hooks.keys()]).toEqual([first]);

    // A feature request lands in Web / Ideas; completing it there resolves the report.
    const issue = await makeIssue(project.id, { screenshotKey: null, kind: "feature" });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const task = wr.tasks.get(delivery!.externalId!)!;
    expect(task.folder).toBe(WR_FOLDERS.ideas);
    task.customStatusId = WR_STATUS.completed;
    const hook = wr.hooks.get(first!)!;
    expect((await sendWrikeEvents(hook, [statusEvent(task, hook, WR_STATUS.new)])).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
  });

  it("makes all of a destination's webhooks or none: one Wrike won't add removes the ones just made", async () => {
    const wr = fakeWrike();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    wr.failHookFolders.add(WR_FOLDERS.ideas);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: object }).config).not.toHaveProperty("webhook");
    expect(wr.handshakes).toHaveLength(1);
    expect(wr.hooks.size).toBe(0);
  });

  it("still saves when Wrike won't add the webhook, without one", async () => {
    fakeWrike({ failWebhooks: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: object }).config).not.toHaveProperty("webhook");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("would not add the webhook"),
      expect.stringContaining("hookUrl"),
    );
  });

  it("422s a space out of reach, an archived one, and folders not in the space; 400s ids that aren't Wrike's", async () => {
    fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    const status = async (config: object) => (await put(headers, project.id, conn.id, config)).status;
    expect(await status({ ...input, spaceId: "IEAAAFABI4SP0009" })).toBe(422);
    expect(await status({ ...input, spaceId: "IEAAAFABI4SP0077" })).toBe(422);
    expect(await status({ ...input, folderId: "IEAAAFABI4FX0001" })).toBe(422);
    expect(await status({ ...input, featureFolderId: "IEAAAFABI4FX0001" })).toBe(422);
    expect(await status({ ...input, folderId: "../x" })).toBe(400);
    expect(await stored.destinations()).toEqual([]);
  });

  it("removes the webhooks it just made when the destination can't be saved", async () => {
    const wr = fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    const failing = vi
      .spyOn(getStore().integrations, "saveDestination")
      .mockRejectedValueOnce(new Error("database went away"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(500);
    expect(wr.calls.some((c) => c.method === "POST" && c.path.endsWith("/webhooks"))).toBe(true);
    expect(wr.calls.some((c) => c.method === "DELETE" && c.path.includes("/webhooks/"))).toBe(true);
    expect(wr.hooks.size).toBe(0);
    failing.mockRestore();
    error.mockRestore();
  });

  it("marks the connection when its token is rejected on save", async () => {
    fakeWrike({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Wrike rejected the connection. Connect Wrike again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("delivering to Wrike", () => {
  it("files a report from /ingest as a task in its folder, with the screenshot attached, and links the permalink", async () => {
    const wr = fakeWrike();
    const { me, project } = await setup();
    const conn = await makeWrikeConnection(me.id);
    await makeWrikeDestination(project.id, conn);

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
    const [task] = [...wr.tasks.values()];
    expect(delivery).toMatchObject({
      status: "sent",
      provider: "wrike",
      externalId: task!.id,
      externalUrl: "https://www.wrike.com/open.htm?id=1001",
    });
    expect(task).toMatchObject({ folder: WR_FOLDERS.bugs, title: "Invoice total is wrong" });
    expect(task!.description).toContain("TypeError: total is undefined");
    expect(task!.description).toContain("View the screenshot");
    expect(wr.attachments).toEqual([{ task: task!.id, name: "screenshot.png", bytes: 4 }]);
  });

  it("puts a feature request in the feature folder", async () => {
    const wr = fakeWrike();
    const { me, project } = await setup();
    const conn = await makeWrikeConnection(me.id);
    await makeWrikeDestination(project.id, conn, {
      config: { featureFolder: { id: WR_FOLDERS.roadmap, name: "Roadmap" } },
    });
    await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null, kind: "feature" })).id);
    expect([...wr.tasks.values()][0]?.folder).toBe(WR_FOLDERS.roadmap);
  });

  it("asks Wrike to fetch the screenshot when the upload is refused, and the task still links it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const wr = fakeWrike({ failUploads: true });
    const { me, project } = await setup();
    const conn = await makeWrikeConnection(me.id);
    await makeWrikeDestination(project.id, conn);
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id)).id);
    expect(delivery?.status).toBe("sent");
    expect(wr.attachments).toHaveLength(1);
    expect(wr.attachments[0]?.url).toMatch(/^http/);
    expect([...wr.tasks.values()][0]?.description).toContain("View the screenshot");
  });

  it("refreshes an expired token before filing", async () => {
    const wr = fakeWrike();
    wr.state.access = "wr-access-0";
    const { me, project } = await setup();
    const conn = await makeWrikeConnection(me.id, { accessToken: "wr-access-0", expiresAt: Date.now() - 1000 });
    await makeWrikeDestination(project.id, conn);
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(delivery?.status).toBe("sent");
    expect(wr.refreshes()).toHaveLength(1);
  });

  it("marks a connection whose token is revoked, and stops calling until it is reconnected", async () => {
    const wr = fakeWrike({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeWrikeConnection(me.id);
    await makeWrikeDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Wrike rejected the token. Connect Wrike again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

    const callsBefore = wr.calls.length;
    const [skipped] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(skipped?.status).toBe("failed");
    expect(wr.calls).toHaveLength(callsBefore);
  });

  it("marks a connection whose refresh token is refused", async () => {
    fakeWrike({ deadGrant: true });
    const { me, project } = await setup();
    const conn = await makeWrikeConnection(me.id, { expiresAt: Date.now() - 1000 });
    await makeWrikeDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed?.status).toBe("failed");
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("marks an expired connection whose host this server no longer takes, without refreshing there", async () => {
    const wr = fakeWrike();
    const { me, project } = await setup();
    // Connected through another Wrike (WRIKE_URL changed since).
    const conn = await makeWrikeConnection(me.id, { expiresAt: Date.now() - 1000, host: "localhost:8808" });
    await makeWrikeDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed?.status).toBe("failed");
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(wr.refreshes()).toEqual([]);
  });

  it("sends a test report through the saved destination and links its task", async () => {
    const wr = fakeWrike();
    const { me, project, headers } = await setup();
    const conn = await makeWrikeConnection(me.id);
    await makeWrikeDestination(project.id, conn);
    const res = await app.request(`/api/projects/${project.id}/destinations/wrike/test`, { method: "POST", headers });
    expect(res.status).toBe(200);
    const [task] = [...wr.tasks.values()];
    expect(await res.json()).toEqual({ externalId: task!.id, url: task!.permalink });
    expect(task?.title).toBe("Test report from Tellfix");
  });
});

/** A report already filed as a Wrike task in Bugs (on the Bugs workflow),
 *  through a destination saved with sync on (so it has its webhooks). */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const wr = fakeWrike();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  const headers = { cookie, ...JSON_HEADERS };
  const conn = await makeWrikeConnection(me.id);
  await put(headers, project.id, conn.id, {
    ...input,
    ...(opts.syncStatus !== undefined && { syncStatus: opts.syncStatus }),
  });
  const issue = await makeIssue(project.id, { screenshotKey: null });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  const task = wr.tasks.get(delivery!.externalId!)!;
  const hook: FakeHook | null = [...wr.hooks.values()].find((h) => h.folder === WR_FOLDERS.bugs) ?? null;
  return { wr, me, conn, project, issue, task, cookie, headers, hook };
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

const pushToWrike = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
  pushStatusEverywhere(testDeps, before, issue);

describe("Tellfix to Wrike", () => {
  it("moves the task to its workflow's Completed status when the report is resolved, and to its Active one when reopened", async () => {
    const { wr, issue, task, cookie } = await filed();
    expect(task.customStatusId).toBe(WR_STATUS.triage);
    expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(wr.statusChanges()).toHaveLength(1));
    expect(wr.statusChanges()[0]).toEqual({ customStatus: WR_STATUS.shipped });
    expect(task.customStatusId).toBe(WR_STATUS.shipped);

    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(wr.statusChanges()).toHaveLength(2));
    expect(task.customStatusId).toBe(WR_STATUS.fixing);
  });

  it("leaves a task already on that side as it is: a Cancelled one counts as done", async () => {
    const { wr, issue, task } = await filed();
    task.customStatusId = WR_STATUS.wontFix;
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToWrike("new", (await getStore().issues.get(issue.id))!);
    expect(wr.statusChanges()).toEqual([]);
  });

  it("does nothing within a side, or with sync off", async () => {
    const { wr, issue } = await filed();
    const row = (await getStore().issues.get(issue.id))!;
    await pushToWrike("new", { ...row, status: "in_progress" });
    await pushToWrike("resolved", { ...row, status: "closed" });
    expect(wr.statusChanges()).toEqual([]);

    vi.unstubAllGlobals();
    const off = await filed({ syncStatus: false });
    expect(off.hook).toBeNull();
    await pushToWrike("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.wr.statusChanges()).toEqual([]);
  });

  it("marks the connection when Wrike rejects the token, and logs without throwing", async () => {
    const { conn, issue } = await filed();
    vi.unstubAllGlobals();
    fakeWrike({ rejectAll: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToWrike("new", (await getStore().issues.get(issue.id))!);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Wrike rejected the token"));
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("Wrike to Tellfix", () => {
  it("resolves the report when its task moves to a Completed status, and reopens it when it moves back, reading the task first", async () => {
    const { wr, issue, task, hook } = await filed();
    task.customStatusId = WR_STATUS.shipped;
    const res = await sendWrikeEvents(hook!, [statusEvent(task, hook!)]);
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect(await getStore().triage.listEvents(issue.id)).toMatchObject([
      { kind: "status", from: "new", to: "resolved", actorId: null },
    ]);
    expect(wr.calls.some((c) => c.method === "GET" && c.path === `${API}/tasks/${task.id}`)).toBe(true);

    task.customStatusId = WR_STATUS.triage;
    await sendWrikeEvents(hook!, [statusEvent(task, hook!, WR_STATUS.shipped)]);
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
  });

  it("goes by the task's status now, so a late or repeated event changes nothing", async () => {
    const { issue, task, hook } = await filed();
    // Says completed; Wrike says it isn't.
    const event = { ...statusEvent(task, hook!), customStatusId: WR_STATUS.shipped, status: "Shipped" };
    await sendWrikeEvents(hook!, [event, event]);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("doesn't bounce Tellfix's own change back", async () => {
    const { wr, issue, task, cookie, hook } = await filed();
    await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" });
    await vi.waitFor(() => expect(wr.statusChanges()).toHaveLength(1));
    await sendWrikeEvents(hook!, [statusEvent(task, hook!)]);
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
    expect(wr.statusChanges()).toHaveLength(1);
  });

  it("finds the report by the task's id within the destination, not by its permalink", async () => {
    const { wr, issue, task, hook } = await filed();
    task.customStatusId = WR_STATUS.shipped;
    // Wrike gives the task a new permalink since it was filed (a renamed
    // account, another data centre): the delivery still knows it by its id.
    task.permalink = "https://app-eu.wrike.com/open.htm?id=99001";
    expect((await sendWrikeEvents(hook!, [statusEvent(task, hook!)])).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect(wr.calls.some((c) => c.method === "GET" && c.path.startsWith(`${API}/tasks?permalink=`))).toBe(false);
  });

  it("keeps syncing both ways while the destination is paused", async () => {
    const { wr, issue, task, hook, project, conn, cookie } = await filed();
    const [dest] = await stored.destinations();
    const paused = await getStore().integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "wrike",
      config: dest!.config as never,
      enabled: false,
    });
    expect(paused.id).toBe(dest!.id);
    task.customStatusId = WR_STATUS.shipped;
    expect((await sendWrikeEvents(hook!, [statusEvent(task, hook!)])).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(wr.statusChanges().at(-1)).toEqual({ customStatus: WR_STATUS.fixing }));
    expect(task.customStatusId).toBe(WR_STATUS.fixing);
  });

  it("emails the reporter once when a task completed in Wrike resolves their report, as a dashboard Resolve does", async () => {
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
    const wr = fakeWrike();
    const { me, project, headers } = await setup();
    await getStore().projects.update(project.id, { sendResolutionEmail: true });
    const conn = await makeWrikeConnection(me.id);
    expect((await put(headers, project.id, conn.id, input)).status).toBe(200);
    const hook = [...wr.hooks.values()].find((h) => h.folder === WR_FOLDERS.bugs)!;
    const issue = await makeIssue(project.id, {
      screenshotKey: null,
      metadata: { ...REPORT_METADATA, identity: { id: "7", email: "reporter@example.com" } },
    });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const task = wr.tasks.get(delivery!.externalId!)!;

    task.customStatusId = WR_STATUS.shipped;
    expect((await sendWrikeEvents(hook, [statusEvent(task, hook)], undefined, withMail)).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await vi.waitFor(() => expect(sent.map((m) => m.to)).toEqual(["reporter@example.com"]));
    await vi.waitFor(async () => expect((await getStore().issues.get(issue.id))?.resolutionEmailSentAt).toBeTruthy());

    // Back to an Active status and Completed again in Wrike: no second email.
    task.customStatusId = WR_STATUS.fixing;
    await sendWrikeEvents(hook, [statusEvent(task, hook, WR_STATUS.shipped)], undefined, withMail);
    expect((await statusOf(issue.id)).status).toBe("open");
    task.customStatusId = WR_STATUS.shipped;
    await sendWrikeEvents(hook, [statusEvent(task, hook, WR_STATUS.fixing)], undefined, withMail);
    expect((await statusOf(issue.id)).status).toBe("resolved");
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toHaveLength(1);
  });

  it("401s a delivery whose signature isn't the webhook's", async () => {
    const { issue, task, hook } = await filed();
    task.customStatusId = WR_STATUS.shipped;
    const body = [statusEvent(task, hook!)];
    expect((await sendWrikeEvents(hook!, body, sign("not-the-secret", JSON.stringify(body)))).status).toBe(401);
    expect((await sendWrikeEvents(hook!, body, "")).status).toBe(401);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("answers the handshake only for a new key of a Wrike connection", async () => {
    const { conn, project } = await filed();
    const handshake = async (key: string, challenge = "abc123", signature?: string | null) => {
      const secret = wrikeWebhookSecret({ encryptionKey: KEY }, conn.id, project.id, key);
      const body = JSON.stringify({ requestType: "WebHook secret verification" });
      const signed: Record<string, string> =
        signature === undefined
          ? { "x-hook-signature": sign(secret, body) }
          : signature === null
            ? {}
            : { "x-hook-signature": signature };
      const res = await app.request(`/webhooks/wrike/${conn.id}/${project.id}/${key}`, {
        method: "POST",
        headers: { "x-hook-secret": challenge, ...signed },
        body,
      });
      return { status: res.status, answer: res.headers.get("x-hook-secret"), secret };
    };
    const fresh = await handshake(newWebhookKey());
    expect(fresh.status).toBe(200);
    expect(fresh.answer).toBe(sign(fresh.secret, "abc123"));
    expect((await handshake(newWebhookKey(Date.now() - 3_600_000))).status).toBe(404);
    expect((await handshake(newWebhookKey(), '{"x":1}')).status).toBe(400);
    // Unsigned is answered (Wrike doesn't say it signs the handshake); a
    // wrong signature isn't.
    const unsigned = await handshake(newWebhookKey(), "abc123", null);
    expect(unsigned.status).toBe(200);
    expect(unsigned.answer).toBe(sign(unsigned.secret, "abc123"));
    expect((await handshake(newWebhookKey(), "abc123", sign("not-the-secret", "x"))).status).toBe(401);
  });

  it("answers the handshake for an old key its destination keeps, as Wrike may check again when a webhook is turned back on", async () => {
    fakeWrike();
    const { me, project } = await setup();
    const conn = await makeWrikeConnection(me.id);
    const key = newWebhookKey(Date.now() - 3_600_000);
    await makeWrikeDestination(project.id, conn, {
      webhook: { hooks: [{ id: "IEAAAFABJAWH0001", folderId: WR_FOLDERS.bugs }], key },
    });
    const secret = wrikeWebhookSecret({ encryptionKey: KEY }, conn.id, project.id, key);
    const res = await app.request(`/webhooks/wrike/${conn.id}/${project.id}/${key}`, {
      method: "POST",
      headers: { "x-hook-secret": "abc123" },
      body: JSON.stringify({ requestType: "WebHook secret verification" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-hook-secret")).toBe(sign(secret, "abc123"));
  });

  it("answers 200 without calling Wrike for a connection that needs reconnecting", async () => {
    const { wr, conn, issue, task, hook } = await filed();
    task.customStatusId = WR_STATUS.shipped;
    await getStore().integrations.setConnectionStatus(conn.id, "needs_reauth");
    const calls = wr.calls.length;
    expect((await sendWrikeEvents(hook!, [statusEvent(task, hook!)])).status).toBe(200);
    expect(wr.calls.length).toBe(calls);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("410s an address whose key isn't the destination's once it is old, so Wrike suspends it; one being saved gets a 200", async () => {
    const { wr, conn, project, issue, task, hook, headers } = await filed();
    task.customStatusId = WR_STATUS.shipped;
    const at = (key: string) => {
      const secret = wrikeWebhookSecret({ encryptionKey: KEY }, conn.id, project.id, key);
      return { hookUrl: `${testEnv.PUBLIC_API_URL}/webhooks/wrike/${conn.id}/${project.id}/${key}`, secret };
    };
    expect((await sendWrikeEvents(at(newWebhookKey(Date.now() - 3_600_000)), [statusEvent(task, hook!)])).status).toBe(
      410,
    );
    expect((await sendWrikeEvents(at(newWebhookKey()), [statusEvent(task, hook!)])).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });

    // Gone with its destination.
    await app.request(`/api/projects/${project.id}/destinations/wrike`, { method: "DELETE", headers });
    expect(wr.hooks.size).toBe(0);
    expect((await sendWrikeEvents(hook!, [statusEvent(task, hook!)])).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("ignores other events, other webhooks' events, and tasks Tellfix didn't file", async () => {
    const { wr, issue, task, hook } = await filed();
    task.customStatusId = WR_STATUS.shipped;
    const title = { ...statusEvent(task, hook!), eventType: "TaskTitleChanged" };
    const foreign = { ...statusEvent(task, hook!), webhookId: "IEAAAFABJAWH9999" };
    expect((await sendWrikeEvents(hook!, [title, foreign])).status).toBe(200);
    // A task in the folder someone else made.
    wr.tasks.set("IEAAAFABKQTK9999", {
      ...task,
      id: "IEAAAFABKQTK9999",
      permalink: "https://www.wrike.com/open.htm?id=9999",
    });
    expect(
      (
        await sendWrikeEvents(hook!, [
          statusEvent({ id: "IEAAAFABKQTK9999", customStatusId: WR_STATUS.shipped }, hook!),
        ])
      ).status,
    ).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("answers 200 for a task in the recycle bin, so Wrike keeps the webhook", async () => {
    const { issue, task, hook } = await filed();
    task.customStatusId = WR_STATUS.shipped;
    task.scope = "RbTask";
    expect((await sendWrikeEvents(hook!, [statusEvent(task, hook!)])).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("marks the connection, and answers 200, when the token has been revoked", async () => {
    const { conn, issue, task, hook } = await filed();
    vi.unstubAllGlobals();
    fakeWrike({ rejectAll: true });
    const res = await sendWrikeEvents(hook!, [statusEvent(task, hook!)]);
    expect(res.status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("does nothing with sync off, even through a webhook the destination still names", async () => {
    const { conn, project, issue, task } = await filed({ syncStatus: false });
    task.customStatusId = WR_STATUS.shipped;
    const key = newWebhookKey();
    const hooks = [{ id: "IEAAAFABJAWH0900", folderId: WR_FOLDERS.bugs }];
    await makeWrikeDestination(project.id, conn, { config: { syncStatus: false }, webhook: { hooks, key } });
    const secret = wrikeWebhookSecret({ encryptionKey: KEY }, conn.id, project.id, key);
    const res = await sendWrikeEvents(
      { hookUrl: `${testEnv.PUBLIC_API_URL}/webhooks/wrike/${conn.id}/${project.id}/${key}`, secret },
      [statusEvent(task, { id: hooks[0]!.id })],
    );
    expect(res.status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });
});
