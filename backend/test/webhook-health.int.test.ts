import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/create-app.ts";
import { resolveDeps } from "../src/deps.ts";
import type { EmailMessage } from "../src/email/types.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { sendFeatureStatusEvent, sendIssueStatusEvents } from "../src/integrations/webhook-events.ts";
import { stored } from "./harness.ts";
import { addMember, authCookie, makeIssue, makeProject, makeUser, teamOf } from "./helpers.ts";

// A webhook that keeps failing: its Team's owners and admins are emailed at
// most once a day per endpoint, and after WEBHOOK_AUTO_PAUSE_AFTER reports in
// a row fail for good (3 here) it is paused until someone presses Resume.

const emails: EmailMessage[] = [];
const { integrations: configured = {}, ...options } = fromEnv();
const viaGlobalFetch = (input: string | URL | Request, init?: RequestInit) => globalThis.fetch(input, init);
const input = {
  ...options,
  emailer: {
    async send(msg: EmailMessage) {
      emails.push(msg);
      return { id: crypto.randomUUID() };
    },
  },
  integrations: {
    ...configured,
    webhook: { ...configured.webhook!, fetch: viaGlobalFetch as typeof fetch, autoPauseAfter: 3 },
  },
};
const app = createApp(input);
const deps = resolveDeps(input);

afterEach(() => {
  vi.unstubAllGlobals();
  emails.length = 0;
});

const HOOK = "https://hooks.zapier.com/hooks/catch/123/abcdef/";
const t0 = new Date("2026-12-16T10:00:00.000Z");
const hoursLater = (h: number) => new Date(t0.getTime() + h * 3_600_000);

/** Answers each POST to hooks.zapier.com with the next status queued, 200
 *  once the queue is empty; counts them. */
function fakeReceiver(...statuses: number[]) {
  const received: string[] = [];
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (req: string | URL | Request, init?: RequestInit) => {
    const url = new URL(req instanceof Request ? req.url : String(req));
    if (url.host !== "hooks.zapier.com") return realFetch(req, init);
    received.push(url.toString());
    const status = statuses.shift() ?? 200;
    return new Response(status === 200 ? "ok" : "nope", { status });
  });
  return received;
}

/** An owner, an admin and a member, and the project sending `events` (the
 *  default: new reports) to a webhook. */
async function connected(events?: string[]) {
  const owner = await makeUser(`owner-${crypto.randomUUID()}@test.local`);
  const teamId = await teamOf(owner.id);
  const admin = await makeUser(`admin-${crypto.randomUUID()}@test.local`);
  const member = await makeUser(`member-${crypto.randomUUID()}@test.local`);
  await addMember(teamId, admin.id, "admin");
  await addMember(teamId, member.id, "member");
  const project = await makeProject(owner.id);
  const headers = { cookie: await authCookie(owner.id), "content-type": "application/json" };
  const added = await app.request("/api/integrations/webhook", {
    method: "POST",
    headers,
    body: JSON.stringify({ teamId, url: HOOK }),
  });
  expect(added.status).toBe(201);
  const { connection } = (await added.json()) as { connection: { id: string } };
  const save = (enabled: boolean) =>
    app.request(`/api/projects/${project.id}/destinations/webhook`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ connectionId: connection.id, enabled, ...(events && { config: { events } }) }),
    });
  expect((await save(true)).status).toBe(200);
  const destination = async () => (await stored.destinations()).find((d) => d.connectionId === connection.id)!;
  const listed = async () =>
    (await (await app.request(`/api/projects/${project.id}/destinations`, { headers })).json()) as Array<{
      connectionId: string;
      enabled: boolean;
      autoPaused?: { at: string; failures: number; lastError: string };
    }>;
  return { owner, admin, member, project, connection, save, destination, listed };
}

/** A new report, delivered at `now`. */
async function report(projectId: string, now: Date) {
  const issue = await makeIssue(projectId);
  return deliverIssue(deps, issue.id, { now: () => now });
}

