import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueStatus } from "@tellfix/shared";

import { app } from "../src/app.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { githubSync } from "../src/integrations/github-sync.ts";
import { pushStatus } from "../src/integrations/status-sync.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import { fakeGithub, sendGithubEvent } from "./github-fake.ts";
import { testDeps } from "./harness.ts";
import { authCookie, makeConnection, makeDestination, makeIssue, makeProject, makeUser } from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

let lastNumber = 0;

/** A report already filed as a GitHub issue of its own in acme/web, through
 *  installation 4242. */
async function filed(opts: { syncStatus?: boolean } = {}) {
  const number = ++lastNumber;
  const url = `https://github.com/acme/web/issues/${number}`;
  const github = fakeGithub({ createIssue: () => ({ status: 201, body: { number, html_url: url } }) });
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
  const issue = await makeIssue(project.id);
  const [delivery] = await deliverIssue(testDeps, issue.id);
  expect(delivery).toMatchObject({ status: "sent", externalUrl: url });
  return { github, issue, url, number, path: `/repos/acme/web/issues/${number}`, cookie: await authCookie(me.id) };
}

function triage(path: string, cookie: string, body: unknown) {
  return app.request(path, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function statusOf(issueId: string) {
  const issue = await getStore().issues.get(issueId);
  return { status: issue?.status, closeReason: issue?.closeReason };
}

const pushToGithub = (before: IssueStatus, issue: Parameters<typeof pushStatus>[3]) =>
  pushStatus(testDeps, githubSync, before, issue);

describe("Tellfix to GitHub", () => {
  it("closes the GitHub issue when the report is resolved or closed, and reopens it", async () => {
    const { github, issue, cookie, path: issuePath } = await filed();
    const path = `/api/issues/${issue.id}`;

    expect((await triage(path, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(github.stateCalls()).toHaveLength(1));
    expect(github.stateCalls()[0]).toMatchObject({
      path: issuePath,
      body: { state: "closed", state_reason: "completed" },
    });

    expect((await triage(path, cookie, { status: "open" })).status).toBe(200);
    await vi.waitFor(() => expect(github.stateCalls()).toHaveLength(2));
    expect(github.stateCalls()[1]!.body).toEqual({ state: "open" });

    expect((await triage(path, cookie, { status: "closed", closeReason: "spam" })).status).toBe(200);
    await vi.waitFor(() => expect(github.stateCalls()).toHaveLength(3));
    expect(github.stateCalls()[2]!.body).toEqual({ state: "closed", state_reason: "not_planned" });
  });

  it("syncs a bulk edit", async () => {
    const { github, issue, cookie } = await filed();
    const res = await triage("/api/issues", cookie, { ids: [issue.id], patch: { status: "resolved" } });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(github.stateCalls()).toHaveLength(1));
  });

  it("leaves GitHub alone for a change that stays on one side, or with sync off", async () => {
    const { github, issue } = await filed();
    const row = (await getStore().issues.get(issue.id))!;
    const at = (status: IssueStatus) => ({ ...row, status });
    await pushToGithub("new", at("in_progress"));
    await pushToGithub("resolved", at("closed"));
    expect(github.stateCalls()).toEqual([]);

    const off = await filed({ syncStatus: false });
    await pushToGithub("new", { ...(await getStore().issues.get(off.issue.id))!, status: "resolved" });
    expect(off.github.stateCalls()).toEqual([]);
  });

  it("sends where the report is when it sends, not where the change left it", async () => {
    const { github, issue } = await filed();
    // A resolve whose push is overtaken by a reopen: the report is open again.
    const row = (await getStore().issues.get(issue.id))!;
    await pushToGithub("new", { ...row, status: "resolved" });
    expect(github.stateCalls().map((c) => c.body)).toEqual([{ state: "open" }]);
  });

  it("sends again when the report moves to the other side while GitHub takes the first", async () => {
    const { issue } = await filed();
    let first = true;
    const github = fakeGithub({
      setIssueState: async () => {
        // Reopened while the close is on its way.
        if (first) await getStore().triage.apply([issue.id], { status: "open" }, null);
        first = false;
        return { status: 200, body: {} };
      },
    });
    await getStore().triage.apply([issue.id], { status: "resolved" }, null);
    const row = (await getStore().issues.get(issue.id))!;
    await pushToGithub("new", row);
    expect(github.stateCalls().map((c) => c.body)).toEqual([
      { state: "closed", state_reason: "completed" },
      { state: "open" },
    ]);
  });

  it("logs a GitHub failure without throwing", async () => {
    const { issue } = await filed();
    fakeGithub({ setIssueState: () => ({ status: 403, body: { message: "Resource not accessible by integration" } }) });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const row = (await getStore().issues.get(issue.id))!;
    await pushToGithub("new", { ...row, status: "resolved" });
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Resource not accessible by integration"));
    error.mockRestore();
  });
});

describe("GitHub to Tellfix", () => {
  function send(url: string, action: string, opts: { installation?: number; sender?: string; id?: string } = {}) {
    return sendGithubEvent(
      {
        action,
        installation: { id: opts.installation ?? 4242 },
        issue: { html_url: url },
        sender: { login: opts.sender ?? "octocat" },
      },
      { event: "issues", id: opts.id },
    );
  }

  it("resolves the report when its issue is closed as completed, and reopens it", async () => {
    const { github, issue, url, number } = await filed();
    github.setIssue(number, "closed", "completed");
    expect(await (await send(url, "closed")).json()).toEqual({ received: true });
    expect(await statusOf(issue.id)).toEqual({ status: "resolved", closeReason: null });

    const events = await getStore().triage.listEvents(issue.id);
    expect(events).toMatchObject([{ kind: "status", from: "new", to: "resolved", actorId: null }]);

    github.setIssue(number, "open", "reopened");
    await send(url, "reopened");
    expect(await statusOf(issue.id)).toEqual({ status: "open", closeReason: null });
  });

  it("closes the report when its issue is closed as not planned", async () => {
    const { github, issue, url, number } = await filed();
    github.setIssue(number, "closed", "not_planned");
    await send(url, "closed");
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
  });

  it("closes the report as a duplicate", async () => {
    const { github, issue, url, number } = await filed();
    github.setIssue(number, "closed", "duplicate");
    await send(url, "closed");
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "duplicate" });
  });

  it("goes by where the issue is now, so a late or repeated event changes nothing", async () => {
    const { github, issue, url, number } = await filed();
    // Closed and reopened again before the "closed" event arrives.
    github.setIssue(number, "open", "reopened");
    const id = randomUUID();
    await send(url, "closed", { id });
    await send(url, "closed", { id });
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("keeps a report that is already done as it is", async () => {
    const { github, issue, url, cookie } = await filed();
    await triage(`/api/issues/${issue.id}`, cookie, { status: "closed", closeReason: "not_reproducible" });
    await vi.waitFor(() => expect(github.stateCalls()).toHaveLength(1));
    await send(url, "closed");
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "not_reproducible" });
  });

  it("ignores its own changes, other installations, other events, unknown issues, and sync off", async () => {
    const { github, issue, url, number } = await filed();
    github.setIssue(number, "closed", "completed");
    await send(url, "closed", { sender: `${testEnv.GITHUB_APP_SLUG}[bot]` });
    await send(url, "closed", { installation: 9999 });
    await send(url, "labeled");
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
    expect((await send("https://github.com/acme/web/issues/999999", "closed")).status).toBe(200);
    expect(github.calls.filter((c) => c.method === "GET")).toEqual([]);

    const off = await filed({ syncStatus: false });
    off.github.setIssue(off.number, "closed", "completed");
    await send(off.url, "closed");
    expect(await statusOf(off.issue.id)).toEqual({ status: "new", closeReason: null });
  });

  it("goes by the report as it is once GitHub answers", async () => {
    const { issue, url } = await filed();
    fakeGithub({
      getIssue: async () => {
        // Closed as won't fix in Tellfix while GitHub was being asked.
        await getStore().triage.apply([issue.id], { status: "closed", closeReason: "wont_fix" }, null);
        return { status: 200, body: { state: "closed", state_reason: "completed" } };
      },
    });
    expect((await send(url, "closed")).status).toBe(200);
    expect(await statusOf(issue.id)).toEqual({ status: "closed", closeReason: "wont_fix" });
  });

  it("answers 500, changing nothing, when GitHub can't say where the issue is", async () => {
    const { issue, url } = await filed();
    fakeGithub({ getIssue: () => ({ status: 502, body: { message: "Server Error" } }) });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await send(url, "closed")).status).toBe(500);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("failed to sync"), expect.any(Error));
    expect(await statusOf(issue.id)).toEqual({ status: "new", closeReason: null });
    error.mockRestore();
  });
});
