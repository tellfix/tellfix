import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { resolveDeps } from "../src/deps.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { openToken, sealToken } from "../src/integrations/tokens.ts";
import { verify } from "../src/lib/signed.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { fakeGithub } from "./github-fake.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeConnection,
  makeDestination,
  makeIssue,
  makeProject,
  makeSlackConnection,
  makeSlackDestination,
  makeUser,
  REPORT_METADATA,
  settled,
  SLACK_CONFIG,
  teamOf,
} from "./helpers.ts";
import { fakeSlack, SLACK_TOKEN } from "./slack-fake.ts";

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

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS } };
}

function startInstall(cookie: string, projectId: string) {
  return app.request("/api/integrations/slack/install", {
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
  return app.request(`/api/integrations/slack/callback?${new URLSearchParams(params)}`, { headers: { cookie } });
}

/** Everything a message says, as one string to search. */
const said = (message: unknown) => JSON.stringify(message);

describe("GET /api/integrations", () => {
  it("reports Slack as available, and a Slack connection without its token", async () => {
    const { me, cookie } = await setup();
    await makeSlackConnection(me.id);

    const res = await app.request(`/api/integrations?teamId=${await teamOf(me.id)}`, { headers: { cookie } });
    const raw = await res.text();
    const body = JSON.parse(raw) as { slack: { available: boolean }; connections: unknown[] };
    expect(body.slack).toEqual({ available: true });
    expect(body.connections).toMatchObject([{ provider: "slack", label: "Acme", auth: "oauth", status: "active" }]);
    expect(raw).not.toContain("credentials");
    expect(raw).not.toContain(SLACK_TOKEN);
  });

  it("says Slack isn't available on a deployment without a Slack app", async () => {
    const { integrations: { slack: _slack, ...integrations } = {}, ...options } = fromEnv();
    const without = createApp({ ...options, integrations });
    const { me, project, cookie, headers } = await setup();

    const res = await without.request(`/api/integrations?teamId=${await teamOf(me.id)}`, { headers: { cookie } });
    expect(((await res.json()) as { slack: unknown }).slack).toEqual({ available: false });
    const install = await without.request("/api/integrations/slack/install", {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(install.status).toBe(503);
  });
});

describe("installing the Slack app", () => {
  it("builds Slack's authorize URL with the bot scopes and a signed state", async () => {
    const { me, project, cookie } = await setup();

    const res = await startInstall(cookie, project.id);
    expect(res.status).toBe(200);
    const url = new URL(((await res.json()) as { url: string }).url);
    expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(url.searchParams.get("client_id")).toBe(testEnv.SLACK_CLIENT_ID);
    expect(url.searchParams.get("scope")).toBe("chat:write,chat:write.public,channels:read,groups:read");
    expect(url.searchParams.get("redirect_uri")).toBe(`${testEnv.PUBLIC_API_URL}/api/integrations/slack/callback`);
    // The secret stays on the server.
    expect(url.toString()).not.toContain(testEnv.SLACK_CLIENT_SECRET);
    expect(JSON.parse(verify(url.searchParams.get("state")!, testEnv.AUTH_SECRET!)!)).toMatchObject({
      uid: me.id,
      teamId: project.teamId,
      projectId: project.id,
      provider: "slack",
    });
  });

  it("is for an admin of the project's Team", async () => {
    const { project } = await setup();
    const outsider = await makeUser();
    expect((await startInstall(await authCookie(outsider.id), project.id)).status).toBe(404);

    const member = await makeUser();
    await addMember(project.teamId, member.id, "member");
    expect((await startInstall(await authCookie(member.id), project.id)).status).toBe(403);
  });

  it("exchanges the code, seals the bot token, and stores the workspace as a connection", async () => {
    const slack = fakeSlack();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);

    const res = await callback(cookie, { code: "good-code", state });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${DASHBOARD}/projects/${project.id}/settings?slack=connected`);

    const [conn] = await stored.connections(project.teamId);
    expect(conn).toMatchObject({
      provider: "slack",
      externalId: "T0ACME",
      label: "Acme",
      auth: "oauth",
      status: "active",
    });
    // Sealed at rest, and it opens to the token Slack gave.
    expect(JSON.stringify(conn?.credentials)).not.toContain(SLACK_TOKEN);
    expect(await openToken(KEY, conn!)).toBe(SLACK_TOKEN);

    // The client's credentials went as Basic auth, with the same redirect URL.
    const [exchange] = slack.calls;
    expect(exchange).toMatchObject({
      method: "oauth.v2.access",
      body: { code: "good-code", redirect_uri: `${testEnv.PUBLIC_API_URL}/api/integrations/slack/callback` },
    });
    expect(exchange?.authorization).toMatch(/^Basic /);
  });

  it("connecting the same workspace again replaces its token and makes it active", async () => {
    fakeSlack();
    const { me, project, cookie } = await setup();
    const old = await makeSlackConnection(me.id, "xoxb-revoked");
    await makeSlackDestination(project.id, old.id);
    await getStore().integrations.setConnectionStatus(old.id, "needs_reauth");

    await callback(cookie, { code: "good-code", state: await stateFor(cookie, project.id) });

    const rows = await stored.connections(project.teamId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, status: "active" });
    expect(await openToken(KEY, rows[0]!)).toBe(SLACK_TOKEN);
    // The destination that used it is still there.
    expect(await stored.destinations()).toHaveLength(1);
  });

  it("400s a forged state, another person's, and one signed for GitHub", async () => {
    fakeSlack();
    fakeGithub();
    const { me, project, cookie } = await setup();
    const other = await makeUser();
    const state = await stateFor(cookie, project.id);

    expect((await callback(cookie, { code: "good-code", state: `${state}x` })).status).toBe(400);
    expect((await callback(await authCookie(other.id), { code: "good-code", state })).status).toBe(400);
    expect((await callback(cookie, { code: "good-code" })).status).toBe(400);

    // A state from GitHub's install doesn't open Slack's callback, nor the other way.
    const github = await app.request("/api/integrations/github/install", {
      method: "POST",
      headers: { cookie, ...JSON_HEADERS },
      body: JSON.stringify({ projectId: project.id }),
    });
    const githubState = new URL(((await github.json()) as { url: string }).url).searchParams.get("state")!;
    expect((await callback(cookie, { code: "good-code", state: githubState })).status).toBe(400);
    const crossed = await app.request(
      `/api/integrations/github/callback?${new URLSearchParams({ installation_id: "4242", code: "good-code", state })}`,
      { headers: { cookie } },
    );
    expect(crossed.status).toBe(400);

    expect(await stored.connections(await teamOf(me.id))).toEqual([]);
  });

  it("400s a state that has expired", async () => {
    fakeSlack();
    const { project, cookie } = await setup();
    const state = await stateFor(cookie, project.id);
    vi.useFakeTimers({ now: Date.now() + 60 * 60 * 1000, toFake: ["Date"] });
    try {
      expect((await callback(cookie, { code: "good-code", state })).status).toBe(400);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends the browser back with why nothing was connected", async () => {
    const { project, cookie } = await setup();
    const back = async (params: Record<string, string>) => {
      const res = await callback(cookie, { ...params, state: await stateFor(cookie, project.id) });
      expect(res.status).toBe(302);
      return new URL(res.headers.get("location")!).searchParams.get("slack");
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    fakeSlack();
    // "Cancel" on Slack's screen.
    expect(await back({ error: "access_denied" })).toBe("cancelled");
    expect(await back({ error: "invalid_scope" })).toBe("error");
    expect(await back({})).toBe("error");
    expect(await back({ code: "used-code" })).toBe("error");

    // An org-wide install names no workspace.
    fakeSlack({
      install: { team: null, enterprise: { id: "E0ACME", name: "Acme Corp" }, is_enterprise_install: true },
    });
    expect(await back({ code: "good-code" })).toBe("org_install");

    // Token rotation: the token would die in 12 hours with nothing to renew it.
    fakeSlack({ install: { expires_in: 43_200, refresh_token: "xoxe-1-refresh" } });
    expect(await back({ code: "good-code" })).toBe("error");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("token rotation"));

    expect(await stored.connections()).toEqual([]);
    // Nothing logged gives a secret away.
    expect(JSON.stringify(error.mock.calls)).not.toContain(testEnv.SLACK_CLIENT_SECRET);
    error.mockRestore();
  });

  it("stores nothing for someone who stopped being an admin while Slack was open", async () => {
    fakeSlack();
    const { project } = await setup();
    const admin = await makeUser();
    await addMember(project.teamId, admin.id, "admin");
    const cookie = await authCookie(admin.id);
    const state = await stateFor(cookie, project.id);
    await getStore().teams.setRole(project.teamId, admin.id, "member");

    const res = await callback(cookie, { code: "good-code", state });
    expect(res.headers.get("location")).toContain("?slack=error");
    expect(await stored.connections()).toEqual([]);
  });
});

describe("listing a Slack connection's channels", () => {
  it("lists channels by name, without the archived ones, for the Team's admins only", async () => {
    fakeSlack();
    const { me, headers } = await setup();
    const conn = await makeSlackConnection(me.id);

    const res = await app.request(`/api/integrations/connections/${conn.id}/channels`, { headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { id: "C0BUGS", name: "bugs", private: false, member: false },
      { id: "C0GENERAL", name: "general", private: false, member: true },
      { id: "C0IDEAS", name: "ideas", private: false, member: false },
      { id: "G0TRIAGE", name: "triage", private: true, member: true },
    ]);

    const other = await makeUser();
    const foreign = await app.request(`/api/integrations/connections/${conn.id}/channels`, {
      headers: { cookie: await authCookie(other.id) },
    });
    expect(foreign.status).toBe(404);
  });

  it("is only for Slack connections", async () => {
    fakeSlack();
    const { me, headers } = await setup();
    const github = await makeConnection(me.id);
    expect((await app.request(`/api/integrations/connections/${github.id}/channels`, { headers })).status).toBe(404);
  });

  it("marks the connection when Slack rejects its token, and answers 409 rather than 401", async () => {
    const slack = fakeSlack({ rejectAll: true });
    const { me, headers } = await setup();
    const conn = await makeSlackConnection(me.id);

    const res = await app.request(`/api/integrations/connections/${conn.id}/channels`, { headers });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "needs_reauth" });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

    // Not asked again until it is reconnected.
    const calls = slack.calls.length;
    const again = await app.request(`/api/integrations/connections/${conn.id}/channels`, { headers });
    expect(again.status).toBe(409);
    expect(slack.calls).toHaveLength(calls);
  });
});

describe("saving a Slack destination", () => {
  const save = (projectId: string, headers: Record<string, string>, body: unknown) =>
    app.request(`/api/projects/${projectId}/destinations/slack`, {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
    });

  it("looks each channel up in Slack and saves its id with the name Slack gives", async () => {
    const slack = fakeSlack();
    const { me, project, headers } = await setup();
    const conn = await makeSlackConnection(me.id);

    const res = await save(project.id, headers, {
      connectionId: conn.id,
      config: { channelId: "C0BUGS", featureChannelId: "G0TRIAGE" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      provider: "slack",
      enabled: true,
      config: { channel: { id: "C0BUGS", name: "bugs" }, featureChannel: { id: "G0TRIAGE", name: "triage" } },
    });
    expect(slack.calls.map((c) => [c.method, c.body.channel])).toEqual([
      ["conversations.info", "C0BUGS"],
      ["conversations.info", "G0TRIAGE"],
    ]);

    // The same channel for feature requests is the same as none; and pausing.
    const one = await save(project.id, headers, {
      connectionId: conn.id,
      config: { channelId: "C0GENERAL", featureChannelId: "C0GENERAL" },
      enabled: false,
    });
    expect(await one.json()).toMatchObject({
      enabled: false,
      config: { channel: { id: "C0GENERAL", name: "general" } },
    });
    const [row] = await stored.destinations();
    expect(row?.config).toEqual({ channel: { id: "C0GENERAL", name: "general" } });
    expect(await stored.destinations()).toHaveLength(1);
  });

  it("answers 422 for a channel a report couldn't post in, and saves nothing", async () => {
    fakeSlack();
    const { me, project, headers } = await setup();
    const conn = await makeSlackConnection(me.id);

    const archived = await save(project.id, headers, { connectionId: conn.id, config: { channelId: "C0OLDBUGS" } });
    expect(archived.status).toBe(422);
    expect(((await archived.json()) as { error: string }).error).toContain("#old-bugs is archived");

    // A private channel the app isn't in, or one that was deleted: Slack says the same of both.
    const gone = await save(project.id, headers, {
      connectionId: conn.id,
      config: { channelId: "C0BUGS", featureChannelId: "G0SECRET" },
    });
    expect(gone.status).toBe(422);
    expect(((await gone.json()) as { error: string }).error).toMatch(/invited/);

    expect(await stored.destinations()).toEqual([]);
  });

  it("answers 422 when the workspace's setup stops the lookup, not a gateway error", async () => {
    fakeSlack({ refuse: { method: "conversations.info", error: "missing_scope" } });
    const { me, project, headers } = await setup();
    const conn = await makeSlackConnection(me.id);

    const res = await save(project.id, headers, { connectionId: conn.id, config: { channelId: "C0BUGS" } });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toContain("missing a permission");
    expect(await stored.destinations()).toEqual([]);
  });

  it("rejects what isn't a channel id, and another tool's or Team's connection", async () => {
    fakeSlack();
    const { me, project, headers } = await setup();
    const conn = await makeSlackConnection(me.id);

    for (const channelId of ["#bugs", "bugs", "D0DIRECT1", "U0PERSON1", ""]) {
      const res = await save(project.id, headers, { connectionId: conn.id, config: { channelId } });
      expect(res.status, channelId).toBe(400);
    }

    const github = await makeConnection(me.id);
    const wrongTool = await save(project.id, headers, { connectionId: github.id, config: { channelId: "C0BUGS" } });
    expect(wrongTool.status).toBe(404);

    const other = await makeUser();
    const theirs = await makeSlackConnection(other.id);
    const wrongTeam = await save(project.id, headers, { connectionId: theirs.id, config: { channelId: "C0BUGS" } });
    expect(wrongTeam.status).toBe(404);
    expect(await stored.destinations()).toEqual([]);
  });

  it("marks the connection when Slack rejects its token", async () => {
    fakeSlack({ rejectAll: true });
    const { me, project, headers } = await setup();
    const conn = await makeSlackConnection(me.id);

    const res = await save(project.id, headers, { connectionId: conn.id, config: { channelId: "C0BUGS" } });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Slack rejected the token. Connect Slack again.",
      code: "needs_reauth",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await stored.destinations()).toEqual([]);
  });
});

describe("delivering to Slack", () => {
  it("posts a report from /ingest to the channel, and records the message and its link", async () => {
    const slack = fakeSlack();
    const { me, project } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id);

    const fd = new FormData();
    fd.append(
      "json",
      JSON.stringify({
        projectKey: project.key,
        kind: "bug",
        text: "Invoice total is wrong <!channel> @here",
        metadata: REPORT_METADATA,
      }),
    );
    fd.append("screenshot", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "s.png", { type: "image/png" }));

    const res = await app.request("/ingest", { method: "POST", body: fd });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const [delivery] = await settled(id);
    expect(delivery).toMatchObject({
      status: "sent",
      provider: "slack",
      externalId: "C0BUGS/1764547200.000101",
      externalUrl: "https://acme.slack.com/archives/C0BUGS/p1764547200000101",
    });

    const [message] = slack.messages();
    expect(message).toMatchObject({ channel: "C0BUGS", unfurl_links: false, unfurl_media: false });
    expect(slack.calls[0]?.authorization).toBe(`Bearer ${SLACK_TOKEN}`);
    const text = said(message);
    for (const part of ["Ana Lima", "Fabrikam Retail", "TypeError: total is undefined", `${DASHBOARD}/`]) {
      expect(text).toContain(part);
    }
    // What the end-user typed can't ping the channel.
    expect(text).toContain("&lt;!channel&gt;");
    expect(text).not.toContain("<!channel>");
    // The screenshot is a link Slack can fetch with no cookie.
    const image = message?.blocks.find((b) => b.type === "image") as { image_url: string } | undefined;
    expect(image?.image_url).toMatch(new RegExp(`^${testEnv.PUBLIC_API_URL}/f/`));
  });

  it("posts a feature request to the feature channel, or the one channel when there is no other", async () => {
    const slack = fakeSlack();
    const { me, project } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id);
    const feature = await makeIssue(project.id, { kind: "feature", text: "Bulk invoice export", screenshotKey: null });

    const [sent] = await deliverIssue(testDeps, feature.id);
    expect(sent).toMatchObject({ status: "sent", externalId: "C0IDEAS/1764547200.000101" });

    await makeSlackDestination(project.id, conn.id, { config: { channel: SLACK_CONFIG.channel } });
    const second = await makeIssue(project.id, { kind: "feature", text: "Dark mode", screenshotKey: null });
    await deliverIssue(testDeps, second.id);
    expect(slack.messages().map((m) => m.channel)).toEqual(["C0IDEAS", "C0BUGS"]);
  });

  it("still counts as sent when Slack won't give the message's link", async () => {
    fakeSlack({ noPermalink: true });
    const { me, project } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, { screenshotKey: null });

    const [sent] = await deliverIssue(testDeps, issue.id);
    expect(sent).toMatchObject({ status: "sent", externalUrl: "https://slack.com/app_redirect?channel=C0BUGS" });
  });

  it("records why Slack refused, and a retry sends once the channel is fixed", async () => {
    const slack = fakeSlack();
    const { me, project } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id, { config: { channel: { id: "C0OLDBUGS", name: "old-bugs" } } });
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const [failed] = await deliverIssue(testDeps, issue.id);
    expect(failed).toMatchObject({ status: "failed", error: "That Slack channel is archived" });
    // An archived channel is not a dead token.
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("active");

    await makeSlackDestination(project.id, conn.id, { config: { channel: SLACK_CONFIG.channel } });
    const [sent] = await deliverIssue(testDeps, issue.id, { force: true });
    expect(sent).toMatchObject({ status: "sent" });
    expect(slack.messages().map((m) => m.channel)).toEqual(["C0OLDBUGS", "C0BUGS"]);
    error.mockRestore();
  });

  it("marks a connection whose token is dead, and stops calling until it is reconnected", async () => {
    const slack = fakeSlack({ rejectAll: true });
    const { me, project } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id);
    const first = await makeIssue(project.id, { screenshotKey: null });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const [failed] = await deliverIssue(testDeps, first.id);
    expect(failed).toMatchObject({
      status: "failed",
      error: "Slack rejected the token. Connect Slack again in Settings.",
    });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("needs_reauth");

    const callsBefore = slack.calls.length;
    const second = await makeIssue(project.id, { screenshotKey: null });
    const [skipped] = await deliverIssue(testDeps, second.id);
    expect(skipped?.status).toBe("failed");
    expect(slack.calls).toHaveLength(callsBefore);
    error.mockRestore();
  });

  it("sends to every destination a project has", async () => {
    const slack = fakeSlack();
    const { me, project } = await setup();
    // fakeGithub wraps the fetch fakeSlack installed, so both answer.
    const github = fakeGithub();
    await makeDestination(project.id, (await makeConnection(me.id)).id);
    await makeSlackDestination(project.id, (await makeSlackConnection(me.id)).id);
    const issue = await makeIssue(project.id, { screenshotKey: null });

    const rows = await deliverIssue(testDeps, issue.id);
    expect(rows.map((r) => [r.provider, r.status]).sort()).toEqual([
      ["github", "sent"],
      ["slack", "sent"],
    ]);
    expect(github.issueCalls()).toHaveLength(1);
    expect(slack.messages()).toHaveLength(1);
  });
});

describe("sending a test report to Slack", () => {
  it("posts through the saved destination, paused or not, and links the message", async () => {
    const slack = fakeSlack();
    const { me, project, headers } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id, { enabled: false });

    const res = await app.request(`/api/projects/${project.id}/destinations/slack/test`, { method: "POST", headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      externalId: "C0BUGS/1764547200.000101",
      url: "https://acme.slack.com/archives/C0BUGS/p1764547200000101",
    });
    expect(slack.messages()[0]?.text).toContain("Test report from Tellfix");
  });

  it("sends an issue to Slack by hand from the issue page", async () => {
    fakeSlack();
    const { me, project, headers } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id, { enabled: false });
    const issue = await makeIssue(project.id, { screenshotKey: null });

    const res = await app.request(`/api/issues/${issue.id}/deliveries`, {
      method: "POST",
      headers,
      body: JSON.stringify({ provider: "slack" }),
    });
    expect(res.status).toBe(200);
    expect(await stored.deliveries(issue.id)).toMatchObject([{ provider: "slack", status: "sent" }]);
  });
});

describe("a stored Slack token that can't be read", () => {
  const otherKey = Buffer.alloc(32, 9).toString("base64");
  async function sealedWithOtherKey(userId: string) {
    const identity = { teamId: await teamOf(userId), provider: "slack" as const, externalId: "T0ACME" };
    return getStore().integrations.saveConnection({
      ...identity,
      label: "Acme",
      auth: "oauth",
      credentials: await sealToken(otherKey, identity, SLACK_TOKEN),
    });
  }

  it("answers 409 naming the key, logs it, and marks nothing", async () => {
    const slack = fakeSlack();
    const { me, project, headers } = await setup();
    const conn = await sealedWithOtherKey(me.id);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const channels = await app.request(`/api/integrations/connections/${conn.id}/channels`, { headers });
    expect(channels.status).toBe(409);
    expect(await channels.json()).toMatchObject({
      code: "credentials_unreadable",
      error: expect.stringContaining("INTEGRATIONS_ENCRYPTION_KEY"),
    });
    const save = await app.request(`/api/projects/${project.id}/destinations/slack`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: conn.id, config: { channelId: "C0BUGS" } }),
    });
    expect(save.status).toBe(409);
    expect(await save.json()).toMatchObject({ code: "credentials_unreadable" });

    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("active");
    expect(slack.calls).toHaveLength(0);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("CANNOT READ"), expect.anything());
    error.mockRestore();
  });

  it("fails a delivery naming the key, and delivers once the key is right again", async () => {
    fakeSlack();
    const { me, project } = await setup();
    const conn = await sealedWithOtherKey(me.id);
    await makeSlackDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const [failed] = await deliverIssue(testDeps, issue.id);
    expect(failed).toMatchObject({ status: "failed", error: expect.stringContaining("INTEGRATIONS_ENCRYPTION_KEY") });
    expect((await getStore().integrations.getConnection(conn.id))?.status).toBe("active");

    const slack = testDeps.integrations.slack!;
    const restored = resolveDeps({ ...fromEnv(), integrations: { slack: { ...slack, encryptionKey: otherKey } } });
    const [sent] = await deliverIssue(restored, issue.id, { force: true });
    expect(sent).toMatchObject({ status: "sent" });
    error.mockRestore();
  });
});

describe("POST /webhooks/slack", () => {
  const secret = testEnv.SLACK_SIGNING_SECRET!;
  let counter = 0;
  const nextId = () => `Ev0${Date.now()}${counter++}`;

  function send(body: object, opts: { secret?: string; at?: number; target?: typeof app } = {}) {
    const raw = JSON.stringify(body);
    const timestamp = String(Math.floor((opts.at ?? Date.now()) / 1000));
    const sig = createHmac("sha256", opts.secret ?? secret)
      .update(`v0:${timestamp}:${raw}`)
      .digest("hex");
    return (opts.target ?? app).request("/webhooks/slack", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": `v0=${sig}`,
      },
      body: raw,
    });
  }

  const event = (type: string, team: string, extra: object = {}, id = nextId()) => ({
    type: "event_callback",
    team_id: team,
    api_app_id: "A0TELLFIX",
    event_id: id,
    event: { type, ...extra },
  });

  it("rejects a bad signature, an old request and an unsigned one", async () => {
    const me = await makeUser();
    await makeSlackConnection(me.id);

    expect((await send(event("app_uninstalled", "T0ACME"), { secret: "wrong" })).status).toBe(400);
    // Signed properly, ten minutes ago: a replay.
    expect((await send(event("app_uninstalled", "T0ACME"), { at: Date.now() - 10 * 60 * 1000 })).status).toBe(400);
    const unsigned = await app.request("/webhooks/slack", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(event("app_uninstalled", "T0ACME")),
    });
    expect(unsigned.status).toBe(400);
    expect(await stored.connections()).toHaveLength(1);
  });

  it("answers Slack's check of the URL with its challenge", async () => {
    const res = await send({
      type: "url_verification",
      token: "legacy",
      challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P" });
  });

  it("removes the workspace's connection from every Team when the app is uninstalled, once", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const project = await makeProject(a.id);
    const connA = await makeSlackConnection(a.id);
    await makeSlackConnection(b.id);
    await makeSlackConnection(b.id, SLACK_TOKEN, "T0OTHER");
    // GitHub's install with the same id as the workspace is someone else's.
    await makeConnection(b.id, "T0ACME");
    await makeSlackDestination(project.id, connA.id);

    const uninstalled = event("app_uninstalled", "T0ACME");
    const res = await send(uninstalled);
    expect(await res.json()).toEqual({ received: true });
    const left = await stored.connections();
    expect(left.map((c) => `${c.provider}:${c.externalId}`).sort()).toEqual(["github:T0ACME", "slack:T0OTHER"]);
    expect(await stored.destinations()).toEqual([]);

    // Slack sends an event again when it thinks the first went unanswered.
    const again = await send(uninstalled);
    expect(await again.json()).toEqual({ received: true, duplicate: true });
  });

  it("removes the connection when the bot's token is revoked, not when a person's is", async () => {
    const me = await makeUser();
    await makeSlackConnection(me.id);

    const person = await send(event("tokens_revoked", "T0ACME", { tokens: { oauth: ["U0PERSON"], bot: [] } }));
    expect(person.status).toBe(200);
    expect(await stored.connections()).toHaveLength(1);

    const bot = await send(event("tokens_revoked", "T0ACME", { tokens: { oauth: [], bot: ["U0BOT"] } }));
    expect(bot.status).toBe(200);
    expect(await stored.connections()).toEqual([]);
  });

  it("acknowledges and ignores other events", async () => {
    const me = await makeUser();
    await makeSlackConnection(me.id);

    expect((await send(event("channel_rename", "T0ACME"))).status).toBe(200);
    expect((await send({ type: "app_rate_limited", team_id: "T0ACME" })).status).toBe(200);
    expect(await stored.connections()).toHaveLength(1);
  });

  it("refuses every event when the signing secret isn't set", async () => {
    const options = fromEnv();
    const slack = options.integrations?.slack;
    const unsigned = createApp({
      ...options,
      integrations: { ...options.integrations, ...(slack && { slack: { ...slack, signingSecret: undefined } }) },
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await send(event("app_uninstalled", "T0ACME"), { target: unsigned });
    expect(res.status).toBe(500);
    error.mockRestore();
  });
});

describe("Slack interactive triage actions and thread updates", () => {
  const INTERACTIVE = { config: { ...SLACK_CONFIG, interactiveActions: true } };
  const secret = testEnv.SLACK_SIGNING_SECRET!;

  function sendInteraction(payload: object, opts: { secret?: string; at?: number } = {}) {
    const raw = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
    const timestamp = String(Math.floor((opts.at ?? Date.now()) / 1000));
    const sig = createHmac("sha256", opts.secret ?? secret)
      .update(`v0:${timestamp}:${raw}`)
      .digest("hex");
    return app.request("/webhooks/slack/interactions", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": `v0=${sig}`,
      },
      body: raw,
    });
  }

  const blockAction = (
    actionId: string,
    value: string,
    {
      teamId = "T0ACME",
      userTeamId = "T0ACME" as string | undefined,
      channelId = "C0BUGS",
      ts = "1764547200.000101",
      userName = "Maya Chen",
    } = {},
  ) => ({
    type: "block_actions",
    team: { id: teamId },
    user: { id: "U0MAYA", name: userName, team_id: userTeamId },
    channel: { id: channelId },
    message: { ts },
    actions: [{ action_id: actionId, selected_option: { value } }],
  });

  it("saves interactiveActions and threadUpdates toggles on a Slack destination", async () => {
    const slack = fakeSlack();
    const { me, project, headers } = await setup();
    const conn = await makeSlackConnection(me.id);

    const save = await app.request(`/api/projects/${project.id}/destinations/slack`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        connectionId: conn.id,
        config: { channelId: "C0BUGS", interactiveActions: false, threadUpdates: false },
      }),
    });
    expect(save.status).toBe(200);
    expect(await save.json()).toMatchObject({
      provider: "slack",
      config: {
        channel: { id: "C0BUGS", name: "bugs" },
        interactiveActions: false,
        threadUpdates: false,
      },
    });

    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);
    const [msg] = slack.messages();
    expect(msg?.blocks.some((b) => b.type === "actions")).toBe(false);
    expect(said(msg)).toContain("Status: New · Priority: None · Assignee: Unassigned");
  });

  it("rejects invalid signatures (400) and mismatched team.id (403) without modifying the database", async () => {
    fakeSlack();
    const { me, project } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id, INTERACTIVE);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);

    const badSig = await sendInteraction(blockAction("tellfix_set_status", "in_progress"), { secret: "wrong" });
    expect(badSig.status).toBe(400);

    const wrongTeam = await sendInteraction(blockAction("tellfix_set_status", "in_progress", { teamId: "T0INTRUDER" }));
    expect(wrongTeam.status).toBe(403);

    // In a Slack Connect channel `team` is still the app's workspace, and only
    // the person's own team says they are from outside it.
    const outsider = await sendInteraction(blockAction("tellfix_set_status", "resolved", { userTeamId: "T0OUTSIDE" }));
    expect(outsider.status).toBe(403);
    const { user, ...rest } = blockAction("tellfix_set_status", "resolved");
    const unknown = await sendInteraction({ ...rest, user: { id: user.id, name: user.name } });
    expect(unknown.status).toBe(403);

    const unchanged = await getStore().issues.get(issue.id);
    expect(unchanged?.status).toBe("new");
  });

  it("updates status and priority from Slack, refreshes the card, posts a thread confirmation, and syncs GitHub", async () => {
    const slack = fakeSlack();
    const github = fakeGithub();
    const { me, project } = await setup();
    const ghConn = await makeConnection(me.id);
    await makeDestination(project.id, ghConn.id);
    const slackConn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, slackConn.id, INTERACTIVE);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);

    // Initial delivery includes triage summary + interactive actions.
    expect(slack.messages()[0]?.blocks.some((b) => b.type === "actions")).toBe(true);
    expect(said(slack.messages()[0])).toContain("Status: New · Priority: None · Assignee: Unassigned");

    // Change priority to High via Slack.
    const prioRes = await sendInteraction(blockAction("tellfix_set_priority", "high"));
    expect(prioRes.status).toBe(200);
    expect((await getStore().issues.get(issue.id))?.priority).toBe("high");
    await vi.waitFor(() => {
      expect(slack.updates()).toHaveLength(1);
      expect(slack.threadReplies()).toHaveLength(1);
    });
    expect(said(slack.updates()[0])).toContain("Status: New · Priority: High · Assignee: Unassigned");
    expect(slack.threadReplies()[0]?.thread_ts).toBe("1764547200.000101");
    expect(slack.threadReplies()[0]?.text).toBe("Maya Chen changed Priority to High via Slack.");

    // Change status to Resolved via Slack -> updates DB, updates card, posts thread reply, and closes GitHub issue.
    const statusRes = await sendInteraction(blockAction("tellfix_set_status", "resolved"));
    expect(statusRes.status).toBe(200);
    expect((await getStore().issues.get(issue.id))?.status).toBe("resolved");
    await vi.waitFor(() => {
      expect(slack.updates()).toHaveLength(2);
      expect(slack.threadReplies()).toHaveLength(2);
      expect(github.calls.some((c) => c.method === "PATCH" && c.path.includes("/issues/"))).toBe(true);
    });
    expect(said(slack.updates()[1])).toContain("Status: Resolved · Priority: High · Assignee: Unassigned");
    expect(slack.threadReplies()[1]?.text).toBe("Maya Chen changed Status from New to Resolved via Slack.");
  });

  it("posts thread updates and refreshes Slack cards from dashboard single/bulk triage and comments", async () => {
    const slack = fakeSlack();
    const { me, project, headers } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id);
    const issue1 = await makeIssue(project.id, { screenshotKey: null });
    const issue2 = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue1.id);
    await deliverIssue(testDeps, issue2.id);

    // Single triage update from dashboard.
    const patchRes = await app.request(`/api/issues/${issue1.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(patchRes.status).toBe(200);
    await vi.waitFor(() => {
      expect(slack.updates()).toHaveLength(1);
      expect(slack.threadReplies()).toHaveLength(1);
    });
    expect(said(slack.updates()[0])).toContain("Status: Resolved");
    expect(slack.threadReplies()[0]?.text).toContain("Status updated to Resolved");
    expect(slack.threadReplies()[0]?.text).not.toContain(me.email);

    // Bulk triage update from dashboard.
    const bulkRes = await app.request("/api/issues", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ ids: [issue2.id], patch: { priority: "urgent" } }),
    });
    expect(bulkRes.status).toBe(200);
    await vi.waitFor(() => {
      expect(slack.updates()).toHaveLength(2);
      expect(slack.threadReplies()).toHaveLength(2);
    });
    expect(said(slack.updates()[1])).toContain("Priority: Urgent");
    expect(slack.threadReplies()[1]?.text).toContain("Priority to Urgent in Tellfix.");

    // Comment from dashboard: strips internal member email and escapes @channel.
    const commentRes = await app.request(`/api/issues/${issue1.id}/comments`, {
      method: "POST",
      headers,
      body: JSON.stringify({ body: `Reproduced with @${me.email} <!channel>`, visibility: "public" }),
    });
    expect(commentRes.status).toBe(201);
    await vi.waitFor(() => {
      expect(slack.threadReplies()).toHaveLength(3);
    });
    const commentReply = slack.threadReplies()[2]!;
    expect(commentReply.thread_ts).toBe("1764547200.000101");
    expect(commentReply.text).toContain("commented in Tellfix:");
    expect(commentReply.text).not.toContain(me.email);
    expect(commentReply.text).toContain("&lt;!channel&gt;");
  });

  it("suppresses thread replies when threadUpdates is false", async () => {
    const slack = fakeSlack();
    const { me, project, headers } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id, {
      config: { ...SLACK_CONFIG, threadUpdates: false },
    });
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);

    await app.request(`/api/issues/${issue.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "in_progress" }),
    });
    await app.request(`/api/issues/${issue.id}/comments`, {
      method: "POST",
      headers,
      body: JSON.stringify({ body: "Quiet comment", visibility: "public" }),
    });
    await vi.waitFor(() => {
      expect(slack.updates()).toHaveLength(1);
    });
    // Allow any stray async reply a tick to settle before asserting none were posted.
    await new Promise((r) => setTimeout(r, 50));
    expect(slack.threadReplies()).toHaveLength(0);
  });

  it("closes from Slack with the reason picked, and refuses a value the menu doesn't offer", async () => {
    const slack = fakeSlack();
    const { me, project } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id, INTERACTIVE);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);

    for (const value of ["closed", "closed:nope", "gone"]) {
      expect((await sendInteraction(blockAction("tellfix_set_status", value))).status).toBe(400);
    }
    expect((await sendInteraction(blockAction("tellfix_set_priority", "critical"))).status).toBe(400);
    expect(await getStore().issues.get(issue.id)).toMatchObject({ status: "new", priority: "none" });

    const res = await sendInteraction(blockAction("tellfix_set_status", "closed:not_reproducible"));
    expect(res.status).toBe(200);
    expect(await getStore().issues.get(issue.id)).toMatchObject({ status: "closed", closeReason: "not_reproducible" });
    await vi.waitFor(() => {
      expect(slack.threadReplies()).toHaveLength(1);
    });
    expect(said(slack.updates()[0])).toContain("Status: Closed (Can't reproduce)");
    // The menu shows the reason it was closed with.
    const actions = slack.updates()[0]?.blocks.find((b) => b.type === "actions");
    expect(actions).toMatchObject({
      elements: [{ initial_option: { value: "closed:not_reproducible" } }, { initial_option: { value: "none" } }, {}],
    });
    expect(slack.threadReplies()[0]?.text).toBe(
      "Maya Chen changed Status from New to Closed (Can't reproduce) via Slack.",
    );
  });

  it("leaves the controls out, and ignores a click, until the destination turns them on", async () => {
    const slack = fakeSlack();
    const { me, project } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);
    expect(slack.messages()[0]?.blocks.some((b) => b.type === "actions")).toBe(false);

    expect((await sendInteraction(blockAction("tellfix_set_status", "resolved"))).status).toBe(200);
    expect((await getStore().issues.get(issue.id))?.status).toBe("new");
  });

  it("keeps internal comments out of Slack", async () => {
    const slack = fakeSlack();
    const { me, project, headers } = await setup();
    const conn = await makeSlackConnection(me.id);
    await makeSlackDestination(project.id, conn.id);
    const issue = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, issue.id);
    const comment = (body: object) =>
      app.request(`/api/issues/${issue.id}/comments`, { method: "POST", headers, body: JSON.stringify(body) });

    expect((await comment({ body: "Internal by default" })).status).toBe(201);
    expect((await comment({ body: "Team only", visibility: "internal" })).status).toBe(201);
    // Sent last, so once it is there the others would have been too.
    expect((await comment({ body: "Fixed, thanks", visibility: "public" })).status).toBe(201);
    await vi.waitFor(() => {
      expect(slack.threadReplies().map((r) => r.text)).toEqual([
        expect.stringMatching(/commented in Tellfix: Fixed, thanks$/),
      ]);
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(slack.threadReplies()).toHaveLength(1);
  });
});