describe("a webhook whose reports keep failing", () => {
  it("emails the Team's owners and admins, at most once a day per endpoint", async () => {
    // Two failures, a success, and another failure: never the 3 in a row
    // that pause it.
    fakeReceiver(404, 404, 200, 404);
    const { owner, admin, project } = await connected();
    const [first] = await report(project.id, t0);
    expect(first).toMatchObject({ status: "failed", nextAttemptAt: null });
    expect(emails.map((e) => e.to).sort()).toEqual([owner.email, admin.email].sort());
    const [mail] = emails;
    expect(mail!.subject).toBe("Webhook to hooks.zapier.com is failing: Test Project");
    expect(mail!.text).toContain("The webhook answered HTTP 404: nope");
    expect(mail!.text).toContain(`/projects/${project.id}/settings`);
    // Never the full URL: it is as good as a key.
    expect(mail!.text).not.toContain("abcdef");

    await report(project.id, hoursLater(5));
    expect(emails).toHaveLength(2);

    await report(project.id, hoursLater(6));
    expect(emails).toHaveLength(2);

    // A day after the first email, the next failure is told again.
    await report(project.id, hoursLater(25));
    expect(emails).toHaveLength(4);
    expect(emails[3]!.text).toContain("1 event from Test Project couldn't be delivered");
  });

  it("doesn't count a failure that will be tried again", async () => {
    fakeReceiver(500, 500);
    const { project, destination } = await connected();
    const [failed] = await report(project.id, t0);
    expect(failed?.nextAttemptAt).not.toBeNull();
    expect(await destination()).toMatchObject({ failureStreak: 0, enabled: true });
    expect(emails).toEqual([]);
  });

  it("starts the count over when a report gets through", async () => {
    fakeReceiver(404, 404, 200, 404, 404);
    const { project, destination } = await connected();
    for (const h of [0, 1, 2, 3, 4]) await report(project.id, hoursLater(h));
    expect(await destination()).toMatchObject({ failureStreak: 2, enabled: true, autoPaused: null });
  });

  it("pauses the endpoint after 3 in a row, says so, and Resume starts over", async () => {
    const received = fakeReceiver(404, 404, 404);
    const { owner, project, connection, save, destination, listed } = await connected();
    for (const h of [0, 1, 2]) await report(project.id, hoursLater(h));

    expect(await destination()).toMatchObject({
      enabled: false,
      failureStreak: 3,
      autoPaused: { at: hoursLater(2), failures: 3, lastError: "The webhook answered HTTP 404: nope" },
    });
    // The daily email went with the first failure; the pause is told anyway.
    const pausedMails = emails.filter((e) => e.subject.includes("paused"));
    expect(pausedMails.map((e) => e.to)).toContain(owner.email);
    expect(pausedMails[0]!.text).toContain("after 3 events in a row");
    const [shown] = await listed();
    expect(shown).toMatchObject({
      connectionId: connection.id,
      enabled: false,
      autoPaused: { at: hoursLater(2).toISOString(), failures: 3 },
    });

    // Paused: a new report isn't sent.
    expect(await report(project.id, hoursLater(3))).toEqual([]);
    expect(received).toHaveLength(3);

    expect((await save(true)).status).toBe(200);
    expect(await destination()).toMatchObject({ enabled: true, failureStreak: 0, autoPaused: null });
    expect((await listed())[0]?.autoPaused).toBeUndefined();
    const [sent] = await report(project.id, hoursLater(4));
    expect(sent?.status).toBe("sent");
  });
});

