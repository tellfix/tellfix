import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import type { EmailMessage } from "../src/email/types.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { mondayPkce } from "../src/integrations/monday.ts";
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
  makeMondayConnection,
  makeMondayDestination,
  makeProject,
  makeUser,
  REPORT_METADATA,
  settled,
} from "./helpers.ts";
import { MON_ACCOUNT, MON_TOKEN, fakeMonday, mondayJwt, sendMondayEvent, statusChanged } from "./monday-fake.ts";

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
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/monday/callback`;
const DONE = { index: 1, text: "Done" };

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string) {
  return app.request("/api/integrations/monday/install", {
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
  return app.request(`/api/integrations/monday/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

describe("Monday.com availability", () => {
  it("reports monday as available, and a connection without its tokens", async () => {
    const { me, project, cookie } = await setup();
    await makeMondayConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { monday: unknown; connections: unknown[] };
    expect(body.monday).toEqual({ available: true });
    expect(body.connections).toMatchObject([
      { provider: "monday", externalId: MON_ACCOUNT.id, auth: "oauth", status: "active" },
    ]);
    expect(raw).not.toContain(MON_TOKEN);
    expect(raw).not.toContain("mon-refresh-1");
  });

  it("says monday isn't available, and 503s, without its app or its signing secret", async () => {
    const { integrations: { monday: _monday, ...integrations } = {}, ...options } = fromEnv();
    const without = createApp({ ...options, integrations });
    const { project, cookie, headers } = await setup();
    const res = await without.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    expect(((await res.json()) as { monday: unknown }).monday).toEqual({ available: false });
    const install = await without.request("/api/integrations/monday/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(install.status).toBe(503);
    const event = await without.request("/webhooks/monday/c/p", { method: "POST", headers: JSON_HEADERS, body: "{}" });
    expect(event.status).toBe(503);

    vi.stubEnv("MONDAY_SIGNING_SECRET", "");
    vi.resetModules();
    const { fromEnv: fresh } = await import("../src/from-env.ts");
    expect(fresh().integrations?.monday).toBeUndefined();
    vi.unstubAllEnvs();
  });
});

describe("connecting monday.com", () => {
  it("builds monday's OAuth 2.1 authorize URL with its scopes, PKCE and a signed state, for admins only", async () => {
    const { me, project, cookie } = await setup();
    const url = await authorizeUrl(cookie, project.id);
    expect(url.origin + url.pathname).toBe("https://auth.monday.com/oauth2/authorize");
    expect(url.searchParams.get("client_id")).toBe(testEnv.MONDAY_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.searchParams.get("scope")).toBe(
      "me:read account:read boards:read boards:write updates:write webhooks:read webhooks:write",
    );
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.toString()).not.toContain(testEnv.MONDAY_CLIENT_SECRET);
    const stateToken = url.searchParams.get("state")!;
    const state = JSON.parse(verify(stateToken, testEnv.AUTH_SECRET!)!) as unknown;
    expect(state).toMatchObject({ uid: me.id, teamId: project.teamId, projectId: project.id, provider: "monday" });
    const { verifier } = await mondayPkce(testEnv.AUTH_SECRET!, stateToken);
    expect(url.searchParams.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(url.toString()).not.toContain(verifier);

    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code with the verifier, seals both tokens, and stores the account as a connection", async () => {
    const mon = fakeMonday();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    const res = await callback(cookie, { code: "good-code", state, status: "success", region: "use1" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?monday=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "monday",
      externalId: MON_ACCOUNT.id,
      label: "Fabrikam",
      auth: "oauth",
      status: "active",
    });
    expect(String(conn?.credentials)).not.toContain("mon-access");
    expect(await openStoredTokens<OAuthTokenSet>(KEY, conn!)).toMatchObject({
      accessToken: "mon-access-2",
      refreshToken: "mon-refresh-2",
    });

    expect(mon.calls[0]).toMatchObject({
      kind: "token",
      body: {
        grant_type: "authorization_code",
        code: "good-code",
        code_verifier: (await mondayPkce(testEnv.AUTH_SECRET!, state)).verifier,
        redirect_uri: CALLBACK,
        client_id: testEnv.MONDAY_CLIENT_ID,
        client_secret: testEnv.MONDAY_CLIENT_SECRET,
      },
    });
    // Who signed in, with the pinned API version.
    expect(mon.calls[1]?.headers.get("api-version")).toBe("2026-10");
  });

  it("reconnects a connection that needs it, keeping its destination", async () => {
    fakeMonday();
    const { me, project, cookie } = await setup();
    const old = await makeMondayConnection(me.id, { accessToken: "mon-revoked" });
    await makeMondayDestination(project.id, old);
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    const rows = await stored.connections(project.teamId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, status: "active" });
    expect((await openStoredTokens<OAuthTokenSet>(KEY, rows[0]!)).accessToken).toBe("mon-access-2");
    expect(await stored.destinations()).toHaveLength(1);
  });

  it("makes a syncing destination's webhook again on reconnect when monday has lost it, and keeps one it still has", async () => {
    const mon = fakeMonday();
    const { me, project, cookie, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    expect((await put(headers, project.id, conn.id, input)).status).toBe(200);
    const [first] = [...mon.hooks.keys()];

    // Still there: reconnecting keeps it.
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    // The check runs in the background: give it time to (not) act.
    await vi.waitFor(() =>
      expect(mon.calls.some((c) => (c.body as { query?: string }).query?.includes("webhooks(board_id"))).toBe(true),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect([...mon.hooks.keys()]).toEqual([first]);

    // The app was uninstalled, and its webhooks went with it.
    mon.hooks.clear();
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await vi.waitFor(() => expect(mon.hooks.size).toBe(1));
    const [made] = [...mon.hooks.values()];
    expect(made).toMatchObject({
      url: `${testEnv.PUBLIC_API_URL}/webhooks/monday/${conn.id}/${project.id}`,
      config: { columnId: "status" },
    });
    await vi.waitFor(async () => {
      const [dest] = await stored.destinations();
      expect(dest?.config).toMatchObject({ webhook: { id: made!.id } });
    });
  });

  it("goes back to Settings saying how it ended", async () => {
    const { project, cookie } = await setup();
    const back = async (params: Record<string, string>) => {
      const res = await callback(cookie, { ...params, state: await stateFor(cookie, project.id) });
      return new URL(res.headers.get("location")!).searchParams.get("monday");
    };
    fakeMonday();
    expect(await back({ error: "access_denied", error_description: "The user denied the request" })).toBe("cancelled");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await back({ code: "bad-code" })).toBe("error");
    expect(await back({})).toBe("error");
    error.mockRestore();
    expect(await stored.connections(project.teamId)).toEqual([]);
  });

  it("400s a forged state, another person's, and one signed for Asana", async () => {
    fakeMonday();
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

describe("refreshing monday.com tokens", () => {
  it("refreshes an expired access token once, stores the rotated pair, and uses it", async () => {
    const mon = fakeMonday();
    mon.state.access = "mon-access-0";
    const { me, headers } = await setup();
    const conn = await makeMondayConnection(me.id, { accessToken: "mon-access-0", expiresAt: Date.now() - 1000 });
    const res = await app.request(`/api/integrations/connections/${conn.id}/monday-boards`, { headers });
    expect(res.status).toBe(200);
    expect(mon.refreshes()).toHaveLength(1);
    expect(mon.refreshes()[0]?.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "mon-refresh-1" });
    const now = (await getStore().integrations.getConnection(conn.id))!;
    expect(await openStoredTokens<OAuthTokenSet>(KEY, now)).toMatchObject({
      accessToken: "mon-access-2",
      refreshToken: "mon-refresh-2",
    });

    await app.request(`/api/integrations/connections/${conn.id}/monday-boards`, { headers });
    expect(mon.refreshes()).toHaveLength(1);
  });

  it("marks the connection when the refresh token is refused, and answers 409", async () => {
    fakeMonday({ deadGrant: true });
    const { me, headers } = await setup();
    const conn = await makeMondayConnection(me.id, { expiresAt: Date.now() - 1000 });
    const res = await app.request(`/api/integrations/connections/${conn.id}/monday-boards`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("Monday.com pickers", () => {
  it("lists boards without subitem boards, and a board's groups and status columns with their labels", async () => {
    fakeMonday();
    const { me, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    const get = async (path: string) => {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await get("monday-boards")).toEqual([
      { id: "4001", name: "Bugs" },
      { id: "4002", name: "Roadmap" },
    ]);
    expect(await get("monday-boards/4001")).toEqual({
      id: "4001",
      name: "Bugs",
      groups: [
        { id: "topics", name: "New" },
        { id: "group_ideas", name: "Ideas" },
      ],
      statusColumns: [
        {
          id: "status",
          name: "Status",
          labels: [
            { id: 0, name: "Working on it", color: "working_orange", isDone: false },
            { id: 1, name: "Done", color: "done_green", isDone: true },
            { id: 2, name: "Stuck", color: "stuck_red", isDone: false },
          ],
        },
      ],
    });
    expect((await app.request(`/api/integrations/connections/${conn.id}/monday-boards/4999`, { headers })).status).toBe(
      404,
    );
  });

  it("404s a board id that isn't one of monday's, without calling monday", async () => {
    const mon = fakeMonday();
    const { me, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    for (const bad of ["..", "4001%2F..", "4001%20or%201", "bugs"]) {
      const res = await app.request(`/api/integrations/connections/${conn.id}/monday-boards/${bad}`, { headers });
      expect(res.status, bad).toBe(404);
    }
    expect(mon.calls).toEqual([]);
  });

  it("marks the connection when monday rejects its token, never answering 401", async () => {
    fakeMonday({ rejectAll: true });
    const { me, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/monday-boards`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("is for the Team's admins", async () => {
    fakeMonday();
    const { me, project } = await setup();
    const conn = await makeMondayConnection(me.id);
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    const res = await app.request(`/api/integrations/connections/${conn.id}/monday-boards`, {
      headers: { cookie: await authCookie(member.id) },
    });
    expect(res.status).toBe(403);
  });
});

const input = {
  boardId: "4001",
  groupId: "topics",
  featureGroupId: "group_ideas",
  status: { columnId: "status", doneLabelId: 1, openLabelId: 0 },
};

function put(headers: Record<string, string>, projectId: string, connectionId: string, config: unknown) {
  return app.request(`/api/projects/${projectId}/destinations/monday`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ connectionId, config }),
  });
}

describe("saving a monday.com destination", () => {
  it("names the picks, and adds a status webhook on the board after monday's challenge", async () => {
    const mon = fakeMonday();
    const { me, project, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    const saved = (await res.json()) as { config: Record<string, unknown> };
    const [hook] = [...mon.hooks.values()];
    expect(saved.config).toEqual({
      account: { id: "9001", name: "Fabrikam", slug: "fabrikam" },
      board: { id: "4001", name: "Bugs" },
      group: { id: "topics", name: "New" },
      featureGroup: { id: "group_ideas", name: "Ideas" },
      status: {
        column: { id: "status", name: "Status" },
        done: { id: 1, name: "Done" },
        open: { id: 0, name: "Working on it" },
      },
      webhook: { id: hook!.id },
    });
    expect(hook).toMatchObject({
      boardId: "4001",
      url: `${testEnv.PUBLIC_API_URL}/webhooks/monday/${conn.id}/${project.id}`,
      event: "change_status_column_value",
      config: { columnId: "status", columnValue: { $any$: true } },
    });
  });

  it("keeps the webhook on a save for the same board and column, and swaps it when monday lost it", async () => {
    const mon = fakeMonday();
    const { me, project, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const [first] = [...mon.hooks.keys()];
    await put(headers, project.id, conn.id, { ...input, featureGroupId: undefined });
    expect([...mon.hooks.keys()]).toEqual([first]);
    mon.hooks.delete(first!);
    await put(headers, project.id, conn.id, input);
    expect(mon.hooks.size).toBe(1);
    expect([...mon.hooks.keys()]).not.toEqual([first]);
  });

  it("adds no webhook without a status column, and removes it when sync is turned off, the destination removed, or the project deleted", async () => {
    const mon = fakeMonday();
    const { me, project, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    const bare = (await (await put(headers, project.id, conn.id, { boardId: "4001" })).json()) as { config: object };
    expect(bare.config).not.toHaveProperty("webhook");
    expect(bare.config).not.toHaveProperty("group");
    expect(mon.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect(mon.hooks.size).toBe(1);
    const off = (await (await put(headers, project.id, conn.id, { ...input, syncStatus: false })).json()) as {
      config: object;
    };
    expect(off.config).not.toHaveProperty("webhook");
    expect(mon.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect(
      (await app.request(`/api/projects/${project.id}/destinations/monday`, { method: "DELETE", headers })).status,
    ).toBe(200);
    expect(mon.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect((await app.request(`/api/projects/${project.id}`, { method: "DELETE", headers })).status).toBe(200);
    expect(mon.hooks.size).toBe(0);
  });

  it("removes the connection's webhooks, in every project, when it is disconnected", async () => {
    const mon = fakeMonday();
    const { me, project, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, input);
    mon.hooks.set("8999", {
      id: "8999",
      boardId: "4001",
      url: "https://elsewhere.example/hook",
      event: "change_status_column_value",
      config: {},
    });
    expect(mon.hooks.size).toBe(3);
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect([...mon.hooks.keys()]).toEqual(["8999"]);
  });

  it("still removes the other webhooks on disconnect when monday won't delete one", async () => {
    const mon = fakeMonday();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, input);
    const [stuck, rest] = [...mon.hooks.keys()];
    mon.failDeletes.add(stuck!);
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect([...mon.hooks.keys()]).toEqual([stuck]);
    expect(mon.hooks.has(rest!)).toBe(false);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(`could not remove monday.com webhook ${stuck}`),
      expect.any(String),
    );
    error.mockRestore();
  });

  it("still saves when monday won't add the webhook, without one", async () => {
    fakeMonday({ failWebhooks: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: object }).config).not.toHaveProperty("webhook");
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("would not add the webhook"),
      expect.stringContaining("verify the webhook URL"),
    );
    error.mockRestore();
  });

  it("422s a board out of reach, groups not on it, a column it hasn't, and labels the column hasn't", async () => {
    fakeMonday();
    const { me, project, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    const status = async (config: object) => (await put(headers, project.id, conn.id, config)).status;
    expect(await status({ ...input, boardId: "4999" })).toBe(422);
    expect(await status({ ...input, groupId: "group_gone" })).toBe(422);
    expect(await status({ ...input, status: { columnId: "status_9", doneLabelId: 1 } })).toBe(422);
    expect(await status({ ...input, status: { columnId: "status", doneLabelId: 9 } })).toBe(422);
    expect(await status({ ...input, status: { columnId: "status", doneLabelId: 1, openLabelId: 1 } })).toBe(422);
    expect(await status({ ...input, boardId: "not-a-board" })).toBe(400);
    expect(await stored.destinations()).toEqual([]);
  });

  it("422s when the token now speaks for another Monday.com account than the connection's", async () => {
    fakeMonday();
    const { me, project, headers } = await setup();
    const conn = await makeMondayConnection(me.id, {}, "1234");
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(422);
    expect(await stored.destinations()).toEqual([]);
  });

  it("removes the webhook it just made when the destination can't be saved", async () => {
    const mon = fakeMonday();
    const { me, project, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    const failing = vi
      .spyOn(getStore().integrations, "saveDestination")
      .mockRejectedValueOnce(new Error("database went away"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(500);
    expect(mon.calls.some((c) => (c.body as { query?: string }).query?.includes("create_webhook"))).toBe(true);
    expect(mon.calls.some((c) => (c.body as { query?: string }).query?.includes("delete_webhook"))).toBe(true);
    expect(mon.hooks.size).toBe(0);
    failing.mockRestore();
    error.mockRestore();
  });

  it("marks the connection when its token is rejected on save", async () => {
    fakeMonday({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Monday.com rejected the connection. Connect Monday.com again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("delivering to monday.com", () => {
  it("files a report from /ingest as an item in its group, the report as its update and the screenshot uploaded there", async () => {
    const mon = fakeMonday();
    const { me, project } = await setup();
    const conn = await makeMondayConnection(me.id);
    await makeMondayDestination(project.id, conn);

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
      provider: "monday",
      externalId: "5001",
      externalUrl: "https://fabrikam.monday.com/boards/4001/pulses/5001",
    });
    expect(mon.created()[0]).toMatchObject({
      board: "4001",
      group: "topics",
      name: "Invoice total is wrong",
      values: JSON.stringify({ status: { index: 0 } }),
    });
    const item = mon.items.get("5001")!;
    expect(item.status).toBe(0);
    const [update] = item.updates;
    expect(update?.files).toEqual(["screenshot.png"]);
    expect(update?.body).toContain("<strong>Screenshot:</strong> attached below");
    expect(update?.body).toContain("TypeError: total is undefined");
    expect(update?.body).not.toContain("/f/");
  });

  it("puts a feature request in the feature group", async () => {
    const mon = fakeMonday();
    const { me, project } = await setup();
    const conn = await makeMondayConnection(me.id);
    await makeMondayDestination(project.id, conn, { config: { featureGroup: { id: "group_ideas", name: "Ideas" } } });
    await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null, kind: "feature" })).id);
    expect(mon.items.get("5001")?.groupId).toBe("group_ideas");
  });

  it("links a screenshot monday won't take in a reply, and still files the item", async () => {
    const mon = fakeMonday({ failUploads: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project } = await setup();
    const conn = await makeMondayConnection(me.id);
    await makeMondayDestination(project.id, conn);
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id)).id);
    expect(delivery?.status).toBe("sent");
    const [first, reply] = mon.items.get("5001")!.updates;
    expect(reply).toMatchObject({ parentId: first!.id });
    expect(reply?.body).toContain(">Screenshot</a>");
    error.mockRestore();
  });

  it("refreshes an expired token before filing", async () => {
    const mon = fakeMonday();
    mon.state.access = "mon-access-0";
    const { me, project } = await setup();
    const conn = await makeMondayConnection(me.id, { accessToken: "mon-access-0", expiresAt: Date.now() - 1000 });
    await makeMondayDestination(project.id, conn);
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(delivery?.status).toBe("sent");
    expect(mon.refreshes()).toHaveLength(1);
  });

  it("marks a connection whose token is revoked, and stops calling until it is reconnected", async () => {
    const mon = fakeMonday({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeMondayConnection(me.id);
    await makeMondayDestination(project.id, conn);

    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Monday.com rejected the token. Connect Monday.com again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

    const callsBefore = mon.calls.length;
    const [skipped] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(skipped?.status).toBe("failed");
    expect(mon.calls).toHaveLength(callsBefore);
  });

  it("marks a connection whose refresh token is refused", async () => {
    fakeMonday({ deadGrant: true });
    const { me, project } = await setup();
    const conn = await makeMondayConnection(me.id, { expiresAt: Date.now() - 1000 });
    await makeMondayDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed?.status).toBe("failed");
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("sends a test report through the saved destination and links its item", async () => {
    const mon = fakeMonday();
    const { me, project, headers } = await setup();
    const conn = await makeMondayConnection(me.id);
    await makeMondayDestination(project.id, conn);
    const res = await app.request(`/api/projects/${project.id}/destinations/monday/test`, { method: "POST", headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      externalId: "5001",
      url: "https://fabrikam.monday.com/boards/4001/pulses/5001",
    });
    expect(mon.created()[0]?.name).toBe("Test report from Tellfix");
  });
});

/** A report already filed as a monday item, through a destination saved
 *  with sync on (so it has its webhook, made through the challenge). */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const mon = fakeMonday();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  const headers = { cookie, ...JSON_HEADERS };
  const conn = await makeMondayConnection(me.id);
  await put(headers, project.id, conn.id, {
    ...input,
    ...(opts.syncStatus !== undefined && { syncStatus: opts.syncStatus }),
  });
  const issue = await makeIssue(project.id, { screenshotKey: null });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  const item = mon.items.get(delivery!.externalId!)!;
  const url = `${testEnv.PUBLIC_API_URL}/webhooks/monday/${conn.id}/${project.id}`;
  return { mon, me, conn, project, issue, item, cookie, headers, url };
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

const pushToMonday = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
  pushStatusEverywhere(testDeps, before, issue);

describe("Tellfix to monday.com", () => {
  it("sets the done label when the report is resolved, and the open label when it is reopened", async () => {
    const { mon, issue, item, cookie } = await filed();
    expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(mon.statusChanges()).toHaveLength(1));
    expect(mon.statusChanges()[0]).toEqual({ item: item.id, values: { status: { index: 1 } } });

    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(mon.statusChanges()).toHaveLength(2));
    expect(mon.statusChanges()[1]?.values).toEqual({ status: { index: 0 } });
  });

  it("clears the status of a reopened report's item when no open label is picked", async () => {
    const { mon, issue, item, conn, project } = await filed();
    await makeMondayDestination(project.id, conn, {
      config: { status: { column: { id: "status", name: "Status" }, done: { id: 1, name: "Done" } } },
    });
    item.status = 1;
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await getStore().triage.apply([issue.id], { status: "open" }, null);
    await pushToMonday("resolved", (await getStore().issues.get(issue.id))!);
    expect(mon.statusChanges()).toEqual([{ item: item.id, values: { status: null } }]);
  });

  it("leaves an item already on that side as it is", async () => {
    const { mon, issue, item } = await filed();
    item.status = 1;
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToMonday("new", (await getStore().issues.get(issue.id))!);
    expect(mon.statusChanges()).toEqual([]);
  });

  it("does nothing within a side, or with sync off", async () => {
    const { mon, issue } = await filed();
    const row = (await getStore().issues.get(issue.id))!;
    await pushToMonday("new", { ...row, status: "in_progress" });
    await pushToMonday("resolved", { ...row, status: "closed" });
    expect(mon.statusChanges()).toEqual([]);

    vi.unstubAllGlobals();
    const off = await filed({ syncStatus: false });
    await pushToMonday("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.mon.statusChanges()).toEqual([]);
  });

  it("marks the connection when monday rejects the token, and logs without throwing", async () => {
    const { conn, issue } = await filed();
    vi.unstubAllGlobals();
    fakeMonday({ rejectAll: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToMonday("new", (await getStore().issues.get(issue.id))!);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Not Authenticated"));
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    error.mockRestore();
  });
});

describe("Monday.com to Tellfix", () => {
  it("echoes the challenge only for one of its connections", async () => {
    const { url, project } = await filed();
    const res = await sendMondayEvent(url, { challenge: "abc123" }, null);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ challenge: "abc123" });
    const stranger = await sendMondayEvent(
      `${testEnv.PUBLIC_API_URL}/webhooks/monday/no-such-connection/${project.id}`,
      { challenge: "abc123" },
      null,
    );
    expect(stranger.status).toBe(404);
  });

  it("resolves the report when its item gets the done label, and reopens it when it gets another", async () => {
    const { issue, item, url } = await filed();
    item.status = 1;
    const res = await sendMondayEvent(url, statusChanged(item.id, DONE));
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect(await getStore().triage.listEvents(issue.id)).toMatchObject([
      { kind: "status", from: "new", to: "resolved", actorId: null },
    ]);

    item.status = 2;
    await sendMondayEvent(url, statusChanged(item.id, { index: 2, text: "Stuck" }));
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
  });

  it("finds the item by its id after the account's subdomain changed", async () => {
    const { issue, item, url, project, conn } = await filed();
    // The account was renamed, and the destination saved since with the new slug.
    await makeMondayDestination(project.id, conn, { config: { account: { ...MON_ACCOUNT, slug: "fabrikam-inc" } } });
    item.status = 1;
    expect((await sendMondayEvent(url, statusChanged(item.id, DONE))).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
  });

  it("keeps syncing both ways while the destination is paused", async () => {
    const { mon, issue, item, url, project, conn, cookie } = await filed();
    const [dest] = await stored.destinations();
    const paused = await getStore().integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "monday",
      config: dest!.config as never,
      enabled: false,
    });
    expect(paused.id).toBe(dest!.id);
    item.status = 1;
    await sendMondayEvent(url, statusChanged(item.id, DONE));
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() =>
      expect(mon.statusChanges().at(-1)).toEqual({ item: item.id, values: { status: { index: 0 } } }),
    );
  });

  it("emails the reporter once when an item set to done resolves their report, as a dashboard Resolve does", async () => {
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
    const mon = fakeMonday();
    const { me, project, headers } = await setup();
    await getStore().projects.update(project.id, { sendResolutionEmail: true });
    const conn = await makeMondayConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const issue = await makeIssue(project.id, {
      screenshotKey: null,
      metadata: { ...REPORT_METADATA, identity: { id: "7", email: "reporter@example.com" } },
    });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const item = mon.items.get(delivery!.externalId!)!;
    const url = `${testEnv.PUBLIC_API_URL}/webhooks/monday/${conn.id}/${project.id}`;

    item.status = 1;
    expect((await sendMondayEvent(url, statusChanged(item.id, DONE), undefined, withMail)).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await vi.waitFor(() => expect(sent.map((m) => m.to)).toEqual(["reporter@example.com"]));
    await vi.waitFor(async () => expect((await getStore().issues.get(issue.id))?.resolutionEmailSentAt).toBeTruthy());

    // Moved off done and back in monday: no second email.
    item.status = 2;
    await sendMondayEvent(url, statusChanged(item.id, { index: 2, text: "Stuck" }), undefined, withMail);
    expect((await statusOf(issue.id)).status).toBe("open");
    item.status = 1;
    await sendMondayEvent(url, statusChanged(item.id, DONE), undefined, withMail);
    expect((await statusOf(issue.id)).status).toBe("resolved");
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toHaveLength(1);
  });

  it("goes by the item's status now, so a late or repeated event changes nothing", async () => {
    const { issue, item, url } = await filed();
    // The event says Done, but the item has moved on since.
    await sendMondayEvent(url, statusChanged(item.id, DONE));
    await sendMondayEvent(url, statusChanged(item.id, DONE));
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("doesn't bounce Tellfix's own change back", async () => {
    const { mon, issue, item, cookie, url } = await filed();
    await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" });
    await vi.waitFor(() => expect(mon.statusChanges()).toHaveLength(1));
    await sendMondayEvent(url, statusChanged(item.id, DONE));
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
    expect(mon.statusChanges()).toHaveLength(1);
  });

  it("refuses an event without a JWT signed with the signing secret for its address, or an expired one", async () => {
    const { issue, item, url } = await filed();
    item.status = 1;
    expect((await sendMondayEvent(url, statusChanged(item.id, DONE), null)).status).toBe(401);
    expect(
      (await sendMondayEvent(url, statusChanged(item.id, DONE), mondayJwt({ aud: url }, "another-secret"))).status,
    ).toBe(401);
    expect(
      (
        await sendMondayEvent(
          url,
          statusChanged(item.id, DONE),
          mondayJwt({ exp: Math.floor(Date.now() / 1000) - 3600 }),
        )
      ).status,
    ).toBe(401);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("ignores another account's token, one naming no account, another board or column, items Tellfix didn't file, and other events", async () => {
    const { issue, item, url } = await filed();
    item.status = 1;
    const ignored = async (body: object, jwt = mondayJwt({ aud: url })) => {
      const res = await sendMondayEvent(url, body, jwt);
      expect(res.status).toBe(200);
    };
    await ignored(statusChanged(item.id, DONE), mondayJwt({ aud: url, accountId: 1234 }));
    await ignored(statusChanged(item.id, DONE), mondayJwt({ aud: url, accountId: undefined }));
    await ignored(statusChanged(item.id, DONE, { boardId: "4002" }));
    await ignored(statusChanged(item.id, DONE, { columnId: "status_1" }));
    await ignored(statusChanged("5999", DONE));
    await ignored({ event: { type: "create_pulse", boardId: 4001, pulseId: Number(item.id) } });
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("ignores events once the destination has gone, or sync is off", async () => {
    const { issue, item, url, project, conn } = await filed();
    item.status = 1;
    await makeMondayDestination(project.id, conn, { config: { syncStatus: false } });
    expect((await sendMondayEvent(url, statusChanged(item.id, DONE))).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
    await getStore().integrations.deleteDestination(project.id, "monday");
    expect((await sendMondayEvent(url, statusChanged(item.id, DONE))).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("answers 200 for an item it can no longer read, so monday doesn't retry", async () => {
    const { issue, item, url } = await filed();
    item.status = 1;
    item.gone = true;
    expect((await sendMondayEvent(url, statusChanged(item.id, DONE))).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("marks the connection, and answers 200, when the token has been revoked", async () => {
    const { conn, issue, item, url } = await filed();
    vi.unstubAllGlobals();
    fakeMonday({ rejectAll: true });
    const res = await sendMondayEvent(url, statusChanged(item.id, DONE));
    expect(res.status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });
});
