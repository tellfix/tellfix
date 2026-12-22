import { Webhook } from "standardwebhooks";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/create-app.ts";
import { resolveDeps } from "../src/deps.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { retryDueDeliveries } from "../src/integrations/retry.ts";
import { runDailyJobs } from "../src/jobs.ts";
import { getStore } from "../src/store/index.ts";
import { newWebhookKey } from "../src/integrations/asana.ts";
import { newWebhookKey as newBasecampWebhookKey } from "../src/integrations/basecamp.ts";
import { wrikeWebhookSecret, wrikeWebhookUrl } from "../src/integrations/wrike.ts";
import { fakeAsana, sendAsanaEvent, taskCompleted } from "./asana-fake.ts";
import { fakeBasecamp, sendBasecampEvent, todoEvent } from "./basecamp-fake.ts";
import { testEnv } from "./env.ts";
import { fakeGithub, sendGithubEvent } from "./github-fake.ts";
import { fakeLinear, sendLinearEvent } from "./linear-fake.ts";
import { fakeMonday, sendMondayEvent, statusChanged } from "./monday-fake.ts";
import { fakeNotion, propertiesUpdated, sendNotionEvent } from "./notion-fake.ts";
import { fakeShortcut, sendShortcutEvent, storyMoved } from "./shortcut-fake.ts";
import { cardMoved, fakeTrello, sendTrelloEvent } from "./trello-fake.ts";
import { WR_FOLDERS, WR_STATUS, fakeWrike, sendWrikeEvents, statusEvent } from "./wrike-fake.ts";
import { TW_LISTS, TW_PROJECT, fakeTeamwork, sendTeamworkEvent } from "./teamwork-fake.ts";
import { stored, testDeps } from "./harness.ts";
import {
  addMember,
  authCookie,
  makeAsanaConnection,
  makeAsanaDestination,
  makeBasecampConnection,
  makeBasecampDestination,
  makeConnection,
  makeDestination,
  makeIssue,
  makeLinearConnection,
  makeLinearDestination,
  makeMondayConnection,
  makeMondayDestination,
  makeNotionConnection,
  makeNotionDestination,
  makeProject,
  makeShortcutConnection,
  makeShortcutDestination,
  makeWrikeConnection,
  makeTeamworkConnection,
  makeWrikeDestination,
  makeTrelloConnection,
  makeTrelloDestination,
  makeUser,
  REPORT_METADATA,
  settled,
  teamOf,
} from "./helpers.ts";

// Outgoing webhooks: Settings -> Destinations -> Webhook. A Team admin adds
// an endpoint by its URL, the project sends every new report to it, signed
// the Standard Webhooks way. (Incoming webhooks are webhooks.int.test.ts.)

vi.mock("../src/lib/transcription.ts", () => ({
  transcribeAudio: vi.fn(),
  transcriptionEnabled: () => false,
}));

// The backend as configured, but sending with the global fetch that
// fakeReceiver stubs instead of over a socket of its own (pinnedFetch, which
// webhook-fetch.test.ts covers).
const { integrations: configured = {}, ...options } = fromEnv();
const viaGlobalFetch = (input: string | URL | Request, init?: RequestInit) => globalThis.fetch(input, init);
const input = {
  ...options,
  integrations: { ...configured, webhook: { ...configured.webhook!, fetch: viaGlobalFetch as typeof fetch } },
};
const app = createApp(input);
// The retry job over the same parts, run at a time the test picks.
const deps = resolveDeps(input);
const retryAt = (ms: number) => retryDueDeliveries(deps, { now: () => new Date(Date.now() + ms) });

afterEach(() => {
  vi.unstubAllGlobals();
});

const JSON_HEADERS = { "content-type": "application/json" };
const HOOK = "https://hooks.zapier.com/hooks/catch/123/abcdef/";
/** The Done state of the Shortcut fake's Engineering workflow. */
const DONE_STATE = 500000013;

interface Received {
  url: string;
  headers: Record<string, string>;
  raw: string;
  body: { type: string; timestamp: string; data: Record<string, unknown> };
}

/** Answers every POST to hooks.zapier.com with the next status queued (200
 *  once the queue is empty) and records what came. */
function fakeReceiver(...statuses: number[]) {
  const received: Received[] = [];
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "hooks.zapier.com") return realFetch(input, init);
    const raw = typeof init?.body === "string" ? init.body : "";
    received.push({
      url: url.toString(),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      raw,
      body: JSON.parse(raw) as Received["body"],
    });
    const status = statuses.shift() ?? 200;
    return new Response(status === 200 ? '{"status":"success"}' : "nope", { status });
  });
  return received;
}

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  return { me, project, cookie, headers: { cookie, ...JSON_HEADERS }, teamId: await teamOf(me.id) };
}

async function addWebhook(headers: Record<string, string>, teamId: string, url = HOOK) {
  return app.request("/api/integrations/webhook", {
    method: "POST",
    headers,
    body: JSON.stringify({ teamId, url }),
  });
}

/** An endpoint, and the project sending to it. */
async function connected() {
  const s = await setup();
  return { ...s, ...(await sendingTo(s)) };
}

/** Another endpoint at `url` for the project, sent `events` when given. */
async function sendingTo(
  s: { project: { id: string }; headers: Record<string, string>; teamId: string },
  url = HOOK,
  events?: string[],
) {
  const res = await addWebhook(s.headers, s.teamId, url);
  expect(res.status).toBe(201);
  const { connection, endpoint } = (await res.json()) as {
    connection: { id: string; label: string };
    endpoint: { url: string; secret: string };
  };
  const saved = await saveWebhook(s, connection.id, events ? { config: { events } } : {});
  expect(saved.status).toBe(200);
  return { connection, endpoint, destination: (await saved.json()) as { id: string; config: { events?: string[] } } };
}

function saveWebhook(
  s: { project: { id: string }; headers: Record<string, string> },
  connectionId: string,
  body: object = {},
) {
  return app.request(`/api/projects/${s.project.id}/destinations/webhook`, {
    method: "PUT",
    headers: s.headers,
    body: JSON.stringify({ connectionId, ...body }),
  });
}

