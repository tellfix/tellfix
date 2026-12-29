import { createHash, createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { openStoredTokens, type OAuthTokenSet } from "../src/integrations/oauth-tokens.ts";
import { pushStatusEverywhere } from "../src/integrations/syncs.ts";
import { trelloAccess, trelloPkce } from "../src/integrations/trello.ts";
import { pollTrelloPrivacy } from "../src/integrations/trello-privacy.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeIssue,
  makeLinearConnection,
  makeLinearDestination,
  makeProject,
  makeTrelloConnection,
  makeTrelloDestination,
  makeUser,
  settled,
} from "./helpers.ts";
import { fakeLinear, sendLinearEvent } from "./linear-fake.ts";
import { TR_MEMBER, TR_TOKEN, cardArchived, cardMoved, fakeTrello, sendTrelloEvent } from "./trello-fake.ts";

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
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/trello/callback`;

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string) {
  return app.request("/api/integrations/trello/install", {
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
  return app.request(`/api/integrations/trello/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

describe("Trello availability", () => {
  it("reports Trello as available, and a connection without its tokens", async () => {
    const { me, project, cookie } = await setup();
    await makeTrelloConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { trello: unknown; connections: unknown[] };
    expect(body.trello).toEqual({ available: true });
    expect(body.connections).toMatchObject([
      { provider: "trello", externalId: TR_MEMBER.id, auth: "oauth", status: "active" },
    ]);
    expect(raw).not.toContain(TR_TOKEN);
    expect(raw).not.toContain("tr-refresh-1");
  });

  it("says Trello isn't available, and 503s, on a deployment without a Trello client", async () => {
    const { integrations: { trello: _trello, ...integrations } = {}, ...options } = fromEnv();
    const without = createApp({ ...options, integrations });
    const { project, cookie, headers } = await setup();
    const res = await without.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    expect(((await res.json()) as { trello: unknown }).trello).toEqual({ available: false });
    const install = await without.request("/api/integrations/trello/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(install.status).toBe(503);
  });
});

describe("Trello member privacy", () => {
  const privacy = { pluginId: "ab".repeat(12), secret: "test-privacy-secret" };
  const deps = {
    ...testDeps,
    integrations: { ...testDeps.integrations, trello: { ...testDeps.integrations.trello!, privacy } },
  };

  it("applies the privacy feed across teams, preserving credentials and unrelated connections on replay", async () => {
    const { me, project } = await setup();
    const removed = await makeTrelloConnection(me.id, {}, "deleted");
    await makeTrelloDestination(project.id, removed);
    const other = await makeTrelloConnection((await makeUser()).id, {}, "deleted");
    const renamed = await makeTrelloConnection(me.id, {}, "renamed");
    const unchanged = await makeTrelloConnection(me.id, {}, "unchanged");
    const store = getStore().integrations;
    await store.setConnectionStatus(renamed.id, "needs_reauth");
    const date = new Date().toISOString();
    const request = vi.fn(async () =>
      Response.json([
        { id: "renamed", event: "accountUpdated", date },
        { id: "deleted", event: "accountDeleted", date },
        { id: "unchanged", event: "tokenExpired", date },
      ]),
    );
    vi.stubGlobal("fetch", request);
    await pollTrelloPrivacy(testDeps);
    expect(request).not.toHaveBeenCalled();
    await pollTrelloPrivacy(deps);
    await pollTrelloPrivacy(deps);
    expect(request).toHaveBeenCalledWith(
      new URL(
        `https://api.trello.com/1/plugins/${privacy.pluginId}/compliance/memberPrivacy?secret=test-privacy-secret&limit=1000`,
      ),
      expect.objectContaining({ redirect: "error" }),
    );
    expect(await store.getConnection(removed.id)).toBeNull();
    expect(await store.getConnection(other.id)).toBeNull();
    expect(await store.listDestinations(project.id)).toEqual([]);
    expect(await store.getConnection(renamed.id)).toEqual({
      ...renamed,
      label: "Trello member",
      status: "needs_reauth",
    });
    expect(await store.getConnection(unchanged.id)).toEqual(unchanged);
  });

  it("does not apply partial or malformed notices", async () => {
    const { me } = await setup();
    const conn = await makeTrelloConnection(me.id, {}, "deleted");
    vi.stubGlobal("fetch", async () => Response.json([{ id: "deleted", event: "accountDeleted" }]));
    await expect(pollTrelloPrivacy(deps)).rejects.toThrow();
    expect(await getStore().integrations.getConnection(conn.id)).toEqual(conn);
  });
});

describe("connecting Trello", () => {
  it("builds Atlassian's authorize URL with the Trello scopes, PKCE and a signed state, for admins only", async () => {
    const { me, project, cookie } = await setup();
    const url = await authorizeUrl(cookie, project.id);
    expect(url.origin + url.pathname).toBe("https://auth.atlassian.com/authorize");
    expect(url.searchParams.get("client_id")).toBe(testEnv.TRELLO_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.searchParams.get("scope")).toBe(
      "read:board:trello write:board:trello read:member:trello offline_access",
    );
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.toString()).not.toContain(testEnv.TRELLO_CLIENT_SECRET);
    const stateToken = url.searchParams.get("state")!;
    const state = JSON.parse(verify(stateToken, testEnv.AUTH_SECRET!)!) as unknown;
    expect(state).toMatchObject({ uid: me.id, teamId: project.teamId, projectId: project.id, provider: "trello" });
    // The challenge is the one for the verifier only this backend can make from the state.
    const { verifier } = await trelloPkce(testEnv.AUTH_SECRET!, stateToken);
    expect(url.searchParams.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(url.toString()).not.toContain(verifier);

    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code with the verifier, seals both tokens, and stores the member as a connection", async () => {
    const tr = fakeTrello();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    const res = await callback(cookie, { code: "good-code", state });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?trello=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "trello",
      externalId: TR_MEMBER.id,
      label: "Ada Lovelace",
      auth: "oauth",
      status: "active",
    });
    expect(String(conn?.credentials)).not.toContain("tr-access");
    const tokens = await openStoredTokens<OAuthTokenSet>(KEY, conn!);
    expect(tokens).toMatchObject({ accessToken: "tr-access-2", refreshToken: "tr-refresh-2" });
    expect(tokens.expiresAt).toBeGreaterThan(Date.now() + 3_500_000);

    expect(tr.calls[0]).toMatchObject({
      host: "auth.atlassian.com",
      path: "/oauth/token",
      body: {
        grant_type: "authorization_code",
        code: "good-code",
        code_verifier: (await trelloPkce(testEnv.AUTH_SECRET!, state)).verifier,
        redirect_uri: CALLBACK,
        client_id: testEnv.TRELLO_CLIENT_ID,
        client_secret: testEnv.TRELLO_CLIENT_SECRET,
      },
    });
  });

  it("reconnects a connection that needs it, keeping its destination", async () => {
    fakeTrello();
    const { me, project, cookie } = await setup();
    const old = await makeTrelloConnection(me.id, { accessToken: "tr-revoked" });
    await makeTrelloDestination(project.id, old);
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    const rows = await stored.connections(project.teamId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, status: "active" });
    expect((await openStoredTokens<OAuthTokenSet>(KEY, rows[0]!)).accessToken).toBe("tr-access-2");
    expect(await stored.destinations()).toHaveLength(1);
  });

  it("goes back to Settings saying how it ended", async () => {
    const { project, cookie } = await setup();
    const back = async (params: Record<string, string>) => {
      const res = await callback(cookie, { ...params, state: await stateFor(cookie, project.id) });
      return new URL(res.headers.get("location")!).searchParams.get("trello");
    };
    fakeTrello();
    expect(await back({ error: "access_denied" })).toBe("cancelled");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await back({ code: "bad-code" })).toBe("error");
    expect(await back({})).toBe("error");
    error.mockRestore();
    expect(await stored.connections(project.teamId)).toEqual([]);
  });

  it("400s a forged state, another person's, and one signed for ClickUp", async () => {
    fakeTrello();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    expect((await callback(cookie, { code: "good-code", state: `${state}x` })).status).toBe(400);
    expect((await callback(await authCookie((await makeUser()).id), { code: "good-code", state })).status).toBe(400);
    const clickup = await app.request("/api/integrations/clickup/install", {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ projectId: project.id }),
    });
    const clickupState = new URL(((await clickup.json()) as { url: string }).url).searchParams.get("state")!;
    expect((await callback(cookie, { code: "good-code", state: clickupState })).status).toBe(400);
  });
});

