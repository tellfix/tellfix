import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import type { EmailMessage } from "../src/email/types.ts";

import { app, dailyJobs } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { pushStatusEverywhere } from "../src/integrations/syncs.ts";
import {
  newWebhookKey,
  resyncConnectionWebhooks,
  teamworkGrant,
  teamworkWebhookToken,
  webhookKeyHash,
} from "../src/integrations/teamwork.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeIssue,
  makeProject,
  makeTeamworkConnection,
  makeTeamworkDestination,
  makeUser,
  REPORT_METADATA,
  settled,
} from "./helpers.ts";
import {
  TW_LISTS,
  TW_PROJECT,
  TW_TOKEN,
  fakeTeamwork,
  sendTeamworkEvent,
  sign,
  type FakeHook,
} from "./teamwork-fake.ts";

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
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/teamwork/callback`;
const SITE = "https://acme.teamwork.com";
const settings = () => fromEnv().integrations!.teamwork!;

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string) {
  return app.request("/api/integrations/teamwork/install", {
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
  return app.request(`/api/integrations/teamwork/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

describe("Teamwork availability", () => {
  it("reports Teamwork as available, and a connection without its token", async () => {
    const { me, project, cookie } = await setup();
    await makeTeamworkConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { teamwork: unknown; connections: unknown[] };
    expect(body.teamwork).toEqual({ available: true });
    expect(body.connections).toMatchObject([
      { provider: "teamwork", externalId: "4242:77", auth: "oauth", status: "active" },
    ]);
    expect(raw).not.toContain(TW_TOKEN);
  });

  it("says Teamwork isn't available, and 503s, on a deployment without a Teamwork app", async () => {
    const { integrations: { teamwork: _teamwork, ...integrations } = {}, ...options } = fromEnv();
    const without = createApp({ ...options, integrations });
    const { project, cookie, headers } = await setup();
    const res = await without.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
    expect(((await res.json()) as { teamwork: unknown }).teamwork).toEqual({ available: false });
    const install = await without.request("/api/integrations/teamwork/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(install.status).toBe(503);
    expect((await without.request("/webhooks/teamwork/c/p/k", { method: "POST", body: "{}" })).status).toBe(503);
  });
});

describe("Teamwork while the app is in review", () => {
  it("lets only the review team see, start and finish a connection", async () => {
    const tw = fakeTeamwork();
    const review = await setup();
    const other = await setup();
    const options = fromEnv();
    const restricted = createApp({
      ...options,
      integrations: {
        ...options.integrations,
        teamwork: { ...settings(), reviewTeamId: review.project.teamId },
      },
    });
    for (const { project, cookie, headers } of [other, review]) {
      const allowed = project.teamId === review.project.teamId;
      const res = await restricted.request(`/api/integrations?teamId=${project.teamId}`, { headers: { cookie } });
      expect(((await res.json()) as { teamwork: unknown }).teamwork).toEqual({ available: allowed });
      const install = await restricted.request("/api/integrations/teamwork/install", {
        method: "POST",
        headers,
        body: JSON.stringify({ projectId: project.id }),
      });
      expect(install.status).toBe(allowed ? 200 : 503);
      // A state signed before the restriction must respect it too.
      const state = await stateFor(cookie, project.id);
      const result = await restricted.request(
        `/api/integrations/teamwork/callback?${new URLSearchParams({ code: "good-code", state })}`,
        { headers: { cookie } },
      );
      expect(result.headers.get("location")).toBe(
        `${DASHBOARD}/projects/${project.id}/settings?teamwork=${allowed ? "connected" : "error"}`,
      );
      expect(await stored.connections(project.teamId)).toHaveLength(allowed ? 1 : 0);
      if (!allowed) expect(tw.calls).toHaveLength(0);
    }
  });
});

describe("connecting Teamwork", () => {
  it("sends people to Teamwork's launchpad sign-in with a signed state, for admins only", async () => {
    const { me, project, cookie } = await setup();
    const url = await authorizeUrl(cookie, project.id);
    expect(url.origin + url.pathname).toBe("https://www.teamwork.com/launchpad/login");
    expect(url.searchParams.get("client_id")).toBe(testEnv.TEAMWORK_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.toString()).not.toContain(testEnv.TEAMWORK_CLIENT_SECRET);
    const state = JSON.parse(verify(url.searchParams.get("state")!, testEnv.AUTH_SECRET!)!) as object;
    expect(state).toMatchObject({ uid: me.id, teamId: project.teamId, projectId: project.id, provider: "teamwork" });

    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code, seals the token with the installation's site, and stores the user on that site", async () => {
    const tw = fakeTeamwork({ host: "acme.eu.teamwork.com" });
    const { project, cookie } = await setup();
    const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?teamwork=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "teamwork",
      externalId: "4242:77",
      label: "Ada Lovelace (Fabrikam)",
      auth: "oauth",
      status: "active",
    });
    expect(String(conn?.credentials)).not.toContain("tw-token");
    expect(await teamworkGrant(settings(), conn!)).toEqual({
      token: "tw-token-2",
      apiBase: "https://acme.eu.teamwork.com",
    });

    expect(tw.calls[0]).toMatchObject({
      method: "POST",
      host: "www.teamwork.com",
      path: "/launchpad/v1/token.json",
      body: {
        code: "good-code",
        redirect_uri: CALLBACK,
        client_id: testEnv.TEAMWORK_CLIENT_ID,
        client_secret: testEnv.TEAMWORK_CLIENT_SECRET,
      },
    });
    // Who signed in is asked of the site the token is for.
    expect(tw.calls.slice(1).map((c) => `${c.host}${c.path}`)).toEqual([
      "acme.eu.teamwork.com/projects/api/v3/me.json",
    ]);
  });

  it("reconnects a connection that needs it, keeping its destination", async () => {
    fakeTeamwork();
    const { me, project, cookie } = await setup();
    const old = await makeTeamworkConnection(me.id, { token: "tw-revoked" });
    await makeTeamworkDestination(project.id, old);
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    const rows = await stored.connections(project.teamId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, status: "active" });
    expect((await teamworkGrant(settings(), rows[0]!)).token).toBe("tw-token-2");
    expect(await stored.destinations()).toHaveLength(1);
  });

  it("makes a syncing destination's webhooks again on reconnect when Teamwork has lost one, resumes one it turned off, and keeps ones it still delivers to", async () => {
    const tw = fakeTeamwork();
    const { me, project, cookie, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    expect((await put(headers, project.id, conn.id, input)).status).toBe(200);
    const first = [...tw.hooks.keys()];
    expect(first).toHaveLength(2);

    // Still delivering: reconnecting keeps them.
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    // The check runs in the background: give it time to (not) act.
    await vi.waitFor(() =>
      expect(tw.calls.some((c) => c.method === "GET" && c.path === `/webhooks/${first[1]}.json`)).toBe(true),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect([...tw.hooks.keys()]).toEqual(first);

    // Turned off while the token was refused: resumed.
    tw.hooks.get(first[0]!)!.status = "INACTIVE";
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await vi.waitFor(() => expect(tw.hooks.get(first[0]!)?.status).toBe("ACTIVE"));
    expect([...tw.hooks.keys()]).toEqual(first);

    // The app was removed, and a webhook went with it: new ones, the old one removed.
    tw.hooks.delete(first[0]!);
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await vi.waitFor(() => expect([...tw.hooks.keys()].some((k) => first.includes(k))).toBe(false));
    expect([...tw.hooks.values()].map((h) => h.event)).toEqual(["TASK.COMPLETED", "TASK.REOPENED"]);
    await vi.waitFor(async () => {
      const [dest] = await stored.destinations();
      expect(dest?.provider === "teamwork" && dest.config.webhook?.ids).toEqual([...tw.hooks.keys()]);
    });
  });

  it("leaves a destination saved while the reconnect's check ran as it was saved, and removes the webhooks the check made", async () => {
    const tw = fakeTeamwork();
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    expect((await put(headers, project.id, conn.id, input)).status).toBe(200);
    const [kept, lost] = [...tw.hooks.keys()];
    tw.hooks.delete(lost!);
    const [saved] = await stored.destinations();
    if (saved?.provider !== "teamwork") throw new Error("no destination");
    // The check read the destination before the card saved it with Features.
    const before = {
      ...saved,
      config: { ...saved.config, tasklist: { id: TW_LISTS.features, name: "Feature requests" } },
    };
    const integrations = getStore().integrations;
    let reads = 0;
    const racing = new Proxy(integrations, {
      get(target, prop) {
        if (prop === "listDestinationsByConnection") {
          return async (id: string) => (reads++ === 0 ? [before] : integrations.listDestinationsByConnection(id));
        }
        const value: unknown = Reflect.get(target, prop);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    await resyncConnectionWebhooks(settings(), racing, testEnv.PUBLIC_API_URL!, conn);
    const [after] = await stored.destinations();
    expect(after?.config).toEqual(saved.config);
    expect([...tw.hooks.keys()]).toEqual([kept]);
  });

  it("makes webhooks on reconnect for a syncing destination saved while Teamwork wouldn't add them", async () => {
    const tw = fakeTeamwork({ failWebhooks: true });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, cookie, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    expect(
      ((await (await put(headers, project.id, conn.id, input)).json()) as { config: object }).config,
    ).not.toHaveProperty("webhook");
    vi.unstubAllGlobals();
    const paid = fakeTeamwork();
    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
    await vi.waitFor(() => expect(paid.hooks.size).toBe(2));
    expect(tw.hooks.size).toBe(0);
  });

  it("goes back to Settings saying how it ended", async () => {
    const { project, cookie } = await setup();
    const back = async (params: Record<string, string>) => {
      const res = await callback(cookie, { ...params, state: await stateFor(cookie, project.id) });
      return new URL(res.headers.get("location")!).searchParams.get("teamwork");
    };
    fakeTeamwork();
    expect(await back({ error: "access_denied" })).toBe("cancelled");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await back({ code: "bad-code" })).toBe("error");
    expect(await back({ error: "server_error" })).toBe("error");
    expect(await back({})).toBe("error");
    expect(await stored.connections(project.teamId)).toEqual([]);
  });

  it("refuses a site a token shouldn't be sent to: only teamwork.com and eu.teamwork.com sites, over HTTPS", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { project, cookie } = await setup();
    for (const site of [
      "http://acme.teamwork.com/",
      "https://169.254.169.254/",
      "https://localhost/",
      "https://acme.teamwork.com.evil.example/",
      "https://projects.fabrikam.example/",
      "https://acme.teamwork.com:8443/",
    ]) {
      fakeTeamwork({ site });
      const res = await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });
      expect(new URL(res.headers.get("location")!).searchParams.get("teamwork")).toBe("error");
      vi.unstubAllGlobals();
    }
    expect(await stored.connections(project.teamId)).toEqual([]);
  });

  it("400s a forged state, another person's, and one signed for Wrike", async () => {
    fakeTeamwork();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    expect((await callback(cookie, { code: "good-code", state: `${state}x` })).status).toBe(400);
    expect((await callback(await authCookie((await makeUser()).id), { code: "good-code", state })).status).toBe(400);
    const other = await app.request("/api/integrations/wrike/install", {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ projectId: project.id }),
    });
    const otherState = new URL(((await other.json()) as { url: string }).url).searchParams.get("state")!;
    expect((await callback(cookie, { code: "good-code", state: otherState })).status).toBe(400);
  });
});

