import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { pushStatusBatch, pushStatusEverywhere } from "../src/integrations/syncs.ts";
import { getStore } from "../src/store/index.ts";
import type { IssueRecord } from "../src/store/types.ts";
import { fakeGithub } from "./github-fake.ts";
import { testDeps } from "./harness.ts";
import {
  authCookie,
  makeConnection,
  makeDestination,
  makeIssue,
  makeLinearConnection,
  makeLinearDestination,
  makeProject,
  makeUser,
} from "./helpers.ts";
import { fakeLinear } from "./linear-fake.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let lastNumber = 0;

async function setupProjectWithFiledIssues(count: number, opts: { syncStatus?: boolean; setDelayMs?: number } = {}) {
  let inFlight = 0;
  let peakInFlight = 0;
  const github = fakeGithub({
    createIssue: () => {
      const number = ++lastNumber;
      return { status: 201, body: { number, html_url: `https://github.com/acme/web/issues/${number}` } };
    },
    setIssueState: async () => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      if (opts.setDelayMs) await new Promise((r) => setTimeout(r, opts.setDelayMs));
      inFlight -= 1;
      return { status: 200, body: {} };
    },
  });

  const me = await makeUser();
  const project = await makeProject(me.id);
  const conn = await makeConnection(me.id, "4242");
  await makeDestination(project.id, conn.id, {
    config: {
      owner: "acme",
      repo: "web",
      labels: [],
      ...(opts.syncStatus !== undefined && { syncStatus: opts.syncStatus }),
    },
  });

  const issues: IssueRecord[] = [];
  for (let i = 0; i < count; i++) {
    const issue = await makeIssue(project.id, { screenshotKey: null });
    const [delivery] = await deliverIssue(testDeps, issue.id);
    expect(delivery?.status).toBe("sent");
    issues.push(issue);
  }

  return {
    me,
    project,
    conn,
    issues,
    github,
    cookie: await authCookie(me.id),
    peakInFlight: () => peakInFlight,
  };
}

function bulkTriage(cookie: string, ids: string[], patch: Record<string, unknown>) {
  return app.request("/api/issues", {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ ids, patch }),
  });
}

