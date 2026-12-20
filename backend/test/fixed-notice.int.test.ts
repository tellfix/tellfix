import type { FixedReportsAnswer, Project } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/create-app.ts";
import { resolveDeps } from "../src/deps.ts";
import type { EmailMessage } from "../src/email/types.ts";
import { fromEnv } from "../src/from-env.ts";
import { sendResolutionEmailsForMoves } from "../src/lib/lifecycle-emails.ts";
import { getStore } from "../src/store/index.ts";
import { authCookie, makeIssue, makeProject, makeUser, REPORT_METADATA } from "./helpers.ts";

// Telling a reporter their report was resolved: the project's own message in
// the resolution email (lib/lifecycle-emails.ts), and the widget's "Fixed
// since you reported it" notice, which asks /ingest/fixed.

const sent: EmailMessage[] = [];
const emailer = {
  send: async (msg: EmailMessage) => {
    sent.push(msg);
    return { id: `msg_${sent.length}` };
  },
};
const app = createApp({ ...fromEnv(), emailer });
const deps = resolveDeps({ ...fromEnv(), emailer });

beforeEach(() => {
  sent.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function setup(
  settings: Partial<Pick<Project, "sendResolutionEmail" | "showFixedNotice" | "resolutionMessage">>,
) {
  const me = await makeUser();
  const project = await makeProject(me.id);
  if (Object.keys(settings).length > 0) await getStore().projects.update(project.id, settings);
  return { me, project: (await getStore().projects.get(project.id))!, cookie: await authCookie(me.id) };
}

function patch(path: string, cookie: string, body: unknown) {
  return app.request(path, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("PATCH /api/projects/:id fixed notice and message", () => {
  it("is off with no message for a new project, and saves what an admin sets, a blank message as none", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const cookie = await authCookie(me.id);
    const read = (await (await app.request(`/api/projects/${project.id}`, { headers: { cookie } })).json()) as Project;
    expect(read).toMatchObject({ showFixedNotice: false, resolutionMessage: null });

    const res = await patch(`/api/projects/${project.id}`, cookie, {
      showFixedNotice: true,
      resolutionMessage: "  Fixed in 2.4, thanks!  ",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ showFixedNotice: true, resolutionMessage: "Fixed in 2.4, thanks!" });

    const blank = await patch(`/api/projects/${project.id}`, cookie, { resolutionMessage: "   " });
    expect(((await blank.json()) as Project).resolutionMessage).toBeNull();
  });

  it("refuses a message longer than the limit", async () => {
    const { project, cookie } = await setup({});
    const res = await patch(`/api/projects/${project.id}`, cookie, { resolutionMessage: "x".repeat(1001) });
    expect(res.status).toBe(400);
  });
});

describe("the resolution email", () => {
  it("carries the project's message, escaped in the HTML", async () => {
    const { project, cookie } = await setup({
      sendResolutionEmail: true,
      resolutionMessage: "We shipped a fix <today>.",
    });
    const issue = await makeIssue(project.id, { text: "Total shows NaN", metadata: REPORT_METADATA });
    expect((await patch(`/api/issues/${issue.id}`, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.to).toBe("ana@fabrikam.example");
    expect(sent[0]?.text).toContain("We shipped a fix <today>.");
    expect(sent[0]?.html).toContain("We shipped a fix &lt;today&gt;.");
    expect(sent[0]?.text).toMatch(/\/unsubscribe\/[\w.-]+/);
  });

  it("goes once per report, whichever path resolves it: the dashboard, a bulk edit (MCP), or a tracker's sync", async () => {
    const { project, cookie } = await setup({ sendResolutionEmail: true });
    const issue = await makeIssue(project.id, { metadata: REPORT_METADATA });

    expect((await patch(`/api/issues/${issue.id}`, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await vi.waitFor(async () => expect((await getStore().issues.get(issue.id))?.resolutionEmailSentAt).toBeTruthy());

    // Reopened, then resolved by a bulk edit (what MCP update_issues sends)...
    await patch(`/api/issues/${issue.id}`, cookie, { status: "open" });
    expect((await patch("/api/issues", cookie, { ids: [issue.id], patch: { status: "resolved" } })).status).toBe(200);
    // ...and reopened again, then resolved by a tracker's status sync.
    await patch(`/api/issues/${issue.id}`, cookie, { status: "open" });
    const [row] = await getStore().triage!.apply([issue.id], { status: "resolved" }, null);
    await sendResolutionEmailsForMoves(deps, [{ from: "open", issue: row! }]);

    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toHaveLength(1);
  });
});

describe("POST /ingest/fixed", () => {
  function ask(projectKey: string, ids: string[], origin?: string) {
    return app.request("/ingest/fixed", {
      method: "POST",
      // as the widget sends it: JSON as text/plain, so no preflight
      headers: { "content-type": "text/plain;charset=UTF-8", ...(origin && { origin }) },
      body: JSON.stringify({ projectKey, ids }),
    });
  }

  it("says which of the asked-about reports are fixed, and which to stop asking about", async () => {
    const { project, cookie } = await setup({ showFixedNotice: true, resolutionMessage: "All better." });
    const fixed = await makeIssue(project.id);
    const open = await makeIssue(project.id);
    const closed = await makeIssue(project.id);
    const idea = await makeIssue(project.id, { kind: "feature" });
    const elsewhere = await makeIssue((await setup({ showFixedNotice: true })).project.id);
    await patch(`/api/issues/${fixed.id}`, cookie, { status: "resolved" });
    await patch(`/api/issues/${closed.id}`, cookie, { status: "closed", closeReason: "duplicate" });
    await patch(`/api/issues/${idea.id}`, cookie, { status: "resolved" });

    const res = await ask(project.key, [fixed.id, open.id, closed.id, idea.id, elsewhere.id, "gone", fixed.id]);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json()) as FixedReportsAnswer).toEqual({
      fixed: [fixed.id],
      forget: [closed.id, idea.id, elsewhere.id, "gone"],
      message: "All better.",
    });
  });

  it("tells of nothing while the project doesn't show the notice, so the browser stops asking", async () => {
    const { project, cookie } = await setup({ sendResolutionEmail: true, resolutionMessage: "x" });
    const fixed = await makeIssue(project.id);
    const open = await makeIssue(project.id);
    await patch(`/api/issues/${fixed.id}`, cookie, { status: "resolved" });
    expect(await (await ask(project.key, [fixed.id, open.id])).json()).toEqual({
      fixed: [],
      forget: [fixed.id, open.id],
      message: null,
    });
  });

  it("keeps to the project's allowed origins, and refuses an unknown key or a bad body", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id, ["https://shop.example"]);
    expect((await ask(project.key, [], "https://evil.example")).status).toBe(403);
    expect((await ask(project.key, [], "https://shop.example")).status).toBe(200);
    expect((await ask("pk_unknown", [])).status).toBe(401);
    expect(
      (
        await ask(
          project.key,
          Array.from({ length: 21 }, (_, i) => `id${i}`),
        )
      ).status,
    ).toBe(400);
    // More than the question can ever be: refused before it is parsed.
    const huge = await app.request("/ingest/fixed", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ projectKey: project.key, ids: [], padding: "x".repeat(10_000) }),
    });
    expect(huge.status).toBe(413);
  });
});