describe("Teamwork pickers", () => {
  it("lists active projects, and a project's open task lists", async () => {
    fakeTeamwork();
    const { me, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    const get = async (path: string) => {
      const res = await app.request(`/api/integrations/connections/${conn.id}/${path}`, { headers });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await get("teamwork-projects")).toEqual([{ id: "101", name: "Website" }]);
    expect(await get(`teamwork-projects/${TW_PROJECT}/tasklists`)).toEqual([
      { id: TW_LISTS.bugs, name: "Bugs" },
      { id: TW_LISTS.features, name: "Feature requests" },
    ]);
  });

  it("marks the connection when Teamwork rejects its token, never answering 401", async () => {
    fakeTeamwork({ rejectAll: true });
    const { me, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/teamwork-projects`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("404s a project id that could step out of its API path, without calling Teamwork", async () => {
    const tw = fakeTeamwork();
    const { me, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    for (const bad of ["..", `${TW_PROJECT}%2F..%2Fpeople`, `${TW_PROJECT}%3Fx`, "0", "not-an-id"]) {
      const res = await app.request(`/api/integrations/connections/${conn.id}/teamwork-projects/${bad}/tasklists`, {
        headers,
      });
      expect(res.status, bad).toBe(404);
    }
    expect(tw.calls).toEqual([]);
  });

  it("404s a project out of reach, and is for the Team's admins", async () => {
    fakeTeamwork();
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    expect(
      (await app.request(`/api/integrations/connections/${conn.id}/teamwork-projects/999/tasklists`, { headers }))
        .status,
    ).toBe(404);
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    const res = await app.request(`/api/integrations/connections/${conn.id}/teamwork-projects`, {
      headers: { cookie: await authCookie(member.id) },
    });
    expect(res.status).toBe(403);
  });
});

const input = { projectId: TW_PROJECT, tasklistId: TW_LISTS.bugs, featureTasklistId: TW_LISTS.features };

function put(headers: Record<string, string>, projectId: string, connectionId: string, config: unknown) {
  return app.request(`/api/projects/${projectId}/destinations/teamwork`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ connectionId, config }),
  });
}

describe("saving a Teamwork destination", () => {
  it("names the picks, and adds signed webhooks for completed and reopened tasks on the project", async () => {
    const tw = fakeTeamwork();
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    const raw = await res.text();
    const saved = JSON.parse(raw) as { config: Record<string, unknown> };
    expect(saved.config).toMatchObject({
      project: { id: TW_PROJECT, name: "Website" },
      tasklist: { id: TW_LISTS.bugs, name: "Bugs" },
      featureTasklist: { id: TW_LISTS.features, name: "Feature requests" },
    });
    const hooks = [...tw.hooks.values()];
    expect(hooks.map((h) => h.event)).toEqual(["TASK.COMPLETED", "TASK.REOPENED"]);
    for (const hook of hooks) {
      expect(hook).toMatchObject({ project: TW_PROJECT, version: "2" });
      expect(hook.url).toMatch(
        new RegExp(`^${testEnv.PUBLIC_API_URL}/webhooks/teamwork/${conn.id}/${project.id}/[0-9a-z]+-[0-9a-f]{32}$`),
      );
      expect(hook.token).toMatch(/^[0-9a-f]{64}$/);
    }
    // One address and one token for both, made from the address; only the key's hash is kept, and never shown.
    expect(new Set(hooks.map((h) => `${h.url} ${h.token}`)).size).toBe(1);
    const key = hooks[0]!.url.split("/").pop()!;
    expect(hooks[0]!.token).toBe(teamworkWebhookToken(settings(), conn.id, project.id, key));
    expect(saved.config.webhook).toEqual({ ids: hooks.map((h) => h.id) });
    expect(raw).not.toContain(hooks[0]!.token);
    expect(raw).not.toContain(key);
    const [dest] = await stored.destinations();
    expect(JSON.stringify(dest?.config)).not.toContain(hooks[0]!.token);
    expect(JSON.stringify(dest?.config)).not.toContain(key);
    expect(dest?.provider === "teamwork" && dest.config.webhook).toEqual({
      ids: hooks.map((h) => h.id),
      keyHash: webhookKeyHash(key),
    });
  });

  it("keeps the webhooks on a save of the same project, resumes one Teamwork turned off, and remakes a deleted one", async () => {
    const tw = fakeTeamwork();
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const first = [...tw.hooks.keys()];
    await put(headers, project.id, conn.id, { ...input, tasklistId: TW_LISTS.features });
    expect([...tw.hooks.keys()]).toEqual(first);
    tw.hooks.get(first[0]!)!.status = "INACTIVE";
    await put(headers, project.id, conn.id, input);
    expect([...tw.hooks.keys()]).toEqual(first);
    expect(tw.hooks.get(first[0]!)!.status).toBe("ACTIVE");
    tw.hooks.delete(first[1]!);
    await put(headers, project.id, conn.id, input);
    const now = [...tw.hooks.keys()];
    expect(now).toHaveLength(2);
    expect(now.some((id) => first.includes(id))).toBe(false);
  });

  it("removes the webhooks when sync is turned off, the destination removed, the project deleted, or Teamwork disconnected", async () => {
    const tw = fakeTeamwork();
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    await put(headers, project.id, conn.id, input);
    expect(tw.hooks.size).toBe(2);
    const off = await put(headers, project.id, conn.id, { ...input, syncStatus: false });
    expect(((await off.json()) as { config: object }).config).not.toHaveProperty("webhook");
    expect(tw.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect(
      (await app.request(`/api/projects/${project.id}/destinations/teamwork`, { method: "DELETE", headers })).status,
    ).toBe(200);
    expect(tw.hooks.size).toBe(0);

    await put(headers, project.id, conn.id, input);
    expect((await app.request(`/api/projects/${project.id}`, { method: "DELETE", headers })).status).toBe(200);
    expect(tw.hooks.size).toBe(0);

    const again = await makeProject(me.id);
    await put(headers, again.id, conn.id, input);
    expect(tw.hooks.size).toBe(2);
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect(tw.hooks.size).toBe(0);
  });

  it("still saves, sync left on and without webhooks, when Teamwork won't add them (a plan without them)", async () => {
    fakeTeamwork({ failWebhooks: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    const { config } = (await res.json()) as { config: Record<string, unknown> };
    expect(config).not.toHaveProperty("webhook");
    expect(config.syncStatus).toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("would not add the webhooks"),
      expect.stringContaining("Webhooks are not enabled for this site"),
    );
  });

  it("makes both webhooks or neither: one Teamwork won't add removes the one just made", async () => {
    const tw = fakeTeamwork();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    tw.failHookEvents.add("TASK.REOPENED");
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { config: object }).config).not.toHaveProperty("webhook");
    expect(tw.calls.filter((c) => c.method === "POST" && c.path === `/projects/${TW_PROJECT}/webhooks`)).toHaveLength(
      2,
    );
    expect(tw.hooks.size).toBe(0);
  });

  it("422s when the token now speaks for another Teamwork user than the connection's", async () => {
    const tw = fakeTeamwork();
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    tw.who.user = { id: 78, firstName: "Grace", lastName: "Hopper" };
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toContain("another Teamwork user than Grace Hopper");
    expect(await stored.destinations()).toEqual([]);
    expect(tw.hooks.size).toBe(0);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("active");
  });

  it("still removes the other webhooks on disconnect when Teamwork won't remove one", async () => {
    const tw = fakeTeamwork();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    await put(headers, project.id, conn.id, input);
    const other = await makeProject(me.id);
    await put(headers, other.id, conn.id, input);
    expect(tw.hooks.size).toBe(4);
    const [stuck] = [...tw.hooks.keys()];
    tw.failDeletes.add(stuck!);
    expect((await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers })).status).toBe(
      200,
    );
    expect([...tw.hooks.keys()]).toEqual([stuck]);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(`could not remove Teamwork webhook ${stuck}`),
      expect.any(String),
    );
  });

  it("422s a project out of reach, an inactive one, and task lists not in it or completed; 400s ids that aren't Teamwork's", async () => {
    fakeTeamwork();
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    const status = async (config: object) => (await put(headers, project.id, conn.id, config)).status;
    expect(await status({ ...input, projectId: "102" })).toBe(422);
    expect(await status({ ...input, projectId: "999" })).toBe(422);
    expect(await status({ ...input, tasklistId: TW_LISTS.done })).toBe(422);
    expect(await status({ ...input, featureTasklistId: "299" })).toBe(422);
    expect(await status({ ...input, tasklistId: "../x" })).toBe(400);
    expect(await stored.destinations()).toEqual([]);
  });

  it("removes the webhooks it just made when the destination can't be saved", async () => {
    const tw = fakeTeamwork();
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    const failing = vi
      .spyOn(getStore().integrations, "saveDestination")
      .mockRejectedValueOnce(new Error("database went away"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(500);
    expect(tw.calls.some((c) => c.method === "POST" && c.path.includes("webhooks"))).toBe(true);
    expect(tw.calls.some((c) => c.method === "DELETE" && c.path.includes("webhooks"))).toBe(true);
    expect(tw.hooks.size).toBe(0);
    failing.mockRestore();
    error.mockRestore();
  });

  it("marks the connection when its token is rejected on save", async () => {
    fakeTeamwork({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    const res = await put(headers, project.id, conn.id, input);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Teamwork rejected the connection. Connect Teamwork again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("delivering to Teamwork", () => {
  it("files a report from /ingest as a task in its list, the screenshot uploaded and attached, and links the task", async () => {
    const tw = fakeTeamwork();
    const { me, project } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    await makeTeamworkDestination(project.id, conn);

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
    const [task] = [...tw.tasks.values()];
    expect(delivery).toMatchObject({
      status: "sent",
      provider: "teamwork",
      externalId: task!.id,
      externalUrl: `${SITE}/app/tasks/${task!.id}`,
    });
    expect(task).toMatchObject({
      tasklist: TW_LISTS.bugs,
      name: "Invoice total is wrong",
      descriptionContentType: "HTML",
    });
    expect(task!.description).toContain("TypeError: total is undefined");
    expect(task!.description).toContain("View the screenshot");
    expect(tw.attachments).toEqual([{ task: task!.id, ref: "tf_000001", name: "screenshot.png", bytes: 4 }]);
    expect(tw.uploads.get("tf_000001")?.acl).toBe("public-read");
    // The token goes only to the site, never to the file storage.
    expect(
      tw.calls.filter((c) => c.host === "tw-bucket.s3.amazonaws.com").every((c) => !c.headers.has("authorization")),
    ).toBe(true);
  });

  it("puts a feature request in the feature list", async () => {
    const tw = fakeTeamwork();
    const { me, project } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    await makeTeamworkDestination(project.id, conn, {
      config: { featureTasklist: { id: TW_LISTS.features, name: "Feature requests" } },
    });
    await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null, kind: "feature" })).id);
    expect([...tw.tasks.values()][0]?.tasklist).toBe(TW_LISTS.features);
  });

  it("still files the task, linking the screenshot, when the upload is refused", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const tw = fakeTeamwork({ failUploads: true });
    const { me, project } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    await makeTeamworkDestination(project.id, conn);
    const [delivery] = await deliverIssue(testDeps, (await makeIssue(project.id)).id);
    expect(delivery?.status).toBe("sent");
    expect(tw.attachments).toEqual([]);
    expect([...tw.tasks.values()][0]?.description).toContain("View the screenshot");
  });

  it("marks a connection whose token is revoked, and stops calling until it is reconnected", async () => {
    const tw = fakeTeamwork({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    await makeTeamworkDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Teamwork rejected the token. Connect Teamwork again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

    const callsBefore = tw.calls.length;
    const [skipped] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(skipped?.status).toBe("failed");
    expect(tw.calls).toHaveLength(callsBefore);
  });

  it("marks a connection whose site this server no longer sends tokens to", async () => {
    const tw = fakeTeamwork();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { me, project } = await setup();
    const conn = await makeTeamworkConnection(me.id, { apiBase: "https://localhost" });
    await makeTeamworkDestination(project.id, conn);
    const [failed] = await deliverIssue(testDeps, (await makeIssue(project.id, { screenshotKey: null })).id);
    expect(failed?.status).toBe("failed");
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(tw.calls).toHaveLength(0);
  });

  it("sends a test report through the saved destination and links its task", async () => {
    const tw = fakeTeamwork();
    const { me, project, headers } = await setup();
    const conn = await makeTeamworkConnection(me.id);
    await makeTeamworkDestination(project.id, conn);
    const res = await app.request(`/api/projects/${project.id}/destinations/teamwork/test`, {
      method: "POST",
      headers,
    });
    expect(res.status).toBe(200);
    const [task] = [...tw.tasks.values()];
    expect(await res.json()).toEqual({ externalId: task!.id, url: `${SITE}/app/tasks/${task!.id}` });
    expect(task?.name).toBe("Test report from Tellfix");
  });
});

/** A report already filed as a Teamwork task in Bugs, through a destination
 *  saved with sync on (so it has its webhooks). */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const tw = fakeTeamwork();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  const headers = { cookie, ...JSON_HEADERS };
  const conn = await makeTeamworkConnection(me.id);
  await put(headers, project.id, conn.id, {
    ...input,
    ...(opts.syncStatus !== undefined && { syncStatus: opts.syncStatus }),
  });
  const issue = await makeIssue(project.id, { screenshotKey: null });
  const [delivery] = await deliverIssue(testDeps, issue.id);
  const task = tw.tasks.get(delivery!.externalId!)!;
  const hook = (event: string): FakeHook | null => [...tw.hooks.values()].find((h) => h.event === event) ?? null;
  return {
    tw,
    me,
    conn,
    project,
    issue,
    task,
    cookie,
    headers,
    completed: hook("TASK.COMPLETED"),
    reopened: hook("TASK.REOPENED"),
  };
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

const pushToTeamwork = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
  pushStatusEverywhere(testDeps, before, issue);

describe("Tellfix to Teamwork", () => {
  it("completes the task when the report is resolved, and reopens it when the report is, without firing webhooks", async () => {
    const { tw, issue, task, cookie } = await filed();
    expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(tw.statusChanges()).toEqual([`complete ${task.id}`]));
    expect(task.status).toBe("completed");
    expect(tw.calls.find((c) => c.path.includes("/complete.json"))?.path).toContain("fireWebhook=false");

    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(tw.statusChanges()).toEqual([`complete ${task.id}`, `uncomplete ${task.id}`]));
    expect(task.status).toBe("reopened");
  });

  it("leaves a task already on that side, does nothing within a side, or with sync off", async () => {
    const { tw, issue, task } = await filed();
    task.status = "completed";
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToTeamwork("new", (await getStore().issues.get(issue.id))!);
    const row = (await getStore().issues.get(issue.id))!;
    await pushToTeamwork("resolved", { ...row, status: "closed" });
    expect(tw.statusChanges()).toEqual([]);

    vi.unstubAllGlobals();
    const off = await filed({ syncStatus: false });
    expect(off.completed).toBeNull();
    await pushToTeamwork("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.tw.statusChanges()).toEqual([]);
  });

  it("marks the connection when Teamwork rejects the token, and logs without throwing", async () => {
    const { conn, issue } = await filed();
    vi.unstubAllGlobals();
    fakeTeamwork({ rejectAll: true });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    await pushToTeamwork("new", (await getStore().issues.get(issue.id))!);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("daily Teamwork status check", () => {
  it("recovers missed completions and reopenings once, without writing back to Teamwork", async () => {
    const { tw, issue, task } = await filed();
    task.status = "completed";
    tw.tasks.set("999", { ...task, id: "999" });
    await dailyJobs();
    expect(await statusOf(issue.id)).toBe("resolved");
    await dailyJobs();
    expect(tw.calls.filter((call) => call.path.startsWith("/projects/api/v3/tasks/")).map((call) => call.path)).toEqual(
      [`/projects/api/v3/tasks/${task.id}.json`],
    );
    task.status = "reopened";
    await dailyJobs();
    expect(await statusOf(issue.id)).toBe("open");
    expect(await getStore().triage.listEvents(issue.id)).toHaveLength(2);
    expect(tw.statusChanges()).toEqual([]);
  });

  it("leaves newer Tellfix changes in place", async () => {
    const { issue, task } = await filed();
    task.status = "completed";
    task.dateUpdated = new Date(Date.now() - 60_000).toISOString();
    await getStore().triage.apply([issue.id], { status: "open" }, null);
    await dailyJobs();
    expect(await statusOf(issue.id)).toBe("open");
  });

  it("leaves a reopened report open when its completed task is only edited", async () => {
    const { issue, task } = await filed();
    task.status = "completed";
    task.completedAt = new Date(Date.now() - 60_000).toISOString();
    await getStore().triage.apply([issue.id], { status: "open" }, null);
    task.dateUpdated = new Date(Date.now() + 1000).toISOString();
    await dailyJobs();
    expect(await statusOf(issue.id)).toBe("open");
  });

  it("stops starting destinations once its time is up", async () => {
    const { tw, issue, task } = await filed();
    task.status = "completed";
    tw.calls.length = 0;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const start = Date.now();
    // Every reading of the clock is six minutes after the last.
    let reads = 0;
    vi.spyOn(Date, "now").mockImplementation(() => start + 6 * 60_000 * reads++);
    await dailyJobs();
    expect(tw.calls).toEqual([]);
    expect(await statusOf(issue.id)).toBe("new");
  });

  it("does not act on a slow task read after sync is turned off", async () => {
    const { tw, issue, task, project, headers, conn } = await filed();
    task.status = "completed";
    let release = () => {};
    tw.control.holdReads = new Promise<void>((resolve) => {
      release = resolve;
    });
    const checking = dailyJobs();
    try {
      await vi.waitFor(() =>
        expect(tw.calls.some((c) => c.path === `/projects/api/v3/tasks/${task.id}.json`)).toBe(true),
      );
      expect((await put(headers, project.id, conn.id, { ...input, syncStatus: false })).status).toBe(200);
    } finally {
      release();
      await checking;
    }
    expect(await statusOf(issue.id)).toBe("new");
    tw.calls.length = 0;
    await dailyJobs();
    expect(tw.calls).toEqual([]);
  });

  it("does not poll a destination without webhooks", async () => {
    const { tw, project, conn } = await filed();
    await makeTeamworkDestination(project.id, conn);
    tw.calls.length = 0;
    await dailyJobs();
    expect(tw.calls).toEqual([]);
  });

  it("marks a rejected connection and skips it on the next run", async () => {
    const { conn } = await filed();
    vi.unstubAllGlobals();
    const tw = fakeTeamwork({ rejectAll: true });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await dailyJobs();
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    await dailyJobs();
    expect(tw.calls).toHaveLength(1);
  });
});

describe("Teamwork to Tellfix", () => {
  it("resolves the report when its task is completed, and reopens it when the task is reopened, reading the task first", async () => {
    const { tw, issue, task, completed, reopened } = await filed();
    task.status = "completed";
    const res = await sendTeamworkEvent(completed!, task);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toBe("resolved");
    expect(await getStore().triage.listEvents(issue.id)).toMatchObject([
      { kind: "status", from: "new", to: "resolved", actorId: null },
    ]);
    expect(tw.calls.some((c) => c.method === "GET" && c.path === `/projects/api/v3/tasks/${task.id}.json`)).toBe(true);

    task.status = "reopened";
    await sendTeamworkEvent(reopened!, task);
    expect(await statusOf(issue.id)).toBe("open");
  });

  it("answers a slow delivery within Teamwork's 5 seconds, and finishes it after", async () => {
    const { tw, issue, task, completed } = await filed();
    let release = () => {};
    tw.control.holdReads = new Promise<void>((resolve) => {
      release = resolve;
    });
    task.status = "completed";
    const started = Date.now();
    const res = await sendTeamworkEvent(completed!, task);
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await statusOf(issue.id)).toBe("new");
    release();
    await vi.waitFor(async () => expect(await statusOf(issue.id)).toBe("resolved"));
  }, 15_000);

  it("goes by the task as it is now, so a late or repeated event changes nothing", async () => {
    const { issue, task, completed } = await filed();
    // Says completed; Teamwork says it isn't.
    await sendTeamworkEvent(completed!, { ...task, status: "completed" });
    await sendTeamworkEvent(completed!, { ...task, status: "completed" });
    expect(await statusOf(issue.id)).toBe("new");
  });

  it("doesn't bounce Tellfix's own change back", async () => {
    const { tw, issue, task, cookie, completed } = await filed();
    await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" });
    await vi.waitFor(() => expect(tw.statusChanges()).toHaveLength(1));
    await sendTeamworkEvent(completed!, task);
    expect((await getStore().issues.get(issue.id))?.closeReason).toBe("wont_fix");
    expect(tw.statusChanges()).toHaveLength(1);
  });

  it("finds the report by the task's id within the destination, not by the address it links", async () => {
    const { tw, project, completed } = await filed();
    // A report whose task's page was linked on an address the site no longer
    // has (a renamed site): the task is still found, and read, by its id.
    const [dest] = await stored.destinations();
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const task = { id: "777", tasklist: TW_LISTS.bugs, name: "Renamed", description: "", status: "completed" as const };
    tw.tasks.set(task.id, task);
    const claim = await getStore().integrations.claimDelivery({
      issueId: issue.id,
      destinationId: dest!.id,
      provider: "teamwork",
      retry: false,
      now: new Date(),
    });
    await getStore().integrations.finishDelivery(claim!, {
      ok: true,
      externalId: task.id,
      url: `https://renamed.teamwork.com/app/tasks/${task.id}`,
    });
    expect((await sendTeamworkEvent(completed!, task)).status).toBe(200);
    expect(await statusOf(issue.id)).toBe("resolved");
    expect(tw.calls.some((c) => c.method === "GET" && c.path === `/projects/api/v3/tasks/${task.id}.json`)).toBe(true);
  });

  it("doesn't move a report of another destination's task with the same id", async () => {
    const first = await filed();
    // Another Team's destination knows a task by the same id.
    const me = await makeUser();
    const project = await makeProject(me.id);
    const conn = await makeTeamworkConnection(me.id, {}, "4242:78");
    const dest = await makeTeamworkDestination(project.id, conn);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const claim = await getStore().integrations.claimDelivery({
      issueId: issue.id,
      destinationId: dest.id,
      provider: "teamwork",
      retry: false,
      now: new Date(),
    });
    await getStore().integrations.finishDelivery(claim!, {
      ok: true,
      externalId: first.task.id,
      url: `${SITE}/app/tasks/${first.task.id}`,
    });
    first.task.status = "completed";
    expect((await sendTeamworkEvent(first.completed!, first.task)).status).toBe(200);
    expect(await statusOf(first.issue.id)).toBe("resolved");
    expect(await statusOf(issue.id)).toBe("new");
  });

  it("keeps syncing both ways while the destination is paused", async () => {
    const { tw, issue, task, completed, project, conn, cookie } = await filed();
    const [dest] = await stored.destinations();
    const paused = await getStore().integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "teamwork",
      config: dest!.config as never,
      enabled: false,
    });
    expect(paused.id).toBe(dest!.id);
    task.status = "completed";
    expect((await sendTeamworkEvent(completed!, task)).status).toBe(200);
    expect(await statusOf(issue.id)).toBe("resolved");
    expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(tw.statusChanges().at(-1)).toBe(`uncomplete ${task.id}`));
    expect(task.status).toBe("reopened");
  });

  it("emails the reporter once when a task completed in Teamwork resolves their report, as a dashboard Resolve does", async () => {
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
    const tw = fakeTeamwork();
    const { me, project, headers } = await setup();
    await getStore().projects.update(project.id, { sendResolutionEmail: true });
    const conn = await makeTeamworkConnection(me.id);
    expect((await put(headers, project.id, conn.id, input)).status).toBe(200);
    const completed = [...tw.hooks.values()].find((h) => h.event === "TASK.COMPLETED")!;
    const reopened = [...tw.hooks.values()].find((h) => h.event === "TASK.REOPENED")!;
    const issue = await makeIssue(project.id, {
      screenshotKey: null,
      metadata: { ...REPORT_METADATA, identity: { id: "7", email: "reporter@example.com" } },
    });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const task = tw.tasks.get(delivery!.externalId!)!;

    task.status = "completed";
    expect((await sendTeamworkEvent(completed, task, undefined, withMail)).status).toBe(200);
    expect(await statusOf(issue.id)).toBe("resolved");
    await vi.waitFor(() => expect(sent.map((m) => m.to)).toEqual(["reporter@example.com"]));
    await vi.waitFor(async () => expect((await getStore().issues.get(issue.id))?.resolutionEmailSentAt).toBeTruthy());

    // Reopened and completed again in Teamwork: no second email.
    task.status = "reopened";
    await sendTeamworkEvent(reopened, task, undefined, withMail);
    expect(await statusOf(issue.id)).toBe("open");
    task.status = "completed";
    await sendTeamworkEvent(completed, task, undefined, withMail);
    expect(await statusOf(issue.id)).toBe("resolved");
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toHaveLength(1);
  });

  it("401s a delivery whose signature isn't the webhook's token's", async () => {
    const { issue, task, completed } = await filed();
    task.status = "completed";
    expect((await sendTeamworkEvent(completed!, task, sign("not-the-token", "{}"))).status).toBe(401);
    expect((await sendTeamworkEvent(completed!, task, "")).status).toBe(401);
    // Signed for another address's key: refused too.
    const other = teamworkWebhookToken(settings(), "c", "p", newWebhookKey());
    expect((await sendTeamworkEvent({ ...completed!, token: other }, task)).status).toBe(401);
    expect(await statusOf(issue.id)).toBe("new");
  });

  it("410s an address whose key isn't the destination's once it is old; one being saved gets a 200", async () => {
    const { conn, project, task, completed } = await filed();
    const at = (key: string) => ({
      ...completed!,
      url: `${testEnv.PUBLIC_API_URL}/webhooks/teamwork/${conn.id}/${project.id}/${key}`,
      token: teamworkWebhookToken(settings(), conn.id, project.id, key),
    });
    expect(
      (await sendTeamworkEvent(at(`${(Date.now() - 3_600_000).toString(36)}-${"0".repeat(32)}`), task)).status,
    ).toBe(410);
    expect((await sendTeamworkEvent(at(newWebhookKey()), task)).status).toBe(200);
  });

  it("ignores other events and tasks Tellfix didn't file", async () => {
    const { tw, issue, task, completed } = await filed();
    task.status = "completed";
    expect((await sendTeamworkEvent({ ...completed!, event: "TASK.UPDATED" }, task)).status).toBe(200);
    expect(await statusOf(issue.id)).toBe("new");
    tw.tasks.set("999", { id: "999", tasklist: TW_LISTS.bugs, name: "Theirs", description: "", status: "completed" });
    expect((await sendTeamworkEvent(completed!, { id: "999", name: "Theirs", status: "completed" })).status).toBe(200);
    expect(await statusOf(issue.id)).toBe("new");
  });

  it("answers 200 for a deleted task, so Teamwork keeps the webhook", async () => {
    const { tw, issue, task, completed } = await filed();
    tw.tasks.delete(task.id);
    expect((await sendTeamworkEvent(completed!, task)).status).toBe(200);
    expect(await statusOf(issue.id)).toBe("new");
  });

  it("marks the connection, and answers 200, when the token has been revoked", async () => {
    const { conn, task, completed } = await filed();
    vi.unstubAllGlobals();
    fakeTeamwork({ rejectAll: true });
    expect((await sendTeamworkEvent(completed!, task)).status).toBe(200);
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("does nothing with sync off, even through a webhook the destination still names", async () => {
    const { tw, issue, task, completed, project, conn } = await filed();
    // A destination saved with sync off but still naming its webhooks, as a
    // save that failed to remove them would leave it.
    const [dest] = await stored.destinations();
    if (dest?.provider !== "teamwork") throw new Error("no destination");
    await getStore().integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "teamwork",
      config: { ...dest.config, syncStatus: false },
      enabled: true,
    });
    task.status = "completed";
    expect((await sendTeamworkEvent(completed!, task)).status).toBe(200);
    expect(await statusOf(issue.id)).toBe("new");
    expect(tw.hooks.size).toBe(2);
  });
});