/** Throws unless `hook` is signed with `secret`; returns what it carried. */
function verify(secret: string, hook: Received) {
  return new Webhook(secret).verify(hook.raw, {
    "webhook-id": hook.headers["webhook-id"]!,
    "webhook-timestamp": hook.headers["webhook-timestamp"]!,
    "webhook-signature": hook.headers["webhook-signature"]!,
  });
}

async function ingest(projectKey: string, metadata: object = REPORT_METADATA) {
  const fd = new FormData();
  fd.append(
    "json",
    JSON.stringify({
      projectKey,
      kind: "bug",
      text: "Invoice total is wrong",
      metadata,
    }),
  );
  fd.append("screenshot", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "s.png", { type: "image/png" }));
  const res = await app.request("/ingest", { method: "POST", body: fd });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

describe("adding a webhook", () => {
  it("makes a signing secret, and shows members a label instead of the URL", async () => {
    const { headers, teamId } = await setup();

    const res = await addWebhook(headers, teamId);

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      connection: { id: string; provider: string; label: string; auth: string };
      endpoint: { url: string; secret: string };
    };
    expect(body.endpoint.url).toBe(HOOK);
    expect(body.endpoint.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(body.connection).toMatchObject({ provider: "webhook", auth: "secret", label: "hooks.zapier.com/…cdef" });

    const member = await makeUser();
    await addMember(teamId, member.id, "member");
    const listed = await app.request(`/api/integrations?teamId=${teamId}`, {
      headers: { cookie: await authCookie(member.id) },
    });
    const raw = await listed.text();
    expect(JSON.parse(raw)).toMatchObject({ webhook: { available: true } });
    expect(raw).not.toContain("/hooks/catch/123");
    expect(raw).not.toContain(body.endpoint.secret);
    // Sealed at rest: neither the URL nor the secret is readable in the row.
    const [row] = await stored.connections();
    expect(row?.credentials).not.toContain("zapier");
    expect(row?.credentials).not.toContain(body.endpoint.secret);
  });

  it("shows the URL and secret again to the Team's admins only", async () => {
    const { connection, endpoint, cookie, teamId } = await connected();

    const mine = await app.request(`/api/integrations/connections/${connection.id}/webhook`, { headers: { cookie } });
    expect(await mine.json()).toEqual(endpoint);

    const member = await makeUser();
    await addMember(teamId, member.id, "member");
    const theirs = await app.request(`/api/integrations/connections/${connection.id}/webhook`, {
      headers: { cookie: await authCookie(member.id) },
    });
    expect(theirs.status).toBe(403);
  });

  it("refuses an address that isn't public https", async () => {
    const { headers, teamId } = await setup();
    for (const url of [
      "http://hooks.zapier.com/x",
      "https://localhost:5678/webhook/x",
      "https://169.254.169.254/",
      "nope",
    ]) {
      const res = await addWebhook(headers, teamId, url);
      expect(res.status, url).toBe(400);
    }
    expect(await stored.connections()).toEqual([]);
  });

  it("refuses a public name that resolves to a private address", async () => {
    const internal = createApp({
      ...options,
      integrations: {
        ...configured,
        webhook: { ...configured.webhook!, resolveHost: async () => ["169.254.169.254"] },
      },
    });
    const { headers, teamId } = await setup();

    const res = await internal.request("/api/integrations/webhook", {
      method: "POST",
      headers,
      body: JSON.stringify({ teamId, url: "https://metadata.attacker.example/latest" }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("public address") });
  });

  it("is for the Team's admins", async () => {
    const { teamId } = await setup();
    const member = await makeUser();
    await addMember(teamId, member.id, "member");
    const res = await addWebhook({ cookie: await authCookie(member.id), ...JSON_HEADERS }, teamId);
    expect(res.status).toBe(403);
  });

  it("answers 503 on a deployment without INTEGRATIONS_ENCRYPTION_KEY", async () => {
    const { webhook: _webhook, ...integrations } = configured;
    const without = createApp({ ...options, integrations });
    const { headers, teamId, cookie } = await setup();

    const res = await without.request("/api/integrations/webhook", {
      method: "POST",
      headers,
      body: JSON.stringify({ teamId, url: HOOK }),
    });
    expect(res.status).toBe(503);
    const state = await without.request(`/api/integrations?teamId=${teamId}`, { headers: { cookie } });
    expect(await state.json()).toMatchObject({ webhook: { available: false } });
  });
});

describe("sending reports to a webhook", () => {
  it("POSTs each new report, signed so a Standard Webhooks library verifies it", async () => {
    const received = fakeReceiver();
    const { project, endpoint } = await connected();

    const id = await ingest(project.key);
    const [delivery] = await settled(id);

    expect(delivery).toMatchObject({ status: "sent", provider: "webhook", externalId: `msg_${id}`, externalUrl: null });
    expect(received).toHaveLength(1);
    const [hook] = received;
    expect(hook!.url).toBe(HOOK);
    // Throws unless the signature, id and timestamp check out.
    const verified = new Webhook(endpoint.secret).verify(hook!.raw, {
      "webhook-id": hook!.headers["webhook-id"]!,
      "webhook-timestamp": hook!.headers["webhook-timestamp"]!,
      "webhook-signature": hook!.headers["webhook-signature"]!,
    });
    expect(verified).toMatchObject({
      type: "issue.created",
      data: {
        id,
        test: false,
        projectId: project.id,
        kind: "bug",
        text: "Invoice total is wrong",
        page: { url: "https://app.fabrikam.example/invoices/7", title: "Invoice 7" },
        reporter: { id: "u-9", name: "Ana Lima", email: "ana@fabrikam.example", phone: null },
        fields: { Organization: "Fabrikam Retail" },
        consoleErrors: ["TypeError: total is undefined"],
      },
    });
    const links = (verified as { data: { links: Record<string, string | null> } }).data.links;
    expect(links.dashboard).toContain(id);
    expect(links.screenshot).toMatch(/^https?:\/\//);
  });

  it("sends an app's steps, read from its events, and its crash", async () => {
    const received = fakeReceiver();
    const { project } = await connected();
    const fd = new FormData();
    fd.append(
      "json",
      JSON.stringify({ projectKey: project.key, kind: "bug", metadata: { ...REPORT_METADATA, platform: "android" } }),
    );
    const events = {
      v: 1,
      events: [
        { at: 9_000, type: "screen", name: "Checkout" },
        { at: 3_000, type: "tap", label: "Pay now", element: "button" },
      ],
    };
    fd.append("events", new File([JSON.stringify(events)], "events.json", { type: "application/json" }));
    const crash = {
      kind: "crash",
      at: 1_000,
      reason: "REASON_CRASH",
      exception: "IllegalStateException",
      stack: "boom\n\tat Pay.pay",
      appVersion: "2.3.0",
      build: "45",
    };
    fd.append("crash", new File([JSON.stringify(crash)], "crash.json", { type: "application/json" }));
    const res = await app.request("/ingest", { method: "POST", body: fd });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    expect((await settled(id))[0]).toMatchObject({ status: "sent" });
    const { data } = received[0]!.body;
    expect(data.title).toBe("Crash: IllegalStateException");
    expect(data.steps).toEqual([
      { at: 0, text: 'opened the "Checkout" screen' },
      { at: 6_000, text: 'tapped the "Pay now" button' },
      { at: 8_000, text: "the app crashed" },
      { at: 9_000, text: "started the report" },
    ]);
    expect(data.crash).toMatchObject({
      kind: "crash",
      reason: "REASON_CRASH",
      stackHead: "boom\n\tat Pay.pay",
      stackLines: 2,
    });
    expect(data.markdown).toContain("| Crashed | Crash: IllegalStateException, 1 s before the report, in 2.3.0 (45) |");
  });

  it("carries the page's Sentry ids, linked through the project's Sentry organization", async () => {
    const received = fakeReceiver();
    const { project, headers } = await connected();
    const patched = await app.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ sentryOrg: "fabrikam" }),
    });
    expect(patched.status).toBe(200);
    const eventId = "a".repeat(32);

    const id = await ingest(project.key, {
      ...REPORT_METADATA,
      sentry: { eventId, orgId: "1", host: "o1.ingest.sentry.io" },
    });
    await settled(id);

    expect(received[0]?.body).toMatchObject({
      data: {
        sentry: {
          eventId,
          org: "fabrikam",
          orgId: "1",
          links: { event: `https://fabrikam.sentry.io/issues/?query=${eventId}`, replay: null, trace: null },
          event: null,
        },
      },
    });
    const sent = received[0]?.body as { data: { markdown: string } } | undefined;
    expect(sent?.data.markdown).toContain("| Sentry event |");
  });

  it("sends a test report that says it is one", async () => {
    const received = fakeReceiver();
    const { project, headers } = await connected();

    const res = await app.request(`/api/projects/${project.id}/destinations/webhook/test`, { method: "POST", headers });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { externalId: string; url?: string };
    expect(body.externalId).toMatch(/^msg_test_/);
    expect(body.url).toBeUndefined();
    expect(received[0]?.body).toMatchObject({ type: "issue.created", data: { id: "test", test: true } });
  });

  it("records the receiver's answer when it refuses, and Retry sends again", async () => {
    const received = fakeReceiver(404);
    const { project, headers } = await connected();

    const id = await ingest(project.key);
    const [failed] = await settled(id);
    expect(failed).toMatchObject({ status: "failed", error: "The webhook answered HTTP 404: nope" });

    const retry = await app.request(`/api/issues/${id}/deliveries`, {
      method: "POST",
      headers,
      body: JSON.stringify({ provider: "webhook" }),
    });
    expect(retry.status).toBe(200);
    const [sent] = await settled(id);
    expect(sent).toMatchObject({ status: "sent", attempts: 2 });
    // The same message both times, so the receiver can drop a repeat.
    expect(received.map((r) => r.headers["webhook-id"])).toEqual([`msg_${id}`, `msg_${id}`]);
  });

  it("stops at a 410, the receiver saying the URL is gone, until a new one is added", async () => {
    const received = fakeReceiver(410);
    const { project, connection } = await connected();

    const first = await ingest(project.key);
    expect((await settled(first))[0]).toMatchObject({ status: "failed" });
    expect((await stored.connections()).find((c) => c.id === connection.id)).toMatchObject({ status: "needs_reauth" });

    const second = await ingest(project.key);
    const [stopped] = await settled(second);
    expect(stopped?.error).toContain("URL is gone");
    expect(received).toHaveLength(1);
  });

  it("doesn't stop at a 401: a webhook has no token of ours to reconnect", async () => {
    fakeReceiver(401);
    const { project, connection } = await connected();

    const id = await ingest(project.key);
    expect((await settled(id))[0]).toMatchObject({ status: "failed", error: "The webhook answered HTTP 401: nope" });
    expect((await stored.connections()).find((c) => c.id === connection.id)).toMatchObject({ status: "active" });
  });

  it("tries a failed delivery again on its own, later, as the same message", async () => {
    // 408 is not retried in place, so the schedule is all that brings it back.
    const received = fakeReceiver(408, 408);
    const { project } = await connected();

    const id = await ingest(project.key);
    const [failed] = await settled(id);
    expect(failed).toMatchObject({ status: "failed", attempts: 1, autoAttempts: 0 });
    // A minute, give or take the jitter.
    const wait = failed!.nextAttemptAt!.getTime() - failed!.updatedAt.getTime();
    expect(wait).toBeGreaterThan(50_000);
    expect(wait).toBeLessThan(70_000);

    // Not yet due.
    expect(await retryAt(0)).toEqual({ tried: 0, sent: 0 });
    expect(received).toHaveLength(1);

    expect(await retryAt(2 * 60_000)).toEqual({ tried: 1, sent: 0 });
    const [again] = await stored.deliveries(id);
    expect(again).toMatchObject({ status: "failed", attempts: 2, autoAttempts: 1 });
    // The second step is 5 minutes.
    expect(again!.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(2 * 60_000 + 4 * 60_000);

    expect(await retryAt(10 * 60_000)).toEqual({ tried: 1, sent: 1 });
    const [sent] = await stored.deliveries(id);
    expect(sent).toMatchObject({ status: "sent", attempts: 3, nextAttemptAt: null });
    expect(received.map((r) => r.headers["webhook-id"])).toEqual([`msg_${id}`, `msg_${id}`, `msg_${id}`]);

    // Nothing more to do.
    expect(await retryAt(24 * 3_600_000)).toEqual({ tried: 0, sent: 0 });
  });

  it("counts a retry it couldn't make, so a report it can't look up doesn't come back every minute", async () => {
    const received = fakeReceiver(408);
    const { project } = await connected();
    const id = await ingest(project.key);
    await settled(id);

    const lookup = vi.spyOn(getStore().issues, "get").mockRejectedValue(new Error("database hiccup"));
    try {
      expect(await retryAt(2 * 60_000)).toEqual({ tried: 1, sent: 0 });
      const [missed] = await stored.deliveries(id);
      expect(missed).toMatchObject({ status: "failed", attempts: 2, autoAttempts: 1 });
      // On to the second step (5 minutes), not due again a minute later.
      expect(missed!.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(2 * 60_000 + 4 * 60_000);
      expect(await retryAt(3 * 60_000)).toEqual({ tried: 0, sent: 0 });
    } finally {
      lookup.mockRestore();
    }
    expect(received).toHaveLength(1);

    expect(await retryAt(10 * 60_000)).toEqual({ tried: 1, sent: 1 });
    expect(received).toHaveLength(2);
  });

  it("waits out the receiver's Retry-After when it asks for longer", async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host !== "hooks.zapier.com") return realFetch(input, init);
      return new Response("slow down", { status: 429, headers: { "retry-after": "1800" } });
    });
    const { project } = await connected();

    const id = await ingest(project.key);
    const [failed] = await settled(id, 10_000);
    const wait = failed!.nextAttemptAt!.getTime() - failed!.updatedAt.getTime();
    expect(wait).toBeGreaterThanOrEqual(1_795_000);
    expect(wait).toBeLessThan(1_805_000);
  });

  it("leaves a failure that won't pass for a person to retry", async () => {
    const received = fakeReceiver(404);
    const { project } = await connected();

    const id = await ingest(project.key);
    const [failed] = await settled(id);
    expect(failed).toMatchObject({ status: "failed", nextAttemptAt: null });
    expect(await retryAt(24 * 3_600_000)).toEqual({ tried: 0, sent: 0 });
    expect(received).toHaveLength(1);
  });

  it("shows when a failed delivery will be tried again", async () => {
    fakeReceiver(408);
    const { project, headers } = await connected();

    const id = await ingest(project.key);
    const [failed] = await settled(id);
    const res = await app.request(`/api/issues/${id}`, { headers });
    const body = (await res.json()) as { deliveries: Array<{ status: string; nextAttemptAt?: string }> };
    expect(body.deliveries).toEqual([
      expect.objectContaining({ status: "failed", nextAttemptAt: failed!.nextAttemptAt!.toISOString() }),
    ]);
  });

  it("doesn't retry on its own while the destination is paused", async () => {
    const received = fakeReceiver(408);
    const { project, connection, headers } = await connected();
    const id = await ingest(project.key);
    await settled(id);
    await app.request(`/api/projects/${project.id}/destinations/webhook`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: connection.id, enabled: false }),
    });

    expect(await retryAt(2 * 60_000)).toEqual({ tried: 0, sent: 0 });
    expect(received).toHaveLength(1);
  });

  it("sends nothing while paused", async () => {
    const received = fakeReceiver();
    const { project, connection, headers } = await connected();
    await app.request(`/api/projects/${project.id}/destinations/webhook`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: connection.id, enabled: false }),
    });

    const id = await ingest(project.key);
    await new Promise((r) => setTimeout(r, 200));

    expect(await stored.deliveries(id)).toEqual([]);
    expect(received).toEqual([]);
  });
});