// #419: status events count the same as a report's last attempt. They have
// no retry schedule, so their one send (with its in-place retry) is final.
describe("a webhook whose status events keep failing", () => {
  const ALL = ["issue.created", "issue.status_changed", "feature.status_changed"];
  const nobody = { type: "user", id: null } as const;

  /** A report of the project moved from new to resolved, its event sent. */
  async function statusChange(projectId: string) {
    const issue = await makeIssue(projectId);
    await sendIssueStatusEvents(deps, [{ from: "new", issue: { ...issue, status: "resolved" } }], nobody);
  }

  /** A feature of the project moved from under review to planned. */
  async function featureMove(projectId: string) {
    const now = new Date().toISOString();
    await sendFeatureStatusEvent(
      deps,
      "under_review",
      {
        id: crypto.randomUUID(),
        projectId,
        title: "CSV export",
        status: "planned",
        isPublic: false,
        requestCount: 0,
        voteCount: 0,
        createdAt: now,
        updatedAt: now,
      },
      nobody,
    );
  }

  it("counts reports and status events in one run, and pauses after 3 of any kind", async () => {
    const received = fakeReceiver(404, 404, 404);
    const { owner, project, destination } = await connected(ALL);
    await report(project.id, t0);
    await statusChange(project.id);
    expect(await destination()).toMatchObject({ failureStreak: 2, enabled: true });
    await featureMove(project.id);

    expect(received).toHaveLength(3);
    expect(await destination()).toMatchObject({
      enabled: false,
      failureStreak: 3,
      autoPaused: { failures: 3, lastError: "The webhook answered HTTP 404: nope" },
    });
    const paused = emails.filter((e) => e.subject.includes("paused"));
    expect(paused.map((e) => e.to)).toContain(owner.email);

    // Paused: neither kind of status event is sent.
    await statusChange(project.id);
    await featureMove(project.id);
    expect(received).toHaveLength(3);
  });

  it("starts the count over when a status event gets through", async () => {
    fakeReceiver(404, 404, 200, 404);
    const { project, destination } = await connected(ALL);
    await report(project.id, t0);
    await report(project.id, hoursLater(1));
    expect(await destination()).toMatchObject({ failureStreak: 2 });
    await featureMove(project.id);
    expect(await destination()).toMatchObject({ failureStreak: 0, enabled: true });
    await statusChange(project.id);
    expect(await destination()).toMatchObject({ failureStreak: 1, enabled: true, autoPaused: null });
  });

  it("pauses an endpoint that takes only status events, emails its admins, and stops a bulk change part way", async () => {
    const received = fakeReceiver(...Array.from({ length: 40 }, () => 404));
    const { owner, admin, project, destination } = await connected(["issue.status_changed"]);
    await statusChange(project.id);
    expect(emails.map((e) => e.to).sort()).toEqual([owner.email, admin.email].sort());
    expect(emails[0]!.text).toContain("1 event from Test Project couldn't be delivered");

    // A bulk change of 20: the sends still queued once it is paused are dropped.
    const issues = await Promise.all(Array.from({ length: 20 }, () => makeIssue(project.id)));
    await sendIssueStatusEvents(
      deps,
      issues.map((issue) => ({ from: "new" as const, issue: { ...issue, status: "resolved" as const } })),
      nobody,
    );
    expect(await destination()).toMatchObject({ enabled: false, autoPaused: { failures: 3 } });
    expect(received.length).toBeLessThan(1 + 20);
  });

  it("drops what a bulk change still has queued once a person pauses the endpoint", async () => {
    const { project, save } = await connected(["issue.status_changed"]);
    const received: string[] = [];
    const realFetch = globalThis.fetch;
    let pausing: Promise<Response> | undefined;
    vi.stubGlobal("fetch", async (req: string | URL | Request, init?: RequestInit) => {
      const url = new URL(req instanceof Request ? req.url : String(req));
      if (url.host !== "hooks.zapier.com") return realFetch(req, init);
      received.push(url.toString());
      // Someone presses Pause while the first sends are on their way; they
      // are answered once it is saved.
      pausing ??= Promise.resolve(save(false));
      const saved = await pausing;
      expect(saved.status).toBe(200);
      return new Response("ok", { status: 200 });
    });
    const issues = await Promise.all(Array.from({ length: 20 }, () => makeIssue(project.id)));
    await sendIssueStatusEvents(
      deps,
      issues.map((issue) => ({ from: "new" as const, issue: { ...issue, status: "resolved" as const } })),
      nobody,
    );
    // Only those already started (one round of the pool, 6 at a time) went out.
    expect(received.length).toBeLessThanOrEqual(6);
  });

  it("doesn't count a test send", async () => {
    fakeReceiver(404);
    const { owner, project, connection, destination } = await connected(["issue.status_changed"]);
    const res = await app.request(`/api/projects/${project.id}/destinations/webhook/test`, {
      method: "POST",
      headers: { cookie: await authCookie(owner.id), "content-type": "application/json" },
      body: JSON.stringify({ connectionId: connection.id }),
    });
    expect(res.status).toBe(502);
    expect(await destination()).toMatchObject({ failureStreak: 0, enabled: true });
    expect(emails).toEqual([]);
  });
});
