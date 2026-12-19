import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { stored } from "./harness.ts";
import { addMember, authCookie, makeProject, makeUser, REPORT_METADATA, settled, teamOf } from "./helpers.ts";

// Microsoft Teams and Discord destinations: a Team admin pastes the URL the
// channel gives (a Teams workflow's, a Discord webhook's), the project posts
// every new report there. Built on the webhook destination's key, address
// checks and fetch (webhooks-out.int.test.ts).

vi.mock("../src/lib/transcription.ts", () => ({
  transcribeAudio: vi.fn(),
  transcriptionEnabled: () => false,
}));

// Sends with the global fetch that fakeChat stubs, as webhooks-out does.
const { integrations: configured = {}, ...options } = fromEnv();
const viaGlobalFetch = (input: string | URL | Request, init?: RequestInit) => globalThis.fetch(input, init);
const app = createApp({
  ...options,
  integrations: { ...configured, webhook: { ...configured.webhook!, fetch: viaGlobalFetch as typeof fetch } },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const JSON_HEADERS = { "content-type": "application/json" };
const TEAMS_URL =
  "https://default01.02.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/0a1b2c3d4e5f/triggers/manual/paths/invoke?api-version=1&sig=s3cretsig";
const TEAMS_FEATURE_URL =
  "https://default01.02.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/9f8e7d6c5b4a/triggers/manual/paths/invoke?api-version=1&sig=othersig";
const DISCORD_URL = "https://discord.com/api/webhooks/1234567890/discord-token-abc";
const DISCORD_FEATURE_URL = "https://discord.com/api/webhooks/2234567890/discord-token-def";

interface Received {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
}

/** Answers Power Automate and Discord in place of the real ones: each POST
 *  with the next status queued (success once the queue is empty), a GET of a
 *  Discord webhook with what it is. Records every request. */
function fakeChat(...statuses: number[]) {
  const received: Received[] = [];
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const discord = url.host === "discord.com";
    if (!discord && !url.host.endsWith(".powerplatform.com")) return realFetch(input, init);
    const method = init?.method ?? "GET";
    const raw = typeof init?.body === "string" ? init.body : "";
    received.push({ method, url: url.toString(), body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null });
    if (method === "GET") {
      const id = url.pathname.split("/")[3];
      return Response.json({ id, type: 1, name: `Hook ${id}`, guild_id: "777", channel_id: `chan-${id}` });
    }
    const status = statuses.shift() ?? (discord ? 200 : 202);
    if (status === 200) return Response.json({ id: `msg-${received.length}`, channel_id: "888" });
    if (status === 202) return new Response(null, { status });
    return Response.json(discord ? { message: "Unknown Webhook", code: 10015 } : { error: { message: "Gone" } }, {
      status,
    });
  });
  return { received, posts: () => received.filter((r) => r.method === "POST") };
}

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS }, teamId: await teamOf(me.id) };
}

type Chat = "teams" | "discord";