describe("several webhooks per project", () => {
  const OTHER = "https://hooks.zapier.com/hooks/catch/456/ghijkl/";

  it("sends each new report to every endpoint, each with its own delivery and Retry", async () => {
    const received = fakeReceiver(200, 500, 500);
    const s = await setup();
    const a = await sendingTo(s, HOOK);
    const b = await sendingTo(s, OTHER);

    const id = await ingest(s.project.key);
    const rows = await settled(id);

    expect(rows).toHaveLength(2);
    // Sent at once, so which endpoint got the 200 is down to timing; the
    // other was tried twice in place, and failed.
    expect(received).toHaveLength(3);
    expect(new Set(received.map((r) => r.url))).toEqual(new Set([HOOK, OTHER]));
    const failed = rows.find((r) => r.status === "failed");
    expect(failed).toBeDefined();
    const failedDest = failed!.destinationId;
    expect([a.destination.id, b.destination.id]).toContain(failedDest);
    // Each signed with its own endpoint's secret.
    for (const hook of received) verify(hook.url === HOOK ? a.endpoint.secret : b.endpoint.secret, hook);

    // Retry that one endpoint only: the other was sent, and stays as it was.
    const retry = await app.request(`/api/issues/${id}/deliveries`, {
      method: "POST",
      headers: s.headers,
      body: JSON.stringify({ provider: "webhook", destinationId: failedDest }),
    });
    expect(retry.status).toBe(200);
    const after = await settled(id);
    expect(after.every((r) => r.status === "sent")).toBe(true);
    expect(after.find((r) => r.destinationId === failedDest)).toMatchObject({ attempts: 2 });
    expect(after.find((r) => r.destinationId !== failedDest)).toMatchObject({ attempts: 1 });
  });

  it("lists each endpoint with its label, and tests and removes one at a time", async () => {
    const received = fakeReceiver();
    const s = await setup();
    const a = await sendingTo(s, HOOK);
    const b = await sendingTo(s, OTHER);

    const listed = (await (
      await app.request(`/api/projects/${s.project.id}/destinations`, { headers: s.headers })
    ).json()) as Array<{
      connectionId: string;
      label: string;
    }>;
    expect(listed.map((d) => [d.connectionId, d.label]).sort()).toEqual(
      [
        [a.connection.id, "hooks.zapier.com/…cdef"],
        [b.connection.id, "hooks.zapier.com/…ijkl"],
      ].sort(),
    );

    const test = await app.request(`/api/projects/${s.project.id}/destinations/webhook/test`, {
      method: "POST",
      headers: s.headers,
      body: JSON.stringify({ connectionId: b.connection.id }),
    });
    expect(test.status).toBe(200);
    expect(received.map((r) => r.url)).toEqual([OTHER]);

    const removed = await app.request(
      `/api/projects/${s.project.id}/destinations/webhook?connectionId=${a.connection.id}`,
      {
        method: "DELETE",
        headers: s.headers,
      },
    );
    expect(removed.status).toBe(200);
    expect((await stored.destinations()).map((d) => d.connectionId)).toEqual([b.connection.id]);
  });

  it("pauses one endpoint without the other", async () => {
    const received = fakeReceiver();
    const s = await setup();
    const a = await sendingTo(s, HOOK);
    await sendingTo(s, OTHER);
    expect((await saveWebhook(s, a.connection.id, { enabled: false })).status).toBe(200);

    const id = await ingest(s.project.key);
    const rows = await settled(id);

    expect(rows).toHaveLength(1);
    expect(received.map((r) => r.url)).toEqual([OTHER]);
  });

  it("takes five endpoints to a project, and refuses a sixth", async () => {
    fakeReceiver();
    const s = await setup();
    for (let n = 0; n < 5; n++) await sendingTo(s, `https://hooks.zapier.com/hooks/catch/${n}/endpoint${n}/`);

    const res = await addWebhook(s.headers, s.teamId, "https://hooks.zapier.com/hooks/catch/6/sixth/");
    const { connection } = (await res.json()) as { connection: { id: string } };
    const sixth = await saveWebhook(s, connection.id);

    expect(sixth.status).toBe(409);
    expect(await sixth.json()).toMatchObject({ code: "webhook_limit" });
    expect(await stored.destinations()).toHaveLength(5);
  });
});

