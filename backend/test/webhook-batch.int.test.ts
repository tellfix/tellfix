import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { openShortcut } from "../src/integrations/shortcut.ts";
import { WEBHOOK_SYNC_CONCURRENCY } from "../src/integrations/webhook-batch.ts";
import { getStore } from "../src/store/index.ts";
import { testDeps } from "./harness.ts";
import {
  authCookie,
  makeAsanaConnection,
  makeIssue,
  makeProject,
  makeShortcutConnection,
  makeShortcutDestination,
  makeUser,
  makeWrikeConnection,
} from "./helpers.ts";
import { AS_PROJECT, AS_SECTIONS, AS_WORKSPACE, fakeAsana, sendAsanaEvent, taskCompleted } from "./asana-fake.ts";
import { fakeShortcut, sendShortcutEvent } from "./shortcut-fake.ts";
import { fakeWrike, sendWrikeEvents, statusEvent, WR_FOLDERS, WR_SPACE, WR_STATUS } from "./wrike-fake.ts";

vi.mock("../src/lib/transcription.ts", () => ({
  transcribeAudio: vi.fn(),
  transcriptionEnabled: () => false,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const JSON_HEADERS = { "content-type": "application/json" };
const READY = 500000011;
const DONE = 500000013;

function must<T>(value: T | null | undefined, label = "value"): T {
  if (value === null || value === undefined) throw new Error(`expected ${label}`);
  return value;
}

async function statusOf(issueId: string): Promise<IssueStatus | undefined> {
  return (await getStore().issues.get(issueId))?.status;
}

async function setupShortcut(pastSlugs: string[] = []) {
  const sc = fakeShortcut();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const conn = await makeShortcutConnection(me.id, pastSlugs.length > 0 ? { pastSlugs } : {});
  await makeShortcutDestination(project.id, conn.id);
  const creds = await openShortcut(must(testDeps.integrations.shortcut, "shortcut settings"), conn);
  return { sc, me, project, conn, secret: creds.webhookSecret };
}

async function setupAsana() {
  const as = fakeAsana();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  const conn = await makeAsanaConnection(me.id);
  const saved = await app.request(`/api/projects/${project.id}/destinations/asana`, {
    method: "PUT",
    headers: { cookie, ...JSON_HEADERS },
    body: JSON.stringify({
      connectionId: conn.id,
      config: {
        workspaceId: AS_WORKSPACE.gid,
        projectId: AS_PROJECT.gid,
        sectionId: must(AS_SECTIONS[0], "asana section").gid,
      },
    }),
  });
  expect(saved.status).toBe(200);
  const [hook] = [...as.hooks.values()];
  return { as, me, project, conn, hook: must(hook, "asana hook") };
}

async function setupWrike() {
  const wr = fakeWrike();
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  const conn = await makeWrikeConnection(me.id);
  const saved = await app.request(`/api/projects/${project.id}/destinations/wrike`, {
    method: "PUT",
    headers: { cookie, ...JSON_HEADERS },
    body: JSON.stringify({
      connectionId: conn.id,
      config: {
        spaceId: WR_SPACE,
        folderId: WR_FOLDERS.bugs,
      },
    }),
  });
  expect(saved.status).toBe(200);
  const [hook] = [...wr.hooks.values()];
  return { wr, me, project, conn, hook: must(hook, "wrike hook") };
}

describe("batched webhook delivery lookups and concurrency", () => {
  it("runs 1 batch lookup query and 0 outbound API calls for 50 unmatched Shortcut events (even with pastSlugs)", async () => {
    const { sc, conn, secret } = await setupShortcut(["legacy-acme", "oldest-acme"]);
    const integrations = getStore().integrations;
    const batchSpy = vi.spyOn(integrations, "findSentDeliveries");
    const singleSpy = vi.spyOn(integrations, "findSentDelivery");
    const callsBefore = sc.calls.length;

    const actions = Array.from({ length: 50 }, (_, i) => ({
      id: 900_000 + i,
      entity_type: "story",
      action: "update",
      name: `Unmatched ${i}`,
      changes: { workflow_state_id: { new: DONE, old: READY } },
    }));
    const res = await sendShortcutEvent(conn.id, { actions }, secret);
    expect(res.status).toBe(200);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(singleSpy).not.toHaveBeenCalled();
    expect(sc.calls.length).toBe(callsBefore);
  });

  it("runs 1 batch lookup query and 0 outbound API calls for 50 unmatched Asana events", async () => {
    const { as, hook } = await setupAsana();
    const integrations = getStore().integrations;
    const batchSpy = vi.spyOn(integrations, "findSentDeliveries");
    const singleSpy = vi.spyOn(integrations, "findSentDelivery");
    const callsBefore = as.calls.length;

    const events = Array.from({ length: 50 }, (_, i) => must(taskCompleted(`unmatched-${i}`).events[0]));
    const res = await sendAsanaEvent(hook, { events });
    expect(res.status).toBe(200);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(singleSpy).not.toHaveBeenCalled();
    expect(as.calls.length).toBe(callsBefore);
  });

  it("runs 1 batch lookup query and 0 outbound API calls for 50 unmatched Wrike events", async () => {
    const { wr, hook } = await setupWrike();
    const integrations = getStore().integrations;
    const batchSpy = vi.spyOn(integrations, "findSentDeliveriesByExternalIds");
    const singleSpy = vi.spyOn(integrations, "findSentDeliveryByExternalId");
    const callsBefore = wr.calls.length;

    const events = Array.from({ length: 50 }, (_, i) =>
      statusEvent({ id: `IEAAAFABKQ99${String(i).padStart(4, "0")}`, customStatusId: WR_STATUS.shipped }, hook),
    );
    const res = await sendWrikeEvents(hook, events);
    expect(res.status).toBe(200);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(singleSpy).not.toHaveBeenCalled();
    expect(wr.calls.length).toBe(callsBefore);
  });

  it("preserves newest-slug-first matching order in Shortcut batch lookups", async () => {
    const { sc, project, conn, secret } = await setupShortcut(["old-acme"]);
    const newerIssue = await makeIssue(project.id, { screenshotKey: null });
    const olderIssue = await makeIssue(project.id, { screenshotKey: null });
    const [dest] = await getStore().integrations.listDestinations(project.id);
    const destinationId = must(dest, "shortcut destination").id;

    // Seed two sent deliveries for the same story id 777: one under the current
    // slug ("acme") and one under the older slug ("old-acme").
    const claimNew = must(
      await getStore().integrations.claimDelivery({
        issueId: newerIssue.id,
        destinationId,
        provider: "shortcut",
        retry: false,
        now: new Date(),
      }),
    );
    await getStore().integrations.finishDelivery(claimNew, {
      ok: true,
      externalId: "777",
      url: "https://app.shortcut.com/acme/story/777",
    });
    const claimOld = must(
      await getStore().integrations.claimDelivery({
        issueId: olderIssue.id,
        destinationId,
        provider: "shortcut",
        retry: false,
        now: new Date(),
      }),
    );
    await getStore().integrations.finishDelivery(claimOld, {
      ok: true,
      externalId: "777",
      url: "https://app.shortcut.com/old-acme/story/777",
    });
    sc.stories.set(777, { id: 777, workflow_id: 500000010, workflow_state_id: DONE });

    const res = await sendShortcutEvent(
      conn.id,
      {
        actions: [
          {
            id: 777,
            entity_type: "story",
            action: "update",
            changes: { workflow_state_id: { new: DONE, old: READY } },
          },
        ],
      },
      secret,
    );
    expect(res.status).toBe(200);
    // Current slug wins over past slug.
    expect(await statusOf(newerIssue.id)).toBe("resolved");
    expect(await statusOf(olderIssue.id)).toBe("new");
  });

  it("processes 20 matched Asana tasks concurrently (faster than sequential) after one delivery lookup", async () => {
    const { as, project, hook } = await setupAsana();
    const issues = await Promise.all(Array.from({ length: 20 }, () => makeIssue(project.id, { screenshotKey: null })));
    const taskGids: string[] = [];
    for (const issue of issues) {
      const [delivery] = await deliverIssue(testDeps, issue.id);
      const gid = must(delivery?.externalId, "asana delivery externalId");
      must(as.tasks.get(gid), "asana task").completed = true;
      taskGids.push(gid);
    }

    // Wrap global fetch to add a 60ms latency to each Asana task GET and track max concurrency.
    const baseFetch = globalThis.fetch;
    let inFlight = 0;
    let maxInFlight = 0;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (
        url.host === "app.asana.com" &&
        (init?.method ?? "GET") === "GET" &&
        url.pathname.startsWith("/api/1.0/tasks/")
      ) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 60));
        inFlight -= 1;
      }
      return baseFetch(input, init);
    });

    const integrations = getStore().integrations;
    const batchSpy = vi.spyOn(integrations, "findSentDeliveries");
    const singleSpy = vi.spyOn(integrations, "findSentDelivery");

    const started = Date.now();
    const res = await sendAsanaEvent(hook, {
      events: taskGids.map((gid) => must(taskCompleted(gid).events[0])),
    });
    const elapsed = Date.now() - started;

    expect(res.status).toBe(200);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(singleSpy).not.toHaveBeenCalled();
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(WEBHOOK_SYNC_CONCURRENCY);
    // Sequential 20 * 60ms = 1200ms; bounded concurrent pool (5) finishes in ~4 waves (~240ms + DB).
    expect(elapsed).toBeLessThan(1_000);

    for (const issue of issues) {
      expect(await statusOf(issue.id)).toBe("resolved");
    }
  });

  it("reads each task as the connection is now: later tasks use the token the first ones refreshed", async () => {
    const { wr, me, project, hook } = await setupWrike();
    const tasks = [];
    const issues = await Promise.all(Array.from({ length: 12 }, () => makeIssue(project.id, { screenshotKey: null })));
    for (const issue of issues) {
      const [delivery] = await deliverIssue(testDeps, issue.id);
      const task = must(wr.tasks.get(must(delivery?.externalId, "wrike delivery externalId")), "wrike task");
      task.customStatusId = WR_STATUS.shipped;
      tasks.push(task);
    }
    // The access token runs out before the batch arrives.
    await makeWrikeConnection(me.id, { expiresAt: Date.now() - 1000 });

    const res = await sendWrikeEvents(
      hook,
      tasks.map((task) => statusEvent(task, hook)),
    );
    expect(res.status).toBe(200);
    for (const issue of issues) expect(await statusOf(issue.id)).toBe("resolved");
    // Only tasks started alongside the refresh may ask for one too; a later
    // one must not spend the refresh token it used up.
    const reads = wr.calls.flatMap((call, i) =>
      call.method === "GET" && call.path.startsWith("/api/v4/tasks/") ? [i] : [],
    );
    const lastRefresh = wr.calls.findLastIndex((call) => call.path === "/oauth2/token");
    expect(wr.refreshes().length).toBeGreaterThan(0);
    expect(lastRefresh).toBeLessThan(must(reads.slice(-issues.length)[WEBHOOK_SYNC_CONCURRENCY], "a later read"));
  });

  it("stops moving reports once status sync is turned off part way through a batch", async () => {
    const { as, project, conn, hook } = await setupAsana();
    const issues = await Promise.all(
      Array.from({ length: WEBHOOK_SYNC_CONCURRENCY + 3 }, () => makeIssue(project.id, { screenshotKey: null })),
    );
    const taskGids: string[] = [];
    for (const issue of issues) {
      const [delivery] = await deliverIssue(testDeps, issue.id);
      const gid = must(delivery?.externalId, "asana delivery externalId");
      must(as.tasks.get(gid), "asana task").completed = true;
      taskGids.push(gid);
    }
    const integrations = getStore().integrations;
    const dest = must((await integrations.listDestinations(project.id))[0], "asana destination");
    if (dest.provider !== "asana") throw new Error("expected an Asana destination");

    const baseFetch = globalThis.fetch;
    let turnedOff: Promise<unknown> | undefined;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if ((init?.method ?? "GET") === "GET" && url.pathname.startsWith("/api/1.0/tasks/")) {
        turnedOff ??= integrations.saveDestination({
          projectId: project.id,
          connectionId: conn.id,
          provider: "asana",
          config: { ...dest.config, syncStatus: false },
          enabled: true,
        });
        await turnedOff;
      }
      return baseFetch(input, init);
    });

    const res = await sendAsanaEvent(hook, { events: taskGids.map((gid) => must(taskCompleted(gid).events[0])) });
    expect(res.status).toBe(200);
    // Only the reads already under way when it was turned off still count.
    const statuses = await Promise.all(issues.map((issue) => statusOf(issue.id)));
    expect(statuses.filter((status) => status === "resolved").length).toBeLessThanOrEqual(WEBHOOK_SYNC_CONCURRENCY);
  });

  it("returns HTTP 500 on a fast transient Wrike read failure before the 4-second budget", async () => {
    const { wr, project, hook } = await setupWrike();
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const task = must(wr.tasks.get(must(delivery?.externalId, "wrike delivery externalId")), "wrike task");
    task.customStatusId = WR_STATUS.shipped;

    const baseFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (
        url.host === "www.wrike.com" &&
        (init?.method ?? "GET") === "GET" &&
        url.pathname.startsWith("/api/v4/tasks/")
      ) {
        return new Response(JSON.stringify({ errorDescription: "Temporary error" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      return baseFetch(input, init);
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const started = Date.now();
    const res = await sendWrikeEvents(hook, [statusEvent(task, hook)]);
    const elapsed = Date.now() - started;

    expect(res.status).toBe(500);
    expect(elapsed).toBeLessThan(2_000);
    expect(await statusOf(issue.id)).toBe("new");
    expect(errorSpy).toHaveBeenCalled();
  });

  it("returns HTTP 200 within the 4-second budget on a slow Wrike read and finishes the status update in the background", async () => {
    const { wr, project, hook } = await setupWrike();
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    const task = must(wr.tasks.get(must(delivery?.externalId, "wrike delivery externalId")), "wrike task");
    task.customStatusId = WR_STATUS.shipped;

    let releaseRead: (() => void) | undefined;
    const readBlocked = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const baseFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (
        url.host === "www.wrike.com" &&
        (init?.method ?? "GET") === "GET" &&
        url.pathname.startsWith("/api/v4/tasks/")
      ) {
        await readBlocked;
      }
      return baseFetch(input, init);
    });

    const started = Date.now();
    const res = await sendWrikeEvents(hook, [statusEvent(task, hook)]);
    const elapsed = Date.now() - started;

    expect(res.status).toBe(200);
    expect(elapsed).toBeGreaterThanOrEqual(3_800);
    expect(elapsed).toBeLessThan(4_900);
    // Not updated yet while the read is still blocked.
    expect(await statusOf(issue.id)).toBe("new");

    // Release the slow read: background work completes the status update.
    releaseRead?.();
    await vi.waitFor(async () => {
      expect(await statusOf(issue.id)).toBe("resolved");
    });
  }, 15_000);
});