describe("refreshing Trello tokens", () => {
  it("refreshes an expired access token once, stores the new pair, and uses it", async () => {
    const tr = fakeTrello();
    tr.state.access = "tr-access-0";
    const { me, headers } = await setup();
    const conn = await makeTrelloConnection(me.id, { accessToken: "tr-access-0", expiresAt: Date.now() - 1000 });
    const res = await app.request(`/api/integrations/connections/${conn.id}/trello-boards`, { headers });
    expect(res.status).toBe(200);
    expect(tr.refreshes()).toHaveLength(1);
    expect(tr.refreshes()[0]?.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "tr-refresh-1" });
    const now = (await getStore().integrations.getConnection(conn.id))!;
    expect(await openStoredTokens<OAuthTokenSet>(KEY, now)).toMatchObject({
      accessToken: "tr-access-2",
      refreshToken: "tr-refresh-2",
    });
    expect(now.status).toBe("active");

    // Fresh now: no second refresh.
    await app.request(`/api/integrations/connections/${conn.id}/trello-boards`, { headers });
    expect(tr.refreshes()).toHaveLength(1);
  });

  it("refreshes once for calls made together, as the refresh token works only once", async () => {
    const tr = fakeTrello();
    const { me } = await setup();
    const conn = await makeTrelloConnection(me.id, { expiresAt: Date.now() - 1000 });
    const store = getStore().integrations;
    const [a, b] = await Promise.all([
      trelloAccess(testDeps.integrations.trello!, store, { ...conn }).then((a) => a.token),
      trelloAccess(testDeps.integrations.trello!, store, { ...conn }).then((a) => a.token),
    ]);
    expect(a).toBe("tr-access-2");
    expect(b).toBe("tr-access-2");
    expect(tr.refreshes()).toHaveLength(1);
  });

  it("uses another refresh's token when its own lost the race", async () => {
    const tr = fakeTrello();
    const { me } = await setup();
    const stale = await makeTrelloConnection(me.id, { expiresAt: Date.now() - 1000 });
    const store = getStore().integrations;
    // Another process refreshed first and stored its pair; this record still holds the old one.
    await trelloAccess(testDeps.integrations.trello!, store, { ...stale }).then((a) => a.token);
    expect(await trelloAccess(testDeps.integrations.trello!, store, { ...stale }).then((a) => a.token)).toBe(
      "tr-access-2",
    );
    expect((await getStore().integrations.getConnection(stale.id))?.status).toBe("active");
    expect(tr.refreshes()).toHaveLength(2);
  });

  it("marks the connection when the refresh token is refused, and answers 409", async () => {
    fakeTrello({ deadGrant: true });
    const { me, headers } = await setup();
    const conn = await makeTrelloConnection(me.id, { expiresAt: Date.now() - 1000 });
    const res = await app.request(`/api/integrations/connections/${conn.id}/trello-boards`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("Trello pickers", () => {
  it("lists open boards, a board's lists in order, and its labels", async () => {
    fakeTrello();
    const { me, headers } = await setup();
    const conn = await makeTrelloConnection(me.id);
    const get = async (path: string) => {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await get("trello-boards")).toEqual([{ id: "b-product", name: "Product" }]);
    expect(await get("trello-boards/b-product/lists")).toEqual([
      { id: "l-todo", name: "To do" },
      { id: "l-doing", name: "Doing" },
      { id: "l-done", name: "Done" },
    ]);
    expect(await get("trello-boards/b-product/labels")).toEqual([
      { id: "lb-bug", name: "bug", color: "red" },
      { id: "lb-ux", name: "ux", color: "blue" },
    ]);
  });

  it("marks the connection when Trello rejects its token, never answering 401", async () => {
    fakeTrello({ rejectAll: true });
    const { me, headers } = await setup();
    const conn = await makeTrelloConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/trello-boards`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("404s a board id that could step out of its API path, without calling Trello", async () => {
    const tr = fakeTrello();
    const { me, headers } = await setup();
    const conn = await makeTrelloConnection(me.id);
    for (const bad of ["..", "b-product%2F..%2Fmembers", "b%3Fx"]) {
      const res = await app.request(`/api/integrations/connections/${conn.id}/trello-boards/${bad}/lists`, { headers });
      expect(res.status, bad).toBe(404);
    }
    expect(tr.calls).toEqual([]);
  });

  it("is for the Team's admins", async () => {
    fakeTrello();
    const { me, project } = await setup();
    const conn = await makeTrelloConnection(me.id);
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    const res = await app.request(`/api/integrations/connections/${conn.id}/trello-boards`, {
      headers: { cookie: await authCookie(member.id) },
    });
    expect(res.status).toBe(403);
  });
});

const input = { boardId: "b-product", listId: "l-todo", doneListId: "l-done", labelIds: ["lb-bug"] };

function put(headers: Record<string, string>, projectId: string, connectionId: string, config: unknown) {
  return app.request(`/api/projects/${projectId}/destinations/trello`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ connectionId, config }),
  });
}

describe("saving a Trello destination", () => {
  it("names the board, lists and labels it picked", async () => {
    fakeTrello();
    const { me, project, headers } = await setup();
    const conn = await makeTrelloConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: unknown }).config).toEqual({
      board: { id: "b-product", name: "Product" },
      list: { id: "l-todo", name: "To do" },
      doneList: { id: "l-done", name: "Done" },
      labels: [{ id: "lb-bug", name: "bug", color: "red" }],
    });
  });

  it("saves without a done list, which leaves sync off", async () => {
    fakeTrello();
    const { me, project, headers } = await setup();
    const conn = await makeTrelloConnection(me.id);
    const res = await put(headers, project.id, conn.id, { boardId: "b-product", listId: "l-todo" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: unknown }).config).toEqual({
      board: { id: "b-product", name: "Product" },
      list: { id: "l-todo", name: "To do" },
      labels: [],
    });
  });

  it("422s a board out of reach or closed, lists not on it, one list for both, and other boards' labels", async () => {
    fakeTrello();
    const { me, project, headers } = await setup();
    const conn = await makeTrelloConnection(me.id);
    const refused = async (config: unknown) => {
      const res = await put(headers, project.id, conn.id, config);
      expect(res.status).toBe(422);
      return ((await res.json()) as { error: string }).error;
    };
    expect(await refused({ ...input, boardId: "b-nope" })).toMatch(/can't reach that board/);
    expect(await refused({ ...input, boardId: "b-old" })).toMatch(/Old is closed/);
    expect(await refused({ ...input, listId: "l-gone" })).toMatch(/That list isn't open on Product/);
    expect(await refused({ ...input, doneListId: "l-gone" })).toMatch(/done list isn't open/);
    expect(await refused({ ...input, doneListId: "l-todo" })).toMatch(/same list/);
    expect(await refused({ ...input, labelIds: ["lb-other"] })).toMatch(/label you picked/);
    expect(await stored.destinations()).toEqual([]);
  });

  it("400s ids that aren't Trello's before calling Trello", async () => {
    const tr = fakeTrello();
    const { me, project, headers } = await setup();
    const conn = await makeTrelloConnection(me.id);
    for (const bad of [
      { boardId: "../members/me" },
      { listId: "l-todo?x=1" },
      { doneListId: "a/b" },
      { labelIds: ["lb bug"] },
    ]) {
      expect((await put(headers, project.id, conn.id, { ...input, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect(tr.calls).toEqual([]);
    expect(await stored.destinations()).toEqual([]);
  });

  it("marks the connection when its token is rejected on save", async () => {
    fakeTrello({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeTrelloConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Trello rejected the connection. Connect Trello again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("delivering to Trello", () => {
  it("files a report from /ingest as a card, its screenshot uploaded as the cover, with a webhook on it", async () => {
    const tr = fakeTrello();
    const { me, project } = await setup();
    const conn = await makeTrelloConnection(me.id);
    await makeTrelloDestination(project.id, conn);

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
      provider: "trello",
      externalId: "card1",
      externalUrl: "https://trello.com/c/Sh1rt",
    });
    const [card] = tr.created();
    expect(card).toMatchObject({ idList: "l-todo", name: "Invoice total is wrong", idLabels: "lb-bug", pos: "top" });
    expect(String(card?.desc)).toContain("TypeError: total is undefined");
    const upload = tr.calls.find((c) => c.path === "/1/cards/card1/attachments");
    expect(upload?.body).toMatchObject({ file: "screenshot.png", setCover: "true", mimeType: "image/png" });
    const desc = tr.cards.get("card1")!.desc;
    expect(desc).toContain("https://trello.com/1/cards/card1/attachments/att1/download/screenshot.png");
    expect(desc).not.toContain("/f/");
    // Trello's HEAD check passed, so the card has its webhook.
    expect([...tr.hooks.values()]).toEqual([
      { id: "wh1", idModel: "card1", callbackURL: `${testEnv.PUBLIC_API_URL}/webhooks/trello/${conn.id}` },
    ]);
  });

  it("adds no webhook without a done list, or with sync off", async () => {
    const tr = fakeTrello();
    const { me, project } = await setup();
    const conn = await makeTrelloConnection(me.id);
    await makeTrelloDestination(project.id, conn, { config: { doneList: undefined } });
    await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    const other = await makeProject(me.id);
    await makeTrelloDestination(other.id, conn, { config: { syncStatus: false } });
    await deliverIssue(testDeps, (await makeIssue(other.id, { screenshotKey: null })).id);
    expect(tr.created()).toHaveLength(2);
    expect(tr.hooks.size).toBe(0);
  });

  it("refreshes an expired token before filing", async () => {
    const tr = fakeTrello();
    tr.state.access = "tr-access-0";
    const { me, project } = await setup();
    const conn = await makeTrelloConnection(me.id, { accessToken: "tr-access-0", expiresAt: Date.now() - 1000 });
    await makeTrelloDestination(project.id, conn);
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(delivery?.status).toBe("sent");
    expect(tr.refreshes()).toHaveLength(1);
  });

  it.each([false, true])(
    "stops calling after a revoked token until reconnected (refresh first: %s)",
    async (refresh) => {
      const tr = fakeTrello({ rejectAll: true });
      const { me, project } = await setup();
      const conn = await makeTrelloConnection(me.id, refresh ? { expiresAt: 0 } : {});
      await makeTrelloDestination(project.id, conn);

      const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
      expect(failed).toMatchObject({
        status: "failed",
        error: "Trello rejected the token. Connect Trello again in Settings.",
      });
      expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

      expect(tr.refreshes()).toHaveLength(refresh ? 1 : 0);
      const callsBefore = tr.calls.length;
      const [skipped] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
      expect(skipped?.status).toBe("failed");
      expect(tr.calls).toHaveLength(callsBefore);
    },
  );

  it("leaves a reconnect active when the refreshed token's rejection arrives late", async () => {
    const tr = fakeTrello({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeTrelloConnection(me.id, { expiresAt: 0 });
    await makeTrelloDestination(project.id, conn);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    // Reconnect after Trello received the card request, before dispatch sees its 401.
    const send = globalThis.fetch;
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      const response = await send(...args);
      if (response.status === 401) await makeTrelloConnection(me.id, { accessToken: "reconnected" });
      return response;
    });

    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({
      status: "failed",
      error: "Trello rejected the token. Connect Trello again in Settings.",
    });
    expect(tr.refreshes()).toHaveLength(1);
    const after = (await getStore().integrations.getConnection(conn.id))!;
    expect(after.status).toBe("active");
    expect(await openStoredTokens(KEY, after)).toMatchObject({ accessToken: "reconnected" });
  });

  it("marks a connection whose refresh token is refused", async () => {
    fakeTrello({ deadGrant: true });
    const { me, project } = await setup();
    const conn = await makeTrelloConnection(me.id, { expiresAt: Date.now() - 1000 });
    await makeTrelloDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Trello rejected the token. Connect Trello again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("sends a test report through the saved destination and links its card", async () => {
    const tr = fakeTrello();
    const { me, project, headers } = await setup();
    const conn = await makeTrelloConnection(me.id);
    await makeTrelloDestination(project.id, conn);
    const res = await app.request(`/api/projects/${project.id}/destinations/trello/test`, { method: "POST", headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ externalId: "card1", url: "https://trello.com/c/Sh1rt" });
    expect(tr.created()[0]?.name).toBe("Test report from Tellfix");
    // There is no report to sync, so the test card gets no webhook.
    expect(tr.hooks.size).toBe(0);
  });
});

/** A report already filed as a Trello card in To do. */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const tr = fakeTrello();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const conn = await makeTrelloConnection(me.id);
  await makeTrelloDestination(project.id, conn, {
    config: opts.syncStatus !== undefined ? { syncStatus: opts.syncStatus } : {},
  });
  const issue = await makeIssue(project.id, { screenshotKey: null });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  const card = [...tr.cards.values()].find((c) => c.id === delivery!.externalId)!;
  return { tr, me, conn, project, issue, card, cookie: await authCookie(me.id) };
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

const pushToTrello = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
  pushStatusEverywhere(testDeps, before, issue);

describe("Tellfix to Trello", () => {
  it("moves the card to the done list when the report is resolved, and back when it is reopened", async () => {
    const { tr, issue, card, cookie } = await filed();
    expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(tr.moves()).toHaveLength(1));
    expect(tr.moves()[0]).toEqual({ path: `/1/cards/${card.shortLink}`, idList: "l-done" });

    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(tr.moves()).toHaveLength(2));
    expect(tr.moves()[1]).toEqual({ path: `/1/cards/${card.shortLink}`, idList: "l-todo" });
  });

  it("brings an archived card back when its report is reopened, in the list it is in", async () => {
    const { tr, issue, card } = await filed();
    Object.assign(card, { idList: "l-doing", closed: true });
    await getStore().triage.apply([issue.id], { status: "closed", closeReason: "wont_fix" }, null);
    await getStore().triage.apply([issue.id], { status: "open" }, null);
    await pushToTrello("closed", (await getStore().issues.get(issue.id))!);
    expect(tr.moves()).toEqual([{ path: `/1/cards/${card.shortLink}`, closed: false }]);
  });

  it("leaves a card already on that side where it is", async () => {
    const { tr, issue, card } = await filed();
    card.closed = true;
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToTrello("new", (await getStore().issues.get(issue.id))!);
    expect(tr.moves()).toEqual([]);
  });

  it("does nothing within a side, with sync off, or without a done list", async () => {
    const { tr, issue } = await filed();
    const row = (await getStore().issues.get(issue.id))!;
    await pushToTrello("new", { ...row, status: "in_progress" });
    await pushToTrello("resolved", { ...row, status: "closed" });
    expect(tr.moves()).toEqual([]);

    const off = await filed({ syncStatus: false });
    await pushToTrello("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.tr.moves()).toEqual([]);
  });

  it("marks the connection when Trello rejects the token, and logs without throwing", async () => {
    const { conn, issue } = await filed();
    vi.unstubAllGlobals();
    fakeTrello({ rejectAll: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToTrello("new", (await getStore().issues.get(issue.id))!);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("invalid token"));
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    error.mockRestore();
  });
});

describe("Trello to Tellfix", () => {
  it("answers Trello's HEAD check on a connection's address", async () => {
    const res = await app.request("/webhooks/trello/any-connection", { method: "HEAD" });
    expect(res.status).toBe(200);
  });

  it("resolves the report when its card moves to the done list, and reopens it when it moves out", async () => {
    const { conn, issue, card } = await filed();
    card.idList = "l-done";
    const res = await sendTrelloEvent(conn.id, cardMoved(card, "l-todo", "l-done"));
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    expect(await getStore().triage.listEvents(issue.id)).toMatchObject([
      { kind: "status", from: "new", to: "resolved", actorId: null },
    ]);

    card.idList = "l-doing";
    await sendTrelloEvent(conn.id, cardMoved(card, "l-done", "l-doing"));
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
  });

  it("resolves the report when its card is archived, and reopens it when it is brought back", async () => {
    const { conn, issue, card } = await filed();
    card.closed = true;
    await sendTrelloEvent(conn.id, cardArchived(card));
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    card.closed = false;
    await sendTrelloEvent(conn.id, cardArchived(card, false));
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
  });

  it("goes by where the card is now, so a late or repeated event changes nothing", async () => {
    const { conn, issue, card } = await filed();
    const event = cardMoved(card, "l-todo", "l-done");
    await sendTrelloEvent(conn.id, event);
    await sendTrelloEvent(conn.id, event);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("doesn't bounce Tellfix's own change back", async () => {
    const { tr, conn, issue, card, cookie } = await filed();
    await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" });
    await vi.waitFor(() => expect(tr.moves()).toHaveLength(1));
    await sendTrelloEvent(conn.id, cardMoved(card, "l-todo", "l-done"));
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
    expect(tr.moves()).toHaveLength(1);
  });

  it("refuses a bad or missing signature, or one made for another connection's address", async () => {
    const { conn, card } = await filed();
    const event = cardMoved(card, "l-todo", "l-done");
    expect((await sendTrelloEvent(conn.id, event, "wrong-secret")).status).toBe(400);
    const unsigned = await app.request(`/webhooks/trello/${conn.id}`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(event),
    });
    expect(unsigned.status).toBe(400);
    // Signed over another address: the URL is part of what is signed.
    const raw = JSON.stringify(event);
    const elsewhere = createHmac("sha1", testEnv.TRELLO_CLIENT_SECRET!)
      .update(`${raw}${testEnv.PUBLIC_API_URL}/webhooks/trello/other-connection`)
      .digest("base64");
    const replayed = await app.request(`/webhooks/trello/${conn.id}`, {
      method: "POST",
      headers: { ...JSON_HEADERS, "x-trello-webhook": elsewhere },
      body: raw,
    });
    expect(replayed.status).toBe(400);
  });

  it("answers 410 for a disconnected connection or a card that no longer syncs, so Trello drops the webhook", async () => {
    const { me, conn, project, issue, card } = await filed();
    card.idList = "l-done";
    expect((await sendTrelloEvent("no-such-connection", cardMoved(card, "l-todo", "l-done"))).status).toBe(410);

    // Sync off for now: the event is ignored, but the webhook is kept for when it is back on.
    await makeTrelloDestination(project.id, conn, { config: { syncStatus: false } });
    expect((await sendTrelloEvent(conn.id, cardMoved(card, "l-todo", "l-done"))).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
    await makeTrelloDestination(project.id, conn);
    expect((await sendTrelloEvent(conn.id, cardMoved(card, "l-todo", "l-done"))).status).toBe(200);
    expect((await statusOf(issue.id)).status).toBe("resolved");

    const other = await makeTrelloConnection(me.id, {}, "5f0other");
    await makeTrelloDestination(project.id, other);
    expect((await sendTrelloEvent(conn.id, cardMoved(card, "l-done", "l-todo"))).status).toBe(410);

    await getStore().integrations.deleteDestination(project.id, "trello");
    expect((await sendTrelloEvent(conn.id, cardMoved(card, "l-todo", "l-done"))).status).toBe(410);
  });

  it("takes and ignores other actions and cards Tellfix didn't file", async () => {
    const { conn, issue, card } = await filed();
    const comment = {
      action: { type: "commentCard", data: { card: { id: card.id, shortLink: card.shortLink }, text: "hi" } },
    };
    expect((await sendTrelloEvent(conn.id, comment)).status).toBe(200);
    // Unknown, and new enough that its delivery may still be being recorded: kept.
    const fresh =
      Math.floor(Date.now() / 1000)
        .toString(16)
        .padStart(8, "0") + "0".repeat(16);
    expect(
      (await sendTrelloEvent(conn.id, cardMoved({ id: fresh, shortLink: "Unknown1" }, "l-todo", "l-done"))).status,
    ).toBe(200);
    // Unknown and old (a test card, or one a resend replaced): Trello drops its webhook.
    const old =
      Math.floor(Date.now() / 1000 - 3600)
        .toString(16)
        .padStart(8, "0") + "0".repeat(16);
    expect(
      (await sendTrelloEvent(conn.id, cardMoved({ id: old, shortLink: "Unknown2" }, "l-todo", "l-done"))).status,
    ).toBe(410);
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("marks the connection, and answers 200, when the token has been revoked", async () => {
    const { conn, issue, card } = await filed();
    vi.unstubAllGlobals();
    fakeTrello({ rejectAll: true });
    const res = await sendTrelloEvent(conn.id, cardMoved(card, "l-todo", "l-done"));
    expect(res.status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });
});

describe("Trello and Linear together", () => {
  it("moves the other when one moves, never back to where the change came from", async () => {
    const tr = fakeTrello();
    const linear = fakeLinear();
    const me = await makeUser();
    const project = await makeProject(me.id);
    const conn = await makeTrelloConnection(me.id);
    await makeTrelloDestination(project.id, conn);
    await makeLinearDestination(project.id, (await makeLinearConnection(me.id)).id);
    const issue = await makeIssue(project.id, { text: "Broken", screenshotKey: null });
    const deliveries = await deliverIssue(testDeps, issue.id);
    expect(deliveries.map((d) => [d.provider, d.status]).sort()).toEqual([
      ["linear", "sent"],
      ["trello", "sent"],
    ]);
    const card = [...tr.cards.values()].find(
      (c) => c.id === deliveries.find((d) => d.provider === "trello")!.externalId,
    )!;
    const linearId = deliveries.find((d) => d.provider === "linear")!.externalId!;
    const cardReads = () =>
      tr.calls.filter((c) => c.method === "GET" && c.path.startsWith(`/1/cards/${card.shortLink}`)).length;

    // Moved to Done in Trello: the report resolves and the Linear issue moves
    // to done. The card is read once, for the event, and not moved.
    card.idList = "l-done";
    const res = await sendTrelloEvent(conn.id, cardMoved(card, "l-todo", "l-done"));
    expect(res.status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });
    await vi.waitFor(() => expect(linear.moves()).toEqual(["st-done"]));
    await new Promise((r) => setTimeout(r, 50));
    expect(cardReads()).toBe(1);
    expect(tr.moves()).toEqual([]);

    // Reopened in Linear: the report reopens and the card goes back to the
    // list new cards go to; Linear isn't moved again.
    linear.move(linearId, "st-todo");
    const reopened = await sendLinearEvent({
      type: "Issue",
      action: "update",
      data: { id: linearId },
      updatedFrom: { stateId: "st-done" },
    });
    expect(reopened.status).toBe(200);
    expect((await statusOf(issue.id)).status).toBe("open");
    await vi.waitFor(() => expect(tr.moves()).toEqual([{ path: `/1/cards/${card.shortLink}`, idList: "l-todo" }]));
    expect(linear.moves()).toEqual(["st-done"]);
  });
});