describe("choosing a webhook's events", () => {
  it("sends a webhook saved without a choice new reports only, and keeps a choice a later save leaves out", async () => {
    const received = fakeReceiver();
    const s = await connected();
    expect(s.destination.config).toEqual({});

    const id = await ingest(s.project.key);
    await settled(id);
    const triaged = await app.request(`/api/issues/${id}`, {
      method: "PATCH",
      headers: s.headers,
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(triaged.status).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(received.map((r) => r.body.type)).toEqual(["issue.created"]);

    await saveWebhook(s, s.connection.id, { config: { events: ["issue.status_changed", "issue.created"] } });
    // Pausing from a client that knows nothing of events keeps them.
    await saveWebhook(s, s.connection.id, { enabled: false });
    expect((await stored.destinations())[0]).toMatchObject({
      enabled: false,
      config: { events: ["issue.created", "issue.status_changed"] },
    });
  });

  it("refuses an event it doesn't know, and an empty choice", async () => {
    const s = await connected();
    expect((await saveWebhook(s, s.connection.id, { config: { events: ["issue.deleted"] } })).status).toBe(400);
    expect((await saveWebhook(s, s.connection.id, { config: { events: [] } })).status).toBe(400);
  });

  it("doesn't send a new report to an endpoint that only takes status changes, by hand either", async () => {
    const received = fakeReceiver();
    const s = await setup();
    const { destination } = await sendingTo(s, HOOK, ["issue.status_changed"]);

    const id = await ingest(s.project.key);
    await new Promise((r) => setTimeout(r, 200));

    expect(await stored.deliveries(id)).toEqual([]);
    expect(received).toEqual([]);
    const sent = await app.request(`/api/issues/${id}/deliveries`, {
      method: "POST",
      headers: s.headers,
      body: JSON.stringify({ provider: "webhook", destinationId: destination.id }),
    });
    expect(sent.status).toBe(409);
    expect(received).toEqual([]);
  });

  it("sends a test of the first event the endpoint picked", async () => {
    const received = fakeReceiver();
    const s = await setup();
    const status = await sendingTo(s, HOOK, ["issue.status_changed", "feature.status_changed"]);
    const feature = await sendingTo(s, "https://hooks.zapier.com/hooks/catch/456/ghijkl/", ["feature.status_changed"]);

    for (const { connection } of [status, feature]) {
      const res = await app.request(`/api/projects/${s.project.id}/destinations/webhook/test`, {
        method: "POST",
        headers: s.headers,
        body: JSON.stringify({ connectionId: connection.id }),
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { externalId: string }).externalId).toMatch(/^msg_test_/);
    }

    expect(received[0]?.body).toMatchObject({
      type: "issue.status_changed",
      data: { id: "test", test: true, change: { from: "new", to: "resolved", actor: { type: "user", id: s.me.id } } },
    });
    expect(received[1]?.body).toMatchObject({
      type: "feature.status_changed",
      data: { id: "test", projectId: s.project.id, change: { from: "under_review", to: "planned" } },
    });
  });
});

describe("status change events", () => {
  it("sends issue.status_changed with the report, from, to, close reason and who", async () => {
    const received = fakeReceiver();
    const s = await setup();
    const { endpoint } = await sendingTo(s, HOOK, ["issue.status_changed"]);
    const issue = await makeIssue(s.project.id, { text: "Totals are off" });

    const res = await app.request(`/api/issues/${issue.id}`, {
      method: "PATCH",
      headers: s.headers,
      body: JSON.stringify({ status: "closed", closeReason: "duplicate" }),
    });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    const hook = received[0]!;
    expect(hook.headers["webhook-id"]).toMatch(/^msg_[0-9a-f-]{36}$/);
    expect(hook.headers["webhook-id"]).not.toBe(`msg_${issue.id}`);
    expect(verify(endpoint.secret, hook)).toMatchObject({
      type: "issue.status_changed",
      data: {
        id: issue.id,
        projectId: s.project.id,
        text: "Totals are off",
        change: {
          from: "new",
          to: "closed",
          closeReason: "duplicate",
          actor: { type: "user", id: s.me.id, name: expect.any(String) },
        },
      },
    });
    // Priority isn't a status: no event.
    await app.request(`/api/issues/${issue.id}`, {
      method: "PATCH",
      headers: s.headers,
      body: JSON.stringify({ priority: "high" }),
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(received).toHaveLength(1);
  });

  it("sends one event per report for a bulk change, only for the reports that moved, and none while paused", async () => {
    const received = fakeReceiver();
    const s = await setup();
    const { connection } = await sendingTo(s, HOOK, ["issue.status_changed"]);
    const [a, b, c] = [await makeIssue(s.project.id), await makeIssue(s.project.id), await makeIssue(s.project.id)];
    await app.request(`/api/issues/${c.id}`, {
      method: "PATCH",
      headers: s.headers,
      body: JSON.stringify({ status: "open" }),
    });
    await vi.waitFor(() => expect(received).toHaveLength(1));

    const res = await app.request("/api/issues", {
      method: "PATCH",
      headers: s.headers,
      body: JSON.stringify({ ids: [a.id, b.id, c.id], patch: { status: "open" } }),
    });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(3));
    expect(
      received
        .slice(1)
        .map((r) => (r.body.data as { id: string }).id)
        .sort(),
    ).toEqual([a.id, b.id].sort());
    expect(new Set(received.map((r) => r.headers["webhook-id"])).size).toBe(3);

    await saveWebhook(s, connection.id, { enabled: false });
    await app.request(`/api/issues/${a.id}`, {
      method: "PATCH",
      headers: s.headers,
      body: JSON.stringify({ status: "resolved" }),
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(received).toHaveLength(3);
  });

  it("sends the one event to every endpoint that takes it, under one message id", async () => {
    const received = fakeReceiver();
    const s = await setup();
    await sendingTo(s, HOOK, ["issue.status_changed"]);
    await sendingTo(s, "https://hooks.zapier.com/hooks/catch/456/ghijkl/", ["issue.created", "issue.status_changed"]);
    const issue = await makeIssue(s.project.id);

    await app.request(`/api/issues/${issue.id}`, {
      method: "PATCH",
      headers: s.headers,
      body: JSON.stringify({ status: "resolved" }),
    });
    await vi.waitFor(() => expect(received).toHaveLength(2));

    expect(received[0]!.headers["webhook-id"]).toBe(received[1]!.headers["webhook-id"]);
  });

  it("sends issue.status_changed when GitHub two-way sync moves the report", async () => {
    const number = Math.floor(Math.random() * 1e9);
    const url = `https://github.com/acme/web/issues/${number}`;
    const github = fakeGithub({ createIssue: () => ({ status: 201, body: { number, html_url: url } }) });
    const s = await setup();
    const gh = await makeConnection(s.me.id, "4242");
    await makeDestination(s.project.id, gh.id);
    const issue = await makeIssue(s.project.id);
    expect((await deliverIssue(testDeps, issue.id))[0]).toMatchObject({ status: "sent", externalUrl: url });
    const received = fakeReceiver();
    await sendingTo(s, HOOK, ["issue.status_changed"]);

    github.setIssue(number, "closed", "completed");
    const res = await sendGithubEvent(
      { action: "closed", installation: { id: 4242 }, issue: { html_url: url }, sender: { login: "octocat" } },
      { event: "issues", to: app },
    );
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(received[0]!.body).toMatchObject({
      type: "issue.status_changed",
      data: {
        id: issue.id,
        change: { from: "new", to: "resolved", closeReason: null, actor: { type: "github", id: null, name: "GitHub" } },
      },
    });
  });

  it("sends issue.status_changed when Linear two-way sync moves the report", async () => {
    const linear = fakeLinear();
    const s = await setup();
    const conn = await makeLinearConnection(s.me.id);
    await makeLinearDestination(s.project.id, conn.id);
    const issue = await makeIssue(s.project.id);
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ status: "sent" });
    const received = fakeReceiver();
    await sendingTo(s, HOOK, ["issue.status_changed"]);

    linear.move(delivery!.externalId!, "st-done");
    const res = await sendLinearEvent(
      {
        type: "Issue",
        action: "update",
        data: { id: delivery!.externalId },
        updatedFrom: { stateId: "st-triage" },
      },
      { to: app },
    );
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(received[0]!.body).toMatchObject({
      type: "issue.status_changed",
      data: {
        id: issue.id,
        change: { from: "new", to: "resolved", closeReason: null, actor: { type: "linear", id: null, name: "Linear" } },
      },
    });
  });

  it("sends issue.status_changed when Shortcut two-way sync moves the report", async () => {
    const shortcut = fakeShortcut();
    const s = await setup();
    const conn = await makeShortcutConnection(s.me.id);
    await makeShortcutDestination(s.project.id, conn.id);
    const issue = await makeIssue(s.project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ provider: "shortcut", status: "sent" });
    const storyId = Number(delivery!.externalId);
    const received = fakeReceiver();
    await sendingTo(s, HOOK, ["issue.status_changed"]);

    const story = shortcut.stories.get(storyId)!;
    const from = story.workflow_state_id;
    story.workflow_state_id = DONE_STATE;
    const res = await sendShortcutEvent(conn.id, storyMoved(storyId, from, DONE_STATE), conn.creds.webhookSecret, app);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(received[0]!.body).toMatchObject({
      type: "issue.status_changed",
      data: {
        id: issue.id,
        change: {
          from: "new",
          to: "resolved",
          closeReason: null,
          actor: { type: "shortcut", id: null, name: "Shortcut" },
        },
      },
    });
  });

  it("sends issue.status_changed when Trello two-way sync moves the report", async () => {
    const tr = fakeTrello();
    const s = await setup();
    const conn = await makeTrelloConnection(s.me.id);
    await makeTrelloDestination(s.project.id, conn);
    const issue = await makeIssue(s.project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ provider: "trello", status: "sent" });
    const received = fakeReceiver();
    await sendingTo(s, HOOK, ["issue.status_changed"]);

    const card = [...tr.cards.values()].find((c) => c.id === delivery!.externalId)!;
    card.idList = "l-done";
    const res = await sendTrelloEvent(conn.id, cardMoved(card, "l-todo", "l-done"), undefined, app);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(received[0]!.body).toMatchObject({
      type: "issue.status_changed",
      data: {
        id: issue.id,
        change: { from: "new", to: "resolved", closeReason: null, actor: { type: "trello", id: null, name: "Trello" } },
      },
    });
  });

  it("sends issue.status_changed when Asana two-way sync moves the report", async () => {
    const as = fakeAsana();
    const s = await setup();
    const conn = await makeAsanaConnection(s.me.id);
    const key = newWebhookKey();
    await makeAsanaDestination(s.project.id, conn, { webhook: { id: "9001", key, secret: "hook-secret" } });
    const issue = await makeIssue(s.project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ provider: "asana", status: "sent" });
    const received = fakeReceiver();
    await sendingTo(s, HOOK, ["issue.status_changed"]);

    const task = as.tasks.get(delivery!.externalId!)!;
    task.completed = true;
    const hook = {
      target: `${testEnv.PUBLIC_API_URL}/webhooks/asana/${conn.id}/${s.project.id}/${key}`,
      secret: "hook-secret",
    };
    const res = await sendAsanaEvent(hook, taskCompleted(task.gid), undefined, app);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(received[0]!.body).toMatchObject({
      type: "issue.status_changed",
      data: {
        id: issue.id,
        change: { from: "new", to: "resolved", closeReason: null, actor: { type: "asana", id: null, name: "Asana" } },
      },
    });
  });

  it("sends issue.status_changed when Notion two-way sync moves the report", async () => {
    const no = fakeNotion();
    const s = await setup();
    const conn = await makeNotionConnection(s.me.id);
    await makeNotionDestination(s.project.id, conn);
    const issue = await makeIssue(s.project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ provider: "notion", status: "sent" });
    const received = fakeReceiver();
    await sendingTo(s, HOOK, ["issue.status_changed"]);

    const page = no.pages.get(delivery!.externalId!)!;
    no.setStatus(page.id, "o-done");
    const res = await sendNotionEvent(propertiesUpdated(page.id), undefined, app);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(received[0]!.body).toMatchObject({
      type: "issue.status_changed",
      data: {
        id: issue.id,
        change: { from: "new", to: "resolved", closeReason: null, actor: { type: "notion", id: null, name: "Notion" } },
      },
    });
  });

  it("sends issue.status_changed when monday.com two-way sync moves the report", async () => {
    const mon = fakeMonday();
    const s = await setup();
    const conn = await makeMondayConnection(s.me.id);
    await makeMondayDestination(s.project.id, conn);
    const issue = await makeIssue(s.project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ provider: "monday", status: "sent" });
    const received = fakeReceiver();
    await sendingTo(s, HOOK, ["issue.status_changed"]);

    const item = mon.items.get(delivery!.externalId!)!;
    item.status = 1;
    const url = `${testEnv.PUBLIC_API_URL}/webhooks/monday/${conn.id}/${s.project.id}`;
    const res = await sendMondayEvent(url, statusChanged(item.id, { index: 1, text: "Done" }), undefined, app);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(received[0]!.body).toMatchObject({
      type: "issue.status_changed",
      data: {
        id: issue.id,
        change: {
          from: "new",
          to: "resolved",
          closeReason: null,
          actor: { type: "monday", id: null, name: "Monday.com" },
        },
      },
    });
  });

  it("sends issue.status_changed when Basecamp two-way sync moves the report", async () => {
    const bc = fakeBasecamp();
    const s = await setup();
    const conn = await makeBasecampConnection(s.me.id);
    const key = newBasecampWebhookKey();
    await makeBasecampDestination(s.project.id, conn, { webhook: { id: "7001", key } });
    const issue = await makeIssue(s.project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ provider: "basecamp", status: "sent" });
    const received = fakeReceiver();
    await sendingTo(s, HOOK, ["issue.status_changed"]);

    const todo = bc.todos.get(Number(delivery!.externalId))!;
    todo.completed = true;
    const url = `${testEnv.PUBLIC_API_URL}/webhooks/basecamp/${conn.id}/${s.project.id}/${key}`;
    const res = await sendBasecampEvent(url, todoEvent(todo.id), app);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(received[0]!.body).toMatchObject({
      type: "issue.status_changed",
      data: {
        id: issue.id,
        change: {
          from: "new",
          to: "resolved",
          closeReason: null,
          actor: { type: "basecamp", id: null, name: "Basecamp" },
        },
      },
    });
  });

  it("sends issue.status_changed when Wrike two-way sync moves the report", async () => {
    const wr = fakeWrike();
    const s = await setup();
    const conn = await makeWrikeConnection(s.me.id);
    const key = newWebhookKey();
    const hook = {
      id: "IEAAAFABJAWH0901",
      hookUrl: wrikeWebhookUrl(testEnv.PUBLIC_API_URL!, conn.id, s.project.id, key),
      secret: wrikeWebhookSecret({ encryptionKey: testEnv.INTEGRATIONS_ENCRYPTION_KEY! }, conn.id, s.project.id, key),
    };
    await makeWrikeDestination(s.project.id, conn, {
      webhook: { hooks: [{ id: hook.id, folderId: WR_FOLDERS.bugs }], key },
    });
    const issue = await makeIssue(s.project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ provider: "wrike", status: "sent" });
    const received = fakeReceiver();
    await sendingTo(s, HOOK, ["issue.status_changed"]);

    const task = wr.tasks.get(delivery!.externalId!)!;
    task.customStatusId = WR_STATUS.shipped;
    const res = await sendWrikeEvents(hook, [statusEvent(task, hook)], undefined, app);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(received[0]!.body).toMatchObject({
      type: "issue.status_changed",
      data: {
        id: issue.id,
        change: { from: "new", to: "resolved", closeReason: null, actor: { type: "wrike", id: null, name: "Wrike" } },
      },
    });
  });

  it.each(["webhook", "daily check"])("Teamwork %s sends issue.status_changed", async (source) => {
    const tw = fakeTeamwork();
    const s = await setup();
    const conn = await makeTeamworkConnection(s.me.id);
    // Saved through the API, so it has its signed webhooks.
    const saved = await app.request(`/api/projects/${s.project.id}/destinations/teamwork`, {
      method: "PUT",
      headers: s.headers,
      body: JSON.stringify({ connectionId: conn.id, config: { projectId: TW_PROJECT, tasklistId: TW_LISTS.bugs } }),
    });
    expect(saved.status).toBe(200);
    const issue = await makeIssue(s.project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery).toMatchObject({ provider: "teamwork", status: "sent" });
    const received = fakeReceiver();
    await sendingTo(s, HOOK, ["issue.status_changed"]);

    const task = tw.tasks.get(delivery!.externalId!)!;
    task.status = "completed";
    const completed = [...tw.hooks.values()].find((h) => h.event === "TASK.COMPLETED")!;
    if (source === "webhook") {
      const res = await sendTeamworkEvent(completed, task, undefined, app);
      expect(res.status).toBe(200);
    } else {
      await runDailyJobs(deps);
    }
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(received[0]!.body).toMatchObject({
      type: "issue.status_changed",
      data: {
        id: issue.id,
        change: {
          from: "new",
          to: "resolved",
          closeReason: null,
          actor: { type: "teamwork", id: null, name: "Teamwork" },
        },
      },
    });
  });

  it("sends feature.status_changed when a feature on the board moves", async () => {
    const received = fakeReceiver();
    const s = await setup();
    const { endpoint } = await sendingTo(s, HOOK, ["feature.status_changed"]);
    const created = await app.request(`/api/projects/${s.project.id}/features`, {
      method: "POST",
      headers: s.headers,
      body: JSON.stringify({ title: "CSV export", description: "Export invoices" }),
    });
    const feature = (await created.json()) as { id: string };

    // A title change isn't a status change.
    await app.request(`/api/features/${feature.id}`, {
      method: "PATCH",
      headers: s.headers,
      body: JSON.stringify({ title: "CSV and Excel export" }),
    });
    const moved = await app.request(`/api/features/${feature.id}`, {
      method: "PATCH",
      headers: s.headers,
      body: JSON.stringify({ status: "planned" }),
    });
    expect(moved.status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(verify(endpoint.secret, received[0]!)).toMatchObject({
      type: "feature.status_changed",
      data: {
        id: feature.id,
        projectId: s.project.id,
        title: "CSV and Excel export",
        description: "Export invoices",
        status: "planned",
        requestCount: 0,
        links: { dashboard: expect.stringContaining(`/projects/${s.project.id}/features/${feature.id}`) },
        change: { from: "under_review", to: "planned", actor: { type: "user", id: s.me.id } },
      },
    });
  });
});