describe("bulk status sync worker pool and batch reads", () => {
  it("caps peak in-flight outbound tracker calls at 6 during a 24-issue bulk triage", async () => {
    const { issues, github, cookie, peakInFlight } = await setupProjectWithFiledIssues(24, { setDelayMs: 20 });

    const res = await bulkTriage(
      cookie,
      issues.map((i) => i.id),
      { status: "resolved" },
    );
    expect(res.status).toBe(200);

    await vi.waitFor(() => expect(github.stateCalls()).toHaveLength(24), { timeout: 10_000 });
    expect(peakInFlight()).toBeLessThanOrEqual(6);
    expect(peakInFlight()).toBeGreaterThan(1);
    for (const call of github.stateCalls()) {
      expect(call.body).toEqual({ state: "closed", state_reason: "completed" });
    }
  });

  it("shares the route’s single delivery batch and reads targets once for 100 issues", async () => {
    const { issues, github, cookie, peakInFlight } = await setupProjectWithFiledIssues(100, { setDelayMs: 5 });

    const integrations = getStore().integrations;
    const deliveryTargetsSpy = vi.spyOn(integrations, "deliveryTargets");
    const listDeliveriesSpy = vi.spyOn(integrations, "listDeliveries");

    const batchSpy = vi.spyOn(integrations, "listDeliveriesForIssues");
    const res = await bulkTriage(
      cookie,
      issues.map((i) => i.id),
      { status: "resolved" },
    );
    expect(res.status).toBe(200);

    await vi.waitFor(() => expect(github.stateCalls()).toHaveLength(100), { timeout: 15_000 });

    const statusSyncTargetCalls = deliveryTargetsSpy.mock.calls.filter(([, opts]) => opts.includePaused === true);
    expect(statusSyncTargetCalls).toHaveLength(1);
    expect(listDeliveriesSpy).not.toHaveBeenCalled();
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(batchSpy.mock.calls[0]?.[0]).toHaveLength(100);
    expect(peakInFlight()).toBeLessThanOrEqual(6);
  }, 20_000);

  it("performs zero listDeliveries and zero deliveryTargets queries when status does not cross the done boundary", async () => {
    const { issues, github, cookie } = await setupProjectWithFiledIssues(5);

    const integrations = getStore().integrations;
    const deliveryTargetsSpy = vi.spyOn(integrations, "deliveryTargets");
    const listDeliveriesSpy = vi.spyOn(integrations, "listDeliveries");

    // Direct call with moves that stay within open or within done
    await pushStatusBatch(testDeps, [
      { from: "new", issue: { ...issues[0], status: "in_progress" } as IssueRecord },
      { from: "resolved", issue: { ...issues[1], status: "closed" } as IssueRecord },
    ]);
    expect(deliveryTargetsSpy).not.toHaveBeenCalled();
    expect(listDeliveriesSpy).not.toHaveBeenCalled();
    expect(github.stateCalls()).toEqual([]);

    // Route-level bulk triage that stays on the open side (new -> in_progress)
    const res = await bulkTriage(
      cookie,
      issues.map((i) => i.id),
      { status: "in_progress" },
    );
    expect(res.status).toBe(200);
    // Give background tasks a moment to settle
    await new Promise((r) => setTimeout(r, 50));

    const statusSyncTargetCalls = deliveryTargetsSpy.mock.calls.filter(([, opts]) => opts.includePaused === true);
    expect(statusSyncTargetCalls).toHaveLength(0);
    expect(listDeliveriesSpy).not.toHaveBeenCalled();
    expect(github.stateCalls()).toEqual([]);
  });

  it("counts time spent loading targets against the start deadline", async () => {
    const { issues, github } = await setupProjectWithFiledIssues(2);
    const store = getStore();
    const updated = await store.triage.apply(
      issues.map((i) => i.id),
      { status: "resolved" },
      null,
    );
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    const load = store.integrations.deliveryTargets.bind(store.integrations);
    vi.spyOn(store.integrations, "deliveryTargets").mockImplementationOnce(async (...args) => {
      const targets = await load(...args);
      clock.mockReturnValue(1025);
      return targets;
    });
    await pushStatusBatch(
      testDeps,
      updated.map((issue) => ({ from: "new", issue })),
      { startWithinMs: 25 },
    );
    expect(github.stateCalls()).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("deadline"), {
      skipped: 2,
      total: 2,
      startWithinMs: 25,
    });
  });

  it("still syncs a healthy project when a different project fails to load", async () => {
    const { issues, github, me } = await setupProjectWithFiledIssues(1);
    const other = await makeProject(me.id);
    const failed = await makeIssue(other.id, { screenshotKey: null });
    const store = getStore();
    const [healthy] = await store.triage.apply(
      issues.map((i) => i.id),
      { status: "resolved" },
      null,
    );
    if (!healthy) throw new Error("Missing updated issue");
    const error = new Error("target lookup failed");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store.integrations, "deliveryTargets").mockRejectedValueOnce(error);
    await pushStatusBatch(testDeps, [
      { from: "new", issue: { ...failed, status: "resolved" } },
      { from: "new", issue: healthy },
    ]);
    expect(github.stateCalls()).toHaveLength(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(other.id), error);
  });

  it("deduplicates deliveryTargets per distinct project and respects syncStatus: false and except", async () => {
    const first = await setupProjectWithFiledIssues(2);
    const secondProject = await makeProject(first.me.id);
    await makeDestination(secondProject.id, first.conn.id, {
      config: { owner: "acme", repo: "web", labels: [] },
    });
    const thirdProject = await makeProject(first.me.id);
    await makeDestination(thirdProject.id, first.conn.id, {
      config: { owner: "acme", repo: "web", labels: [], syncStatus: false },
    });

    const secondIssues: IssueRecord[] = [];
    for (let i = 0; i < 2; i++) {
      const issue = await makeIssue(secondProject.id, { screenshotKey: null });
      await deliverIssue(testDeps, issue.id);
      secondIssues.push(issue);
    }
    const offIssue = await makeIssue(thirdProject.id, { screenshotKey: null });
    await deliverIssue(testDeps, offIssue.id);

    const allIssues = [...first.issues, ...secondIssues, offIssue];
    const updated = await getStore().triage.apply(
      allIssues.map((i) => i.id),
      { status: "resolved" },
      null,
    );

    const integrations = getStore().integrations;
    const deliveryTargetsSpy = vi.spyOn(integrations, "deliveryTargets");
    const listDeliveriesSpy = vi.spyOn(integrations, "listDeliveriesForIssues");

    // `except: "github"` should skip GitHub completely
    await pushStatusBatch(
      testDeps,
      updated.map((issue) => ({ from: "new", issue })),
      { except: "github" },
    );
    expect(first.github.stateCalls()).toEqual([]);

    deliveryTargetsSpy.mockClear();
    listDeliveriesSpy.mockClear();

    // Without `except`, 3 distinct projects -> 3 deliveryTargets calls,
    // and only the 4 issues in the 2 syncing projects read deliveries & push.
    await pushStatusBatch(
      testDeps,
      updated.map((issue) => ({ from: "new", issue })),
    );
    expect(deliveryTargetsSpy).toHaveBeenCalledTimes(3);
    expect(listDeliveriesSpy).toHaveBeenCalledTimes(1);
    expect(listDeliveriesSpy.mock.calls[0]?.[0]).toHaveLength(4);
    expect(first.github.stateCalls()).toHaveLength(4);
  });

  it("preserves the MAX_PUSHES re-read convergence loop and isolates per-delivery failures", async () => {
    const { issues } = await setupProjectWithFiledIssues(2);
    const updated = await getStore().triage.apply(
      issues.map((i) => i.id),
      { status: "resolved" },
      null,
    );

    const [firstIssue, secondIssue] = updated;
    expect(firstIssue).toBeDefined();
    expect(secondIssue).toBeDefined();

    let callCount = 0;
    const github = fakeGithub({
      setIssueState: async () => {
        callCount += 1;
        if (callCount === 1) {
          // First issue is reopened while its close is in flight
          if (firstIssue) await getStore().triage.apply([firstIssue.id], { status: "open" }, null);
          return { status: 200, body: {} };
        }
        if (callCount === 3) {
          // Second issue's close fails with 500; must log and not throw
          return { status: 500, body: { message: "boom" } };
        }
        return { status: 200, body: {} };
      },
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await pushStatusBatch(
      testDeps,
      updated.map((issue) => ({ from: "new", issue })),
      { concurrency: 1 },
    );

    // First issue sent close then re-read and sent open; second issue failed and logged
    expect(github.stateCalls().map((c) => c.body)).toEqual([
      { state: "closed", state_reason: "completed" },
      { state: "open" },
      { state: "closed", state_reason: "completed" },
    ]);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("could not sync issue"));
  });
});

