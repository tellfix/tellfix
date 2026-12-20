import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { pushStatusBatch } from "../src/integrations/syncs.ts";
import { getStore } from "../src/store/index.ts";
import type { IssueRecord } from "../src/store/types.ts";
import { fakeGithub } from "./github-fake.ts";
import { testDeps } from "./harness.ts";
import { authCookie, makeConnection, makeDestination, makeIssue, makeProject, makeUser } from "./helpers.ts";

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
  });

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
