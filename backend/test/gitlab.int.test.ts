import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { createApp } from "../src/create-app.ts";
import { resolveDeps, type AppDeps } from "../src/deps.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { gitlabAccess, gitlabHookSecret, gitlabPkce, SYNC_NEEDS_MAINTAINER } from "../src/integrations/gitlab.ts";
import { pushStatusEverywhere } from "../src/integrations/syncs.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { stored } from "./harness.ts";
import {
  addMember,
  authCookie,
  GITLAB_CONFIG,
  makeGitlabConnection,
  makeGitlabDestination,
  makeIssue,
  makeLinearConnection,
  makeLinearDestination,
  makeProject,
  makeUser,
  REPORT_METADATA,
  settled,
  teamOf,
} from "./helpers.ts";
import {
  DOCS,
  fakeGitlab,
  GITLAB_REFRESH,
  GITLAB_TOKEN,
  issueEvent,
  OAUTH_USER,
  OWN_SERVER,
  OWN_TOKEN,
  OWN_USER,
  WEB,
} from "./gitlab-fake.ts";
import { fakeLinear, sendLinearEvent } from "./linear-fake.ts";

vi.mock("../src/lib/transcription.ts", () => ({
  transcribeAudio: vi.fn(),
  transcriptionEnabled: () => false,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

// The backend as configured, but calling a Team's own GitLab with the global
// fetch the fake stubs, instead of over a socket of its own (pinnedFetch,
// which webhook-fetch.test.ts covers), and with every host name resolving
// to a public address unless a test says otherwise.
const { integrations: configured = {}, ...options } = fromEnv();
const viaGlobalFetch = ((input: string | URL | Request, init?: RequestInit) =>
  globalThis.fetch(input, init)) as typeof fetch;
const settings = { ...configured.gitlab!, fetch: viaGlobalFetch, resolveHost: async () => ["203.0.113.10"] };
const input: AppDeps = { ...options, integrations: { ...configured, gitlab: settings } };
const app = createApp(input);
const deps = resolveDeps(input);
const pushToGitlab = (before: IssueStatus, issue: Parameters<typeof pushStatusEverywhere>[2]) =>
  pushStatusEverywhere(deps, before, issue);

const JSON_HEADERS = { "content-type": "application/json" };
const DASHBOARD = testEnv.DASHBOARD_ORIGIN ?? "http://localhost:5173";
const CALLBACK = `${testEnv.PUBLIC_API_URL}/api/integrations/gitlab/callback`;

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string, on = app) {
  return on.request("/api/integrations/gitlab/install", {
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
  return app.request(`/api/integrations/gitlab/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

function pasteToken(headers: Record<string, string>, body: Record<string, unknown>, on = app) {
  return on.request("/api/integrations/gitlab/token", { method: "POST", headers, body: JSON.stringify(body) });
}

/** The access token a connection holds now, refreshed or not. */
async function tokenOf(connectionId: string) {
  const conn = (await getStore().integrations.getConnection(connectionId))!;
  return (await gitlabAccess(settings, getStore().integrations, conn)).token;
}

function saveDestination(projectId: string, headers: Record<string, string>, body: unknown) {
  return app.request(`/api/projects/${projectId}/destinations/gitlab`, {
    method: "PUT",
    headers,
    body: JSON.stringify(body),
  });
}

const CONFIG_INPUT = { projectId: WEB.id, labels: ["bug"], featureLabels: ["feature"] };

function sendEvent(connectionId: string, payload: unknown, token: string | undefined, event = "Issue Hook") {
  return app.request(`/webhooks/gitlab/${connectionId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gitlab-event": event,
      ...(token !== undefined && { "x-gitlab-token": token }),
    },
    body: JSON.stringify(payload),
  });
}

describe("GET /api/integrations", () => {
  it("reports GitLab as available with sign-in to gitlab.com, and a connection without its tokens", async () => {
    const { me, cookie } = await setup();
    await makeGitlabConnection(me.id);
    const res = await app.request(`/api/integrations?teamId=${await teamOf(me.id)}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { gitlab: unknown; connections: unknown[] };
    expect(body.gitlab).toEqual({ available: true, oauth: true, url: "https://gitlab.com" });
    expect(body.connections).toMatchObject([
      { provider: "gitlab", label: "@ana on gitlab.com", auth: "oauth", status: "active" },
    ]);
    expect(raw).not.toContain("credentials");
    expect(raw).not.toContain(GITLAB_TOKEN);
  });

  it("without an OAuth app, offers only the token path", async () => {
    const { clientId: _id, clientSecret: _secret, ...tokenOnly } = settings;
    const without = createApp({ ...input, integrations: { ...configured, gitlab: tokenOnly } });
    fakeGitlab();
    const { me, project, cookie, headers } = await setup();
    const res = await without.request(`/api/integrations?teamId=${await teamOf(me.id)}`, { headers: { cookie } });
    expect(((await res.json()) as { gitlab: unknown }).gitlab).toEqual({
      available: true,
      oauth: false,
      url: "https://gitlab.com",
    });
    expect((await startInstall(cookie, project.id, without)).status).toBe(503);
    const pasted = await pasteToken(headers, { teamId: project.teamId, url: OWN_SERVER, token: OWN_TOKEN }, without);
    expect(pasted.status).toBe(201);
  });
});

describe("connecting gitlab.com", () => {
  it("sends the browser to GitLab with the api scope, a signed state, and a PKCE challenge", async () => {
    const { me, project, cookie } = await setup();
    const res = await startInstall(cookie, project.id);
    expect(res.status).toBe(200);
    const url = new URL(((await res.json()) as { url: string }).url);
    expect(url.origin + url.pathname).toBe("https://gitlab.com/oauth/authorize");
    const state = url.searchParams.get("state")!;
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: testEnv.GITLAB_CLIENT_ID,
      redirect_uri: CALLBACK,
      response_type: "code",
      scope: "api",
      code_challenge: (await gitlabPkce(testEnv.AUTH_SECRET!, state)).challenge,
      code_challenge_method: "S256",
    });
    expect(url.toString()).not.toContain(testEnv.GITLAB_CLIENT_SECRET);
    expect(JSON.parse(verify(state, testEnv.AUTH_SECRET!)!)).toMatchObject({
      uid: me.id,
      teamId: project.teamId,
      projectId: project.id,
      provider: "gitlab",
    });
  });

  it("is for an admin of the project's Team", async () => {
    const { project } = await setup();
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code with the PKCE verifier, seals the tokens, and stores the user as a connection", async () => {
    const gl = fakeGitlab();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    const res = await callback(cookie, { code: "good-code", state });
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?gitlab=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "gitlab",
      externalId: `gitlab.com:${OAUTH_USER.id}`,
      label: "@ana on gitlab.com",
      auth: "oauth",
    });
    expect(String(conn?.credentials)).not.toContain(GITLAB_TOKEN);
    expect(String(conn?.credentials)).not.toContain(GITLAB_REFRESH);
    expect(await tokenOf(conn!.id)).toBe(GITLAB_TOKEN);
    expect(gl.calls[0]).toMatchObject({
      path: "/oauth/token",
      body: {
        grant_type: "authorization_code",
        code: "good-code",
        redirect_uri: CALLBACK,
        code_verifier: (await gitlabPkce(testEnv.AUTH_SECRET!, state)).verifier,
      },
    });
  });

  it("sends the browser back saying so when cancelled or failed, and refuses a forged state", async () => {
    fakeGitlab();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    const cancelled = await callback(cookie, { error: "access_denied", state });
    expect(cancelled.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?gitlab=cancelled`);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = await callback(cookie, { code: "bad-code", state });
    error.mockRestore();
    expect(bad.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?gitlab=error`);
    expect((await callback(cookie, { code: "good-code", state: `${state}x` })).status).toBe(400);
    expect(await stored.connections(project.teamId)).toEqual([]);
  });
});

describe("connecting a GitLab server of the Team's own", () => {
  it("tries the token, then keeps the server and token sealed as a connection", async () => {
    const gl = fakeGitlab();
    const { project, headers } = await setup();
    const res = await pasteToken(headers, {
      teamId: project.teamId,
      url: "gitlab.acme.test/acme/web",
      token: OWN_TOKEN,
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      provider: "gitlab",
      label: "@project_7_bot on gitlab.acme.test",
      auth: "pat",
    });
    const [conn] = await stored.connections(project.teamId);
    expect(conn?.externalId).toBe(`gitlab.acme.test:${OWN_USER.id}`);
    expect(String(conn?.credentials)).not.toContain(OWN_TOKEN);
    expect(await tokenOf(conn!.id)).toBe(OWN_TOKEN);
    expect(gl.calls.map((c) => `${c.host}${c.path}`)).toEqual([
      "gitlab.acme.test/user",
      "gitlab.acme.test/personal_access_tokens/self",
    ]);
  });

  it("refuses a token GitLab rejects, or one without the api scope", async () => {
    fakeGitlab({ scopes: ["read_api"] });
    const { project, headers } = await setup();
    const wrong = await pasteToken(headers, { teamId: project.teamId, url: OWN_SERVER, token: "glpat-wrong" });
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { error: string }).error).toMatch(/rejected the token/);
    const readOnly = await pasteToken(headers, { teamId: project.teamId, url: OWN_SERVER, token: OWN_TOKEN });
    expect(readOnly.status).toBe(400);
    expect(((await readOnly.json()) as { error: string }).error).toMatch(/api scope/);
    expect(await stored.connections(project.teamId)).toEqual([]);
  });

  it("refuses a local or private address, as webhook URLs are, before calling it", async () => {
    const gl = fakeGitlab();
    const { project, headers } = await setup();
    for (const url of [
      "http://gitlab.acme.test",
      "https://localhost",
      "https://10.0.0.8",
      "https://169.254.169.254",
      "not a url at all",
    ]) {
      const res = await pasteToken(headers, { teamId: project.teamId, url, token: OWN_TOKEN });
      expect(res.status, url).toBe(400);
    }
    const internal = createApp({
      ...input,
      integrations: { ...configured, gitlab: { ...settings, resolveHost: async () => ["10.1.2.3"] } },
    });
    const res = await pasteToken(headers, { teamId: project.teamId, url: OWN_SERVER, token: OWN_TOKEN }, internal);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/public https address/);
    expect(gl.calls).toEqual([]);
  });

  it("is for an admin of the Team", async () => {
    fakeGitlab();
    const { project } = await setup();
    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    const res = await pasteToken(
      { cookie: await authCookie(member.id), ...JSON_HEADERS },
      { teamId: project.teamId, url: OWN_SERVER, token: OWN_TOKEN },
    );
    expect(res.status).toBe(403);
  });
});

describe("the project picker", () => {
  it("lists the projects the user can file into, with their role", async () => {
    const gl = fakeGitlab();
    const { me, cookie } = await setup();
    const conn = await makeGitlabConnection(me.id);
    const res = await app.request(`/api/integrations/connections/${conn.id}/gitlab-projects?search=web`, {
      headers: { cookie },
    });
    expect(await res.json()).toEqual([
      {
        id: WEB.id,
        name: "acme / web",
        pathWithNamespace: WEB.path,
        webUrl: "https://gitlab.com/acme/web",
        accessLevel: 40,
      },
    ]);
    expect(new URL(`https://x${gl.calls[0]!.path}`).searchParams.get("min_access_level")).toBe("30");
  });

  it("marks the connection when GitLab rejects its token, and answers 409 (never 401)", async () => {
    fakeGitlab({ rejectAll: true });
    const { me, cookie } = await setup();
    const conn = await makeGitlabConnection(me.id, { server: OWN_SERVER, user: OWN_USER });
    const res = await app.request(`/api/integrations/connections/${conn.id}/gitlab-projects`, { headers: { cookie } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });
});

describe("saving a GitLab destination", () => {
  it("checks the project, and adds a webhook for sync with a secret token of its own", async () => {
    const gl = fakeGitlab();
    const { me, project, headers } = await setup();
    const conn = await makeGitlabConnection(me.id);
    const res = await saveDestination(project.id, headers, {
      connectionId: conn.id,
      config: { ...CONFIG_INPUT, labels: ["bug", "bug"] },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { config: unknown; notice?: string };
    expect(body.notice).toBeUndefined();
    expect(body.config).toEqual({ ...GITLAB_CONFIG, hook: { id: 100 } });
    expect(gl.hooks).toEqual([
      {
        id: 100,
        project: WEB.id,
        body: expect.objectContaining({
          url: `${testEnv.PUBLIC_API_URL}/webhooks/gitlab/${conn.id}`,
          token: await gitlabHookSecret(settings, conn.id, WEB.id),
          issues_events: true,
          confidential_issues_events: true,
          push_events: false,
          enable_ssl_verification: true,
        }),
      },
    ]);
  });

  it("keeps the hook when saved again on the same project, and moves it when the project changes or sync goes off", async () => {
    const gl = fakeGitlab();
    const { me, project, headers } = await setup();
    const conn = await makeGitlabConnection(me.id);
    await saveDestination(project.id, headers, { connectionId: conn.id, config: CONFIG_INPUT });
    const again = await saveDestination(project.id, headers, {
      connectionId: conn.id,
      config: { ...CONFIG_INPUT, confidential: true },
    });
    expect(((await again.json()) as { config: unknown }).config).toMatchObject({
      confidential: true,
      hook: { id: 100 },
    });
    expect(gl.hooks).toMatchObject([{ id: 100, body: { confidential_issues_events: true } }]);

    const off = await saveDestination(project.id, headers, {
      connectionId: conn.id,
      config: { ...CONFIG_INPUT, syncStatus: false },
    });
    expect(((await off.json()) as { config: { hook?: unknown } }).config.hook).toBeUndefined();
    expect(gl.hooks).toEqual([]);
  });

  it("saves with sync off, and says why, when the user isn't a Maintainer of the project", async () => {
    const gl = fakeGitlab();
    const { me, project, headers } = await setup();
    const conn = await makeGitlabConnection(me.id);
    const res = await saveDestination(project.id, headers, {
      connectionId: conn.id,
      config: { ...CONFIG_INPUT, projectId: DOCS.id },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { config: unknown; notice?: string };
    expect(body.config).toEqual({
      project: { id: DOCS.id, pathWithNamespace: DOCS.path },
      labels: ["bug"],
      featureLabels: ["feature"],
      syncStatus: false,
    });
    expect(body.notice).toBe(SYNC_NEEDS_MAINTAINER);
    expect(gl.calls.some((c) => c.path.endsWith("/hooks"))).toBe(false);
  });

  it("422s a project Tellfix can't see, and a label with a comma", async () => {
    fakeGitlab();
    const { me, project, headers } = await setup();
    const conn = await makeGitlabConnection(me.id);
    expect(
      (
        await saveDestination(project.id, headers, {
          connectionId: conn.id,
          config: { ...CONFIG_INPUT, projectId: 999 },
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await saveDestination(project.id, headers, {
          connectionId: conn.id,
          config: { ...CONFIG_INPUT, labels: ["a,b"] },
        })
      ).status,
    ).toBe(400);
    expect(await stored.destinations()).toEqual([]);
  });

  it("removes the hook when the destination is removed", async () => {
    const gl = fakeGitlab();
    const { me, project, headers } = await setup();
    const conn = await makeGitlabConnection(me.id);
    await saveDestination(project.id, headers, { connectionId: conn.id, config: CONFIG_INPUT });
    expect(gl.hooks).toHaveLength(1);
    // Naming another connection removes neither the destination nor its hook.
    const other = await app.request(`/api/projects/${project.id}/destinations/gitlab?connectionId=someone-else`, {
      method: "DELETE",
      headers,
    });
    expect(other.status).toBe(200);
    expect(gl.hooks).toHaveLength(1);
    expect(await stored.destinations()).toHaveLength(1);
    const res = await app.request(`/api/projects/${project.id}/destinations/gitlab`, { method: "DELETE", headers });
    expect(res.status).toBe(200);
    expect(gl.hooks).toEqual([]);
    expect(await stored.destinations()).toEqual([]);
  });

  it("removes the hook it just made when the destination can't be saved, while keeping an existing one", async () => {
    const gl = fakeGitlab();
    const { me, project, headers } = await setup();
    const conn = await makeGitlabConnection(me.id);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = vi
      .spyOn(getStore().integrations, "saveDestination")
      .mockRejectedValueOnce(new Error("database went away"));
    const res = await saveDestination(project.id, headers, { connectionId: conn.id, config: CONFIG_INPUT });
    expect(res.status).toBe(500);
    expect(gl.calls.some((c) => c.method === "POST" && c.path.endsWith("/hooks"))).toBe(true);
    expect(gl.calls.some((c) => c.method === "DELETE" && c.path.includes("/hooks/"))).toBe(true);
    expect(gl.hooks).toEqual([]);

    // Updating an existing destination keeps its hook if saving the update fails.
    expect((await saveDestination(project.id, headers, { connectionId: conn.id, config: CONFIG_INPUT })).status).toBe(
      200,
    );
    expect(gl.hooks).toHaveLength(1);
    const keptId = gl.hooks[0]!.id;
    failing.mockRejectedValueOnce(new Error("database went away"));
    const update = await saveDestination(project.id, headers, {
      connectionId: conn.id,
      config: { ...CONFIG_INPUT, confidential: true },
    });
    expect(update.status).toBe(500);
    expect(gl.hooks.map((h) => h.id)).toEqual([keptId]);
    failing.mockRestore();
    error.mockRestore();
  });

  it("marks the connection when its token is rejected on save", async () => {
    fakeGitlab({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeGitlabConnection(me.id);
    const res = await saveDestination(project.id, headers, { connectionId: conn.id, config: CONFIG_INPUT });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "GitLab rejected the token. Connect GitLab again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
  });

  it("removes the hook when the connection is disconnected", async () => {
    const gl = fakeGitlab();
    const { me, project, headers } = await setup();
    const conn = await makeGitlabConnection(me.id);
    await saveDestination(project.id, headers, { connectionId: conn.id, config: CONFIG_INPUT });
    expect(gl.hooks).toHaveLength(1);
    const res = await app.request(`/api/integrations/connections/${conn.id}`, { method: "DELETE", headers });
    expect(res.status).toBe(200);
    expect(gl.hooks).toEqual([]);
    expect(await stored.destinations()).toEqual([]);
  });
});

describe("filing reports in GitLab", () => {
  async function connected(opts: { server?: boolean; expiresAt?: number; syncStatus?: boolean } = {}) {
    const { me, project, cookie } = await setup();
    const conn = opts.server
      ? await makeGitlabConnection(me.id, { server: OWN_SERVER, user: OWN_USER })
      : await makeGitlabConnection(me.id, { ...(opts.expiresAt !== undefined && { expiresAt: opts.expiresAt }) });
    await makeGitlabDestination(project.id, conn.id, {
      config: {
        ...GITLAB_CONFIG,
        ...(opts.syncStatus !== undefined && { syncStatus: opts.syncStatus }),
        hook: { id: 100 },
      },
    });
    return { me, project, cookie, conn };
  }

  it("uploads the screenshot to the project and files the shared Markdown with it inline", async () => {
    const gl = fakeGitlab();
    const { project } = await connected();
    const fd = new FormData();
    fd.append(
      "json",
      JSON.stringify({
        projectKey: project.key,
        kind: "bug",
        text: "Totals are wrong on the invoice",
        metadata: REPORT_METADATA,
      }),
    );
    fd.append("screenshot", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "s.png", { type: "image/png" }));
    const res = await app.request("/ingest", { method: "POST", body: fd });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const [delivery] = await settled(id);
    expect(delivery).toMatchObject({
      provider: "gitlab",
      status: "sent",
      externalId: "gitlab.com:7:1",
      externalUrl: "https://gitlab.com/acme/web/-/issues/1",
    });

    const upload = gl.calls.find((c) => c.path === "/projects/7/uploads")!;
    expect(upload.authorization).toBe(`Bearer ${GITLAB_TOKEN}`);
    expect(String(upload.body)).toContain('filename="screenshot.png"');
    const [issue] = gl.issues;
    expect(issue?.body).toMatchObject({ title: "Totals are wrong on the invoice", labels: "bug" });
    const description = String(issue?.body.description);
    expect(description).toMatch(/!\[Screenshot\]\(\/uploads\/hash0\/screenshot\.png\)/);
    expect(description).toContain("TypeError: total is undefined");
    expect(description).toContain("[Open in Tellfix]");
    expect(description).not.toContain("/f/");
  });

  it("files a feature request with its own labels, on a server of the Team's own", async () => {
    const gl = fakeGitlab();
    const { project } = await connected({ server: true });
    const issue = await makeIssue(project.id, { kind: "feature", text: "Dark mode please", screenshotKey: null });
    const [delivery] = await deliverIssue(deps, issue.id);
    expect(delivery).toMatchObject({ status: "sent", externalUrl: `${OWN_SERVER}/acme/web/-/issues/1` });
    expect(gl.issues[0]?.body).toMatchObject({ labels: "feature" });
    expect(gl.calls.at(-1)).toMatchObject({ host: "gitlab.acme.test", authorization: `Bearer ${OWN_TOKEN}` });
  });

  it("records GitLab's reason when it refuses, and Retry files it", async () => {
    fakeGitlab({ refuseCreate: "title is too long" });
    const { project, cookie } = await connected();
    const issue = await makeIssue(project.id, { text: "Broken", screenshotKey: null });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const [failed] = await deliverIssue(deps, issue.id);
    error.mockRestore();
    expect(failed).toMatchObject({ provider: "gitlab", status: "failed", error: "title is too long" });

    fakeGitlab();
    const retry = await app.request(`/api/issues/${issue.id}/deliveries`, {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ provider: "gitlab" }),
    });
    expect(retry.status).toBe(200);
    expect(await settled(issue.id)).toMatchObject([{ provider: "gitlab", status: "sent", attempts: 2 }]);
  });

  it("refreshes a gitlab.com token about to expire, and keeps the new pair", async () => {
    const gl = fakeGitlab();
    const { project, conn } = await connected({ expiresAt: Date.now() + 60_000 });
    const issue = await makeIssue(project.id, { text: "Broken", screenshotKey: null });
    const [delivery] = await deliverIssue(deps, issue.id);
    expect(delivery).toMatchObject({ status: "sent" });
    const [refresh, create] = gl.calls;
    expect(refresh).toMatchObject({
      path: "/oauth/token",
      body: { grant_type: "refresh_token", refresh_token: GITLAB_REFRESH },
    });
    expect(create).toMatchObject({ path: "/projects/7/issues", authorization: "Bearer gl-oauth-refreshed-1" });
    expect(await tokenOf(conn.id)).toBe("gl-oauth-refreshed-1");
    expect(gl.calls.filter((c) => c.path === "/oauth/token")).toHaveLength(1);
  });

  it("keeps the refresh that landed first when two run at once", async () => {
    fakeGitlab();
    const { conn } = await connected({ expiresAt: Date.now() - 1 });
    const results = await Promise.allSettled([tokenOf(conn.id), tokenOf(conn.id)]);
    const tokens = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    // GitLab ends the old refresh token with the first refresh, so the second
    // takes the first one's saved pair rather than refreshing again.
    expect(tokens).toEqual(["gl-oauth-refreshed-1", "gl-oauth-refreshed-1"]);
    expect(await tokenOf(conn.id)).toBe("gl-oauth-refreshed-1");
  });

  it("stops sending until reconnected when GitLab won't refresh, or rejects a pasted token", async () => {
    fakeGitlab({ rejectRefresh: true });
    const { project, conn } = await connected({ expiresAt: Date.now() - 1 });
    const issue = await makeIssue(project.id, { text: "Broken", screenshotKey: null });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const [failed] = await deliverIssue(deps, issue.id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "GitLab rejected the token. Connect GitLab again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

    fakeGitlab({ rejectAll: true });
    const own = await connected({ server: true });
    const other = await makeIssue(own.project.id, { text: "Broken", screenshotKey: null });
    expect((await deliverIssue(deps, other.id))[0]).toMatchObject({ status: "failed" });
    error.mockRestore();
    expect((await getStore().integrations.getConnection(own.conn.id))?.status).toBe("needs_reauth");
  });

  it("sends a test report from Settings", async () => {
    const gl = fakeGitlab();
    const { project, cookie } = await connected();
    const res = await app.request(`/api/projects/${project.id}/destinations/gitlab/test`, {
      method: "POST",
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ externalId: "gitlab.com:7:1", url: "https://gitlab.com/acme/web/-/issues/1" });
    expect(String(gl.issues[0]?.body.title)).toBe("Test report from Tellfix");
  });

  describe("status, Tellfix to GitLab", () => {
    function triage(issueId: string, cookie: string, body: unknown) {
      return app.request(`/api/issues/${issueId}`, {
        method: "PATCH",
        headers: { cookie, ...JSON_HEADERS },
        body: JSON.stringify(body),
      });
    }

    it("closes the issue on resolve or close, and reopens it on reopen", async () => {
      const gl = fakeGitlab();
      const { project, cookie } = await connected();
      const issue = await makeIssue(project.id, { text: "Broken", screenshotKey: null });
      const [delivery] = await deliverIssue(deps, issue.id);
      const url = delivery!.externalUrl!;

      expect((await triage(issue.id, cookie, { status: "resolved" })).status).toBe(200);
      await vi.waitFor(() => expect(gl.stateOf(url)).toBe("closed"));
      expect((await triage(issue.id, cookie, { status: "open" })).status).toBe(200);
      await vi.waitFor(() => expect(gl.stateOf(url)).toBe("opened"));
      expect((await triage(issue.id, cookie, { status: "closed", closeReason: "wont_fix" })).status).toBe(200);
      await vi.waitFor(() => expect(gl.stateOf(url)).toBe("closed"));
      expect(gl.stateEvents()).toEqual(["close", "reopen", "close"]);
    });

    it("leaves GitLab alone for a change within one side, an issue already there, or with sync off", async () => {
      const gl = fakeGitlab();
      const { project } = await connected();
      const issue = await makeIssue(project.id, { text: "Broken", screenshotKey: null });
      const [delivery] = await deliverIssue(deps, issue.id);
      const row = (await getStore().issues.get(issue.id))!;
      await pushToGitlab("new", { ...row, status: "in_progress" });
      gl.set(delivery!.externalUrl!, "closed");
      await getStore().triage.apply([issue.id], { status: "resolved" }, null);
      await pushToGitlab("new", (await getStore().issues.get(issue.id))!);
      expect(gl.stateEvents()).toEqual([]);

      const off = await connected({ syncStatus: false });
      const other = await makeIssue(off.project.id, { text: "Broken", screenshotKey: null });
      await deliverIssue(deps, other.id);
      await getStore().triage.apply([other.id], { status: "resolved" }, null);
      await pushToGitlab("new", (await getStore().issues.get(other.id))!);
      expect(gl.stateEvents()).toEqual([]);
    });
  });

  describe("status, GitLab to Tellfix", () => {
    async function filed(opts: { syncStatus?: boolean } = {}) {
      const gl = fakeGitlab();
      const { project, conn } = await connected(opts);
      const issue = await makeIssue(project.id, { text: "Broken", screenshotKey: null });
      const [delivery] = await deliverIssue(deps, issue.id);
      const secret = await gitlabHookSecret(settings, conn.id, WEB.id);
      return { gl, issue, conn, url: delivery!.externalUrl!, secret };
    }
    const statusOf = async (id: string) => (await getStore().issues.get(id))?.status;

    it("resolves the report when the issue is closed, and reopens it when it is reopened", async () => {
      const { gl, issue, conn, url, secret } = await filed();
      gl.set(url, "closed");
      const res = await sendEvent(conn.id, issueEvent(url, "close"), secret);
      expect(res.status).toBe(200);
      expect(await statusOf(issue.id)).toBe("resolved");

      gl.set(url, "opened");
      await sendEvent(conn.id, issueEvent(url, "reopen"), secret, "Confidential Issue Hook");
      expect(await statusOf(issue.id)).toBe("open");
    });

    it("finds the report by project and number, after the project was renamed", async () => {
      const { gl, issue, conn, url, secret } = await filed();
      gl.set(url, "closed");
      const moved = { ...issueEvent(url, "close"), project: { id: WEB.id, path_with_namespace: "acme-co/web" } };
      moved.object_attributes.url = "https://gitlab.com/acme-co/web/-/issues/1";
      expect((await sendEvent(conn.id, moved, secret)).status).toBe(200);
      expect(await statusOf(issue.id)).toBe("resolved");
    });

    it("refuses an event without the hook's token, or with another project's", async () => {
      const { gl, issue, conn, url } = await filed();
      gl.set(url, "closed");
      expect((await sendEvent(conn.id, issueEvent(url, "close"), undefined)).status).toBe(401);
      expect((await sendEvent(conn.id, issueEvent(url, "close"), "wrong")).status).toBe(401);
      const docsToken = await gitlabHookSecret(settings, conn.id, DOCS.id);
      expect((await sendEvent(conn.id, issueEvent(url, "close"), docsToken)).status).toBe(401);
      expect((await sendEvent("no-such-connection", issueEvent(url, "close"), "x")).status).toBe(404);
      expect(await statusOf(issue.id)).toBe("new");
    });

    it("answers 200 and changes nothing for other events, other issues, or with sync off", async () => {
      const { gl, issue, conn, url, secret } = await filed();
      gl.set(url, "closed");
      const before = gl.calls.length;
      expect((await sendEvent(conn.id, issueEvent(url, "update"), secret)).status).toBe(200);
      expect((await sendEvent(conn.id, issueEvent(url, "close"), secret, "Push Hook")).status).toBe(200);
      expect(
        (await sendEvent(conn.id, issueEvent("https://gitlab.com/acme/web/-/issues/99", "close"), secret)).status,
      ).toBe(200);
      expect(await statusOf(issue.id)).toBe("new");
      expect(gl.calls.length).toBe(before);

      const off = await filed({ syncStatus: false });
      off.gl.set(off.url, "closed");
      expect((await sendEvent(off.conn.id, issueEvent(off.url, "close"), off.secret)).status).toBe(200);
      expect(await statusOf(off.issue.id)).toBe("new");
    });

    it("doesn't bounce a change Tellfix made back to the report", async () => {
      const { gl, issue, conn, url, secret } = await filed();
      await getStore().triage.apply([issue.id], { status: "closed", closeReason: "duplicate" }, null);
      await pushToGitlab("new", (await getStore().issues.get(issue.id))!);
      expect(gl.stateOf(url)).toBe("closed");
      await sendEvent(conn.id, issueEvent(url, "close"), secret);
      const row = await getStore().issues.get(issue.id);
      expect([row?.status, row?.closeReason]).toEqual(["closed", "duplicate"]);
    });
  });
});

describe("GitLab and Linear together", () => {
  it("moves the other when one moves, never back to where the change came from", async () => {
    const gl = fakeGitlab();
    const linear = fakeLinear();
    const { me, project } = await setup();
    const conn = await makeGitlabConnection(me.id);
    await makeGitlabDestination(project.id, conn.id, { config: { ...GITLAB_CONFIG, hook: { id: 100 } } });
    await makeLinearDestination(project.id, (await makeLinearConnection(me.id)).id);
    const issue = await makeIssue(project.id, { text: "Broken", screenshotKey: null });
    const deliveries = await deliverIssue(deps, issue.id);
    expect(deliveries.map((d) => [d.provider, d.status]).sort()).toEqual([
      ["gitlab", "sent"],
      ["linear", "sent"],
    ]);
    const url = deliveries.find((d) => d.provider === "gitlab")!.externalUrl!;
    const linearId = deliveries.find((d) => d.provider === "linear")!.externalId!;
    const statusOf = async () => (await getStore().issues.get(issue.id))?.status;

    // Closed in GitLab: the report resolves and the Linear issue moves to
    // done; GitLab isn't asked to close it again.
    gl.set(url, "closed");
    const secret = await gitlabHookSecret(settings, conn.id, WEB.id);
    expect((await sendEvent(conn.id, issueEvent(url, "close"), secret)).status).toBe(200);
    expect(await statusOf()).toBe("resolved");
    await vi.waitFor(() => expect(linear.moves()).toEqual(["st-done"]));
    expect(gl.stateEvents()).toEqual([]);

    // Reopened in Linear: the report reopens and the GitLab issue reopens;
    // Linear isn't moved again.
    linear.move(linearId, "st-todo");
    const res = await sendLinearEvent(
      { type: "Issue", action: "update", data: { id: linearId }, updatedFrom: { stateId: "st-done" } },
      { to: app },
    );
    expect(res.status).toBe(200);
    expect(await statusOf()).toBe("open");
    await vi.waitFor(() => expect(gl.stateEvents()).toEqual(["reopen"]));
    expect(linear.moves()).toEqual(["st-done"]);
  });
});