describe("rolling a webhook's secret", () => {
  it("signs with the new and the old secret for a day, and shows both to admins", async () => {
    const received = fakeReceiver();
    const s = await connected();

    const res = await app.request(`/api/integrations/connections/${s.connection.id}/webhook/roll`, {
      method: "POST",
      headers: s.headers,
    });
    expect(res.status).toBe(200);
    const rolled = (await res.json()) as {
      url: string;
      secret: string;
      previousSecret: string;
      previousSecretUntil: string;
    };
    expect(rolled.url).toBe(HOOK);
    expect(rolled.secret).toMatch(/^whsec_/);
    expect(rolled.secret).not.toBe(s.endpoint.secret);
    expect(rolled.previousSecret).toBe(s.endpoint.secret);
    const until = new Date(rolled.previousSecretUntil).getTime() - Date.now();
    expect(until).toBeGreaterThan(23.9 * 3600_000);
    expect(until).toBeLessThanOrEqual(24 * 3600_000);

    const shown = await app.request(`/api/integrations/connections/${s.connection.id}/webhook`, {
      headers: { cookie: s.cookie },
    });
    expect(await shown.json()).toEqual(rolled);

    const id = await ingest(s.project.key);
    expect((await settled(id))[0]).toMatchObject({ status: "sent" });
    // A receiver on either secret takes it.
    expect(received[0]!.headers["webhook-signature"]!.split(" ")).toHaveLength(2);
    verify(rolled.secret, received[0]!);
    verify(s.endpoint.secret, received[0]!);
    // Still sealed at rest.
    const [row] = await stored.connections();
    expect(row?.credentials).not.toContain(rolled.secret);
    expect(row?.credentials).not.toContain(s.endpoint.secret);
  });

  it("is for the Team's admins, and not for a URL that is gone", async () => {
    fakeReceiver(410);
    const s = await connected();
    const member = await makeUser();
    await addMember(s.teamId, member.id, "member");
    const theirs = await app.request(`/api/integrations/connections/${s.connection.id}/webhook/roll`, {
      method: "POST",
      headers: { cookie: await authCookie(member.id) },
    });
    expect(theirs.status).toBe(403);

    await settled(await ingest(s.project.key));
    const gone = await app.request(`/api/integrations/connections/${s.connection.id}/webhook/roll`, {
      method: "POST",
      headers: s.headers,
    });
    expect(gone.status).toBe(409);
  });
});