function add(provider: Chat, headers: Record<string, string>, teamId: string, url: string, featureUrl?: string) {
  return app.request(`/api/integrations/${provider}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ teamId, url, ...(featureUrl && { featureUrl }) }),
  });
}

/** A connection, and the project posting to it. */
async function connected(provider: Chat, featureUrl?: string) {
  const s = await setup();
  const res = await add(provider, s.headers, s.teamId, provider === "teams" ? TEAMS_URL : DISCORD_URL, featureUrl);
  expect(res.status).toBe(201);
  const { connection } = (await res.json()) as { connection: { id: string; label: string } };
  const saved = await app.request(`/api/projects/${s.project.id}/destinations/${provider}`, {
    method: "PUT",
    headers: s.headers,
    body: JSON.stringify({ connectionId: connection.id }),
  });
  expect(saved.status).toBe(200);
  return { ...s, connection };
}

async function ingest(projectKey: string, kind: "bug" | "feature" = "bug") {
  const fd = new FormData();
  fd.append(
    "json",
    JSON.stringify({ projectKey, kind, text: "Invoice total is wrong @everyone", metadata: REPORT_METADATA }),
  );
  fd.append("screenshot", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "s.png", { type: "image/png" }));
  const res = await app.request("/ingest", { method: "POST", body: fd });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

describe("adding Teams or Discord", () => {
  it("seals the URLs and shows members a label instead", async () => {
    fakeChat();
    const { headers, teamId } = await setup();

    const teams = await add("teams", headers, teamId, TEAMS_URL, TEAMS_FEATURE_URL);
    expect(teams.status).toBe(201);
    expect(await teams.json()).toMatchObject({
      connection: { provider: "teams", auth: "secret", status: "active", label: "Workflow …4e5f" },
    });
    const discord = await add("discord", headers, teamId, DISCORD_URL);
    expect(await discord.json()).toMatchObject({ connection: { provider: "discord", label: "Hook 1234567890" } });

    const member = await makeUser();
    await addMember(teamId, member.id, "member");
    const listed = await app.request(`/api/integrations?teamId=${teamId}`, {
      headers: { cookie: await authCookie(member.id) },
    });
    const raw = await listed.text();
    expect(JSON.parse(raw)).toMatchObject({ teams: { available: true }, discord: { available: true } });
    for (const secret of ["s3cretsig", "othersig", "discord-token-abc"]) {
      expect(raw).not.toContain(secret);
      for (const row of await stored.connections()) expect(row.credentials).not.toContain(secret);
    }
  });

  it("refuses a URL that isn't the platform's", async () => {
    fakeChat();
    const { headers, teamId } = await setup();
    const cases: Array<[Chat, string]> = [
      ["teams", "https://hooks.zapier.com/hooks/catch/1/abc/"],
      ["teams", DISCORD_URL],
      ["discord", TEAMS_URL],
      ["discord", "https://discord.com/channels/1/2"],
      ["discord", "http://discord.com/api/webhooks/1/abc"],
    ];
    for (const [provider, url] of cases) {
      const res = await add(provider, headers, teamId, url);
      expect(res.status, `${provider} ${url}`).toBe(400);
    }
    const res = await add("teams", headers, teamId, TEAMS_URL, "https://example.com/hook");
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("Feature requests URL") });
    expect(await stored.connections()).toEqual([]);
  });

  it("refuses a Discord webhook Discord doesn't know", async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) =>
      String(input).startsWith("https://discord.com/")
        ? Response.json({ message: "Unknown Webhook", code: 10015 }, { status: 404 })
        : realFetch(input, init),
    );
    const { headers, teamId } = await setup();
    const res = await add("discord", headers, teamId, DISCORD_URL);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("doesn't know this webhook") });
  });

  it("is for the Team's admins, and needs INTEGRATIONS_ENCRYPTION_KEY", async () => {
    const { teamId, headers } = await setup();
    const member = await makeUser();
    await addMember(teamId, member.id, "member");
    const res = await add("teams", { cookie: await authCookie(member.id), ...JSON_HEADERS }, teamId, TEAMS_URL);
    expect(res.status).toBe(403);

    const { webhook: _webhook, ...integrations } = configured;
    const without = createApp({ ...options, integrations });
    const off = await without.request("/api/integrations/discord", {
      method: "POST",
      headers,
      body: JSON.stringify({ teamId, url: DISCORD_URL }),
    });
    expect(off.status).toBe(503);
  });
});

describe("sending reports to Microsoft Teams", () => {
  it("posts each new report as an Adaptive Card, feature requests to their own workflow", async () => {
    const chat = fakeChat();
    const { project } = await connected("teams", TEAMS_FEATURE_URL);

    const bug = await ingest(project.key);
    const [delivery] = await settled(bug);
    expect(delivery).toMatchObject({
      status: "sent",
      provider: "teams",
      externalId: `teams_${bug}`,
      externalUrl: null,
    });

    const feature = await ingest(project.key, "feature");
    expect((await settled(feature))[0]).toMatchObject({ status: "sent" });

    const [first, second] = chat.posts();
    expect(first!.url).toBe(TEAMS_URL);
    expect(second!.url).toBe(TEAMS_FEATURE_URL);
    const card = (first!.body as { attachments: Array<{ contentType: string; content: { actions: unknown[] } }> })
      .attachments[0]!;
    expect(card.contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(card.content.actions[0]).toMatchObject({ type: "Action.OpenUrl", title: "Open in Tellfix" });
    expect(JSON.stringify(card)).toContain(bug);
    expect(Buffer.byteLength(JSON.stringify(first!.body))).toBeLessThan(28 * 1024);
  });

  it("sends a test report", async () => {
    const chat = fakeChat();
    const { project, headers } = await connected("teams");
    const res = await app.request(`/api/projects/${project.id}/destinations/teams/test`, { method: "POST", headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ externalId: expect.stringMatching(/^teams_test_/) });
    expect(chat.posts()).toHaveLength(1);
  });

  it("stops at a 404 or 410, the workflow being gone, until a new URL is added", async () => {
    for (const status of [404, 410]) {
      const chat = fakeChat(status);
      const { project, connection } = await connected("teams");

      const first = await ingest(project.key);
      // Failed for good: the retry job leaves it alone (nextAttemptAt null).
      expect((await settled(first))[0]).toMatchObject({ status: "failed", nextAttemptAt: null });
      expect((await stored.connections()).find((c) => c.id === connection.id)).toMatchObject({
        status: "needs_reauth",
      });

      const second = await ingest(project.key);
      expect((await settled(second))[0]?.error).toContain("workflow is gone");
      expect(chat.posts()).toHaveLength(1);
      vi.unstubAllGlobals();
    }
  });
});

describe("sending reports to Discord", () => {
  it("posts each new report as an embed that pings nobody, and links to it", async () => {
    const chat = fakeChat();
    const { project } = await connected("discord", DISCORD_FEATURE_URL);

    const id = await ingest(project.key);
    const [delivery] = await settled(id);
    expect(delivery).toMatchObject({
      status: "sent",
      provider: "discord",
      externalUrl: expect.stringMatching(/^https:\/\/discord\.com\/channels\/777\/888\/msg-\d+$/),
    });

    const [post] = chat.posts();
    expect(post!.url).toBe(`${DISCORD_URL}?wait=true`);
    expect(post!.body).toMatchObject({ username: "Tellfix", allowed_mentions: { parse: [] } });
    const [embed] = (post!.body as { embeds: Array<{ title: string; url: string; image?: { url: string } }> }).embeds;
    expect(embed!.url).toContain(id);
    expect(embed!.image?.url).toMatch(/^https?:\/\//);

    const feature = await ingest(project.key, "feature");
    await settled(feature);
    expect(chat.posts()[1]!.url).toBe(`${DISCORD_FEATURE_URL}?wait=true`);
  });

  it("sends a test report and links to it", async () => {
    fakeChat();
    const { project, headers } = await connected("discord");
    const res = await app.request(`/api/projects/${project.id}/destinations/discord/test`, { method: "POST", headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ url: expect.stringContaining("https://discord.com/channels/777/888/") });
  });

  it("stops at a 404, the webhook being deleted, until a new URL is added", async () => {
    const chat = fakeChat(404);
    const { project, connection } = await connected("discord");

    const first = await ingest(project.key);
    expect((await settled(first))[0]).toMatchObject({ status: "failed", nextAttemptAt: null });
    expect((await stored.connections()).find((c) => c.id === connection.id)).toMatchObject({ status: "needs_reauth" });

    const second = await ingest(project.key);
    expect((await settled(second))[0]?.error).toContain("Discord webhook is gone");
    expect(chat.posts()).toHaveLength(1);
  });

  it("doesn't stop at a 500, and Retry sends again", async () => {
    fakeChat(500, 500);
    const { project, connection, headers } = await connected("discord");

    const id = await ingest(project.key);
    expect((await settled(id))[0]).toMatchObject({ status: "failed", nextAttemptAt: expect.any(Date) });
    expect((await stored.connections()).find((c) => c.id === connection.id)).toMatchObject({ status: "active" });

    const retry = await app.request(`/api/issues/${id}/deliveries`, {
      method: "POST",
      headers,
      body: JSON.stringify({ provider: "discord" }),
    });
    expect(retry.status).toBe(200);
    expect((await settled(id))[0]).toMatchObject({ status: "sent", attempts: 2 });
  });
});