function singleTriage(cookie: string, id: string, patch: Record<string, unknown>) {
  return app.request(`/api/issues/${id}`, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
}

async function setupMultiProviderIssue() {
  const github = fakeGithub({
    createIssue: () => {
      const number = ++lastNumber;
      return { status: 201, body: { number, html_url: `https://github.com/acme/web/issues/${number}` } };
    },
  });
  const linear = fakeLinear();

  const me = await makeUser();
  const project = await makeProject(me.id);
  const ghConn = await makeConnection(me.id, "4242");
  await makeDestination(project.id, ghConn.id, {
    config: { owner: "acme", repo: "web", labels: [] },
  });
  const linearConn = await makeLinearConnection(me.id);
  await makeLinearDestination(project.id, linearConn.id);

  const issue = await makeIssue(project.id, { screenshotKey: null });
  const deliveries = await deliverIssue(testDeps, issue.id);
  expect(deliveries).toHaveLength(2);
  expect(deliveries.every((d) => d.status === "sent")).toBe(true);

  return { me, project, issue, github, linear, cookie: await authCookie(me.id) };
}

describe("single-issue pushStatusEverywhere deduplication", () => {
  it("reads deliveries once and targets once when multiple providers are configured", async () => {
    const { project, issue, github, linear } = await setupMultiProviderIssue();
    const [updated] = await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    if (!updated) throw new Error("Missing updated issue");

    const integrations = getStore().integrations;
    const listDeliveriesSpy = vi.spyOn(integrations, "listDeliveries");
    const listDeliveriesForIssuesSpy = vi.spyOn(integrations, "listDeliveriesForIssues");
    const deliveryTargetsSpy = vi.spyOn(integrations, "deliveryTargets");

    await pushStatusEverywhere(testDeps, "new", updated);

    expect(listDeliveriesSpy).toHaveBeenCalledTimes(1);
    expect(listDeliveriesSpy).toHaveBeenCalledWith(issue.id);
    expect(listDeliveriesForIssuesSpy).not.toHaveBeenCalled();
    expect(deliveryTargetsSpy).toHaveBeenCalledTimes(1);
    expect(deliveryTargetsSpy).toHaveBeenCalledWith(project.id, { includePaused: true });
    expect(github.stateCalls()).toHaveLength(1);
    expect(github.stateCalls()[0]?.body).toEqual({ state: "closed", state_reason: "completed" });
    expect(linear.moves()).toEqual(["st-done"]);
  });

  it("shares the route's single delivery lookup in PATCH /api/issues/:id", async () => {
    const { project, issue, github, linear, cookie } = await setupMultiProviderIssue();

    const integrations = getStore().integrations;
    const listDeliveriesSpy = vi.spyOn(integrations, "listDeliveries");
    const listDeliveriesForIssuesSpy = vi.spyOn(integrations, "listDeliveriesForIssues");
    const deliveryTargetsSpy = vi.spyOn(integrations, "deliveryTargets");

    const res = await singleTriage(cookie, issue.id, { status: "resolved" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { deliveries?: unknown[] };
    expect(body.deliveries).toHaveLength(2);

    await vi.waitFor(() => {
      expect(github.stateCalls()).toHaveLength(1);
      expect(linear.moves()).toEqual(["st-done"]);
    });

    expect(listDeliveriesSpy).not.toHaveBeenCalled();
    expect(listDeliveriesForIssuesSpy).toHaveBeenCalledTimes(1);
    expect(listDeliveriesForIssuesSpy).toHaveBeenCalledWith([issue.id]);
    const statusSyncTargetCalls = deliveryTargetsSpy.mock.calls.filter(([, opts]) => opts.includePaused === true);
    expect(statusSyncTargetCalls).toHaveLength(1);
    expect(statusSyncTargetCalls[0]?.[0]).toBe(project.id);
  });

  it("skips deliveryTargets when an issue has no sent deliveries or only excluded-provider deliveries", async () => {
    const { me, project, github } = await setupProjectWithFiledIssues(1);
    const unsentIssue = await makeIssue(project.id, { screenshotKey: null });
    const [resolvedUnsent] = await getStore().triage.apply([unsentIssue.id], { status: "resolved" }, null);
    if (!resolvedUnsent) throw new Error("Missing updated unsent issue");

    const integrations = getStore().integrations;
    const listDeliveriesSpy = vi.spyOn(integrations, "listDeliveries");
    const deliveryTargetsSpy = vi.spyOn(integrations, "deliveryTargets");

    // 1. Issue with no sent deliveries -> 1 delivery read, 0 target reads
    await pushStatusEverywhere(testDeps, "new", resolvedUnsent);
    expect(listDeliveriesSpy).toHaveBeenCalledTimes(1);
    expect(deliveryTargetsSpy).not.toHaveBeenCalled();
    expect(github.stateCalls()).toEqual([]);

    // 2. Issue with sent delivery only for excluded provider -> 1 delivery read, 0 target reads
    const onlyGithub = await makeIssue(project.id, { screenshotKey: null });
    await deliverIssue(testDeps, onlyGithub.id);
    const [resolvedGithub] = await getStore().triage.apply([onlyGithub.id], { status: "resolved" }, null);
    if (!resolvedGithub) throw new Error("Missing updated github issue");

    listDeliveriesSpy.mockClear();
    deliveryTargetsSpy.mockClear();

    await pushStatusEverywhere(testDeps, "new", resolvedGithub, "github");
    expect(listDeliveriesSpy).toHaveBeenCalledTimes(1);
    expect(deliveryTargetsSpy).not.toHaveBeenCalled();
    expect(github.stateCalls()).toEqual([]);

    listDeliveriesSpy.mockClear();
    deliveryTargetsSpy.mockClear();

    // 3. Status does not cross done boundary -> 0 delivery reads, 0 target reads
    const openProject = await makeProject(me.id);
    const openIssue = await makeIssue(openProject.id, { screenshotKey: null });
    await pushStatusEverywhere(testDeps, "new", { ...openIssue, status: "in_progress" });
    expect(listDeliveriesSpy).not.toHaveBeenCalled();
    expect(deliveryTargetsSpy).not.toHaveBeenCalled();
  });

  it("handles undefined or rejected deliveriesByIssue without throwing and keeps same-provider deliveries sequential", async () => {
    const { issues, github, peakInFlight } = await setupProjectWithFiledIssues(1, { setDelayMs: 20 });
    const [issue] = issues;
    if (!issue) throw new Error("Missing issue");
    const [resolved] = await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    if (!resolved) throw new Error("Missing updated issue");

    const integrations = getStore().integrations;
    const [firstDelivery] = await integrations.listDeliveries(resolved.id);
    if (!firstDelivery) throw new Error("Missing delivery");
    const secondDelivery = {
      ...firstDelivery,
      id: `${firstDelivery.id}-2`,
      externalId: "999",
      externalUrl: "https://github.com/acme/web/issues/999",
    };

    const listDeliveriesSpy = vi.spyOn(integrations, "listDeliveries");
    const deliveryTargetsSpy = vi.spyOn(integrations, "deliveryTargets");

    // Undefined deliveriesByIssue returns cleanly without calling listDeliveries or deliveryTargets
    await pushStatusEverywhere(testDeps, "new", resolved, undefined, {
      deliveriesByIssue: Promise.resolve(undefined),
    });
    expect(listDeliveriesSpy).not.toHaveBeenCalled();
    expect(deliveryTargetsSpy).not.toHaveBeenCalled();

    // Rejected deliveriesByIssue is caught and logged without throwing
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = new Error("deliveries lookup failed");
    await expect(
      pushStatusEverywhere(testDeps, "new", resolved, undefined, {
        deliveriesByIssue: Promise.reject(boom),
      }),
    ).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(resolved.id), boom);
    expect(deliveryTargetsSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();

    // Two deliveries for the same provider run sequentially (peakInFlight === 1) with 0 listDeliveries + 1 target query
    await pushStatusEverywhere(testDeps, "new", resolved, undefined, {
      deliveriesByIssue: Promise.resolve(new Map([[resolved.id, [firstDelivery, secondDelivery]]])),
    });
    expect(listDeliveriesSpy).not.toHaveBeenCalled();
    expect(deliveryTargetsSpy).toHaveBeenCalledTimes(1);
    expect(github.stateCalls()).toHaveLength(2);
    expect(peakInFlight()).toBe(1);
  });
});
