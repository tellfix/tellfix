import type { FixedReportsAnswer, Project, ReporterNotify } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/create-app.ts";
import { resolveDeps } from "../src/deps.ts";
import type { EmailMessage } from "../src/email/types.ts";
import { fromEnv } from "../src/from-env.ts";
import { deliverIssue } from "../src/integrations/dispatch.ts";
import { notifyFixed, reporterEmail, unsubscribeToken } from "../src/notify/reporter.ts";
import { getStore } from "../src/store/index.ts";
import { fakeGithub, sendGithubEvent } from "./github-fake.ts";
import {
  authCookie,
  makeConnection,
  makeDestination,
  makeIssue,
  makeProject,
  makeUser,
  REPORT_METADATA,
} from "./helpers.ts";

// Telling a reporter their bug was fixed (notify/): by email when a report
// becomes resolved, and in the widget, which asks /ingest/fixed.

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

const ON: ReporterNotify = { email: true, widget: true, message: null };

async function setup(notify: ReporterNotify = ON) {
  const me = await makeUser();
  const project = await makeProject(me.id);
  await getStore().projects.update(project.id, { reporterNotify: notify });
  return { me, project, cookie: await authCookie(me.id) };
}

function patch(path: string, cookie: string, body: unknown) {
  return app.request(path, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("PATCH /api/projects/:id reporterNotify", () => {
  it("is off for a new project, and saves what an admin sets, a blank message as none", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const cookie = await authCookie(me.id);
    const read = (await (await app.request(`/api/projects/${project.id}`, { headers: { cookie } })).json()) as Project;
    expect(read.reporterNotify).toEqual({ email: false, widget: false, message: null });

    const res = await patch(`/api/projects/${project.id}`, cookie, {
      reporterNotify: { email: true, widget: false, message: "  Fixed in 2.4, thanks!  " },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Project).reporterNotify).toEqual({
      email: true,
      widget: false,
      message: "Fixed in 2.4, thanks!",
    });
    const blank = await patch(`/api/projects/${project.id}`, cookie, {
      reporterNotify: { email: true, widget: true, message: "   " },
    });
    expect(((await blank.json()) as Project).reporterNotify.message).toBeNull();
  });

  it("refuses a message longer than the limit", async () => {
    const { project, cookie } = await setup();
    const res = await patch(`/api/projects/${project.id}`, cookie, {
      reporterNotify: { email: true, widget: true, message: "x".repeat(1001) },
    });
    expect(res.status).toBe(400);
  });
});

describe("emailing the reporter when their bug is resolved", () => {
  it("emails the identified reporter once the report is resolved, with the project's words and an unsubscribe link", async () => {
    const { project, cookie } = await setup({ email: true, widget: false, message: "We shipped a fix <today>." });
    const issue = await makeIssue(project.id, { text: "Total shows NaN", metadata: REPORT_METADATA });

    expect((await patch(`/api/issues/${issue.id}`, cookie, { status: "in_progress" })).status).toBe(200);
    expect((await patch(`/api/issues/${issue.id}`, cookie, { status: "resolved" })).status).toBe(200);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const [mail] = sent;
    expect(mail?.to).toBe("ana@fabrikam.example");
    expect(mail?.subject).toContain("Test Project");
    expect(mail?.text).toContain("We shipped a fix <today>.");
    expect(mail?.html).toContain("We shipped a fix &lt;today&gt;.");
    expect(mail?.text).toContain("Total shows NaN");
    expect(mail?.text).toMatch(/\/unsubscribe\/[\w.-]+/);

    // Resolved again from resolved is no change: no second email.
    await patch(`/api/issues/${issue.id}`, cookie, { priority: "high" });
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toHaveLength(1);
  });

  it("emails every reporter a bulk edit resolves", async () => {
    const { project, cookie } = await setup();
    const a = await makeIssue(project.id, { metadata: REPORT_METADATA });
    const b = await makeIssue(project.id, {
      metadata: {
        ...REPORT_METADATA,
        identity: undefined,
        fields: [{ label: "Contact", value: "Ben@Contoso.example", type: "email" }],
      },
    });
    const res = await patch("/api/issues", cookie, { ids: [a.id, b.id], patch: { status: "resolved" } });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(sent.map((m) => m.to).sort()).toEqual(["ana@fabrikam.example", "ben@contoso.example"]));
  });

  it("emails no one when the project hasn't turned it on, for a feature request, or without an address", async () => {
    const off = await setup({ email: false, widget: true, message: null });
    const offIssue = await makeIssue(off.project.id, { metadata: REPORT_METADATA });
    await patch(`/api/issues/${offIssue.id}`, off.cookie, { status: "resolved" });

    const on = await setup();
    const feature = await makeIssue(on.project.id, { kind: "feature", metadata: REPORT_METADATA });
    const anonymous = await makeIssue(on.project.id);
    await patch("/api/issues", on.cookie, { ids: [feature.id, anonymous.id], patch: { status: "resolved" } });
    // closed as won't fix is not fixed
    const wontFix = await makeIssue(on.project.id, { metadata: REPORT_METADATA });
    await patch(`/api/issues/${wontFix.id}`, on.cookie, { status: "closed", closeReason: "wont_fix" });

    await new Promise((r) => setTimeout(r, 100));
    expect(sent).toEqual([]);
  });

  it("stops after the reporter unsubscribes, for that project only", async () => {
    const { project, cookie } = await setup();
    const first = await makeIssue(project.id, { metadata: REPORT_METADATA });
    await patch(`/api/issues/${first.id}`, cookie, { status: "resolved" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const link = /\/unsubscribe\/([\w.-]+)/.exec(sent[0]?.text ?? "")?.[1];
    expect(link).toBeTruthy();

    // Opening the link only asks; nothing changes until the button posts.
    const page = await app.request(`/unsubscribe/${link}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<form method="post"');
    expect(await getStore().projects.hasOptedOut(project.id, "ana@fabrikam.example")).toBe(false);
    const done = await app.request(`/unsubscribe/${link}`, { method: "POST" });
    expect(done.status).toBe(200);
    expect(await getStore().projects.hasOptedOut(project.id, "ana@fabrikam.example")).toBe(true);

    const second = await makeIssue(project.id, { metadata: REPORT_METADATA });
    await patch(`/api/issues/${second.id}`, cookie, { status: "resolved" });
    await new Promise((r) => setTimeout(r, 100));
    expect(sent).toHaveLength(1);
  });

  it("refuses an unsubscribe link it didn't sign", async () => {
    const { project } = await setup();
    const forged = unsubscribeToken("another-secret", project.id, "ana@fabrikam.example");
    expect((await app.request(`/unsubscribe/${forged}`, { method: "POST" })).status).toBe(404);
    expect((await app.request("/unsubscribe/nonsense")).status).toBe(404);
    expect(await getStore().projects.hasOptedOut(project.id, "ana@fabrikam.example")).toBe(false);
  });

  it("emails when the report's GitHub issue is closed as completed, not when it is closed as not planned", async () => {
    const { me, project } = await setup();
    const conn = await makeConnection(me.id, "4242");
    await makeDestination(project.id, conn.id, { config: { owner: "acme", repo: "web", labels: [] } });
    const closeOnGithub = async (number: number, reason: "completed" | "not_planned") => {
      const url = `https://github.com/acme/web/issues/${number}`;
      const github = fakeGithub({ createIssue: () => ({ status: 201, body: { number, html_url: url } }) });
      const issue = await makeIssue(project.id, { metadata: REPORT_METADATA });
      expect(await deliverIssue(deps, issue.id)).toMatchObject([{ status: "sent", externalUrl: url }]);
      github.setIssue(number, "closed", reason);
      const res = await sendGithubEvent(
        { action: "closed", installation: { id: 4242 }, issue: { html_url: url }, sender: { login: "octocat" } },
        { event: "issues", to: app },
      );
      expect(await res.json()).toEqual({ received: true });
      return issue;
    };

    const wontFix = await closeOnGithub(9101, "not_planned");
    expect((await getStore().issues.get(wontFix.id))?.status).toBe("closed");
    const fixed = await closeOnGithub(9102, "completed");
    expect((await getStore().issues.get(fixed.id))?.status).toBe("resolved");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.to).toBe("ana@fabrikam.example");
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toHaveLength(1);
  });

  it("emails when a tracker's sync resolves the report, and never throws when the email fails", async () => {
    const { project } = await setup();
    const issue = await makeIssue(project.id, { metadata: REPORT_METADATA });
    const [row] = await getStore().triage!.apply([issue.id], { status: "resolved" }, null);
    await notifyFixed(deps, [{ from: "open", issue: row! }]);
    expect(sent).toHaveLength(1);

    const failing = resolveDeps({ ...fromEnv(), emailer: { send: () => Promise.reject(new Error("down")) } });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(notifyFixed(failing, [{ from: "open", issue: row! }])).resolves.toBeUndefined();
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
  });
});

describe("reporterEmail", () => {
  const base = { ...REPORT_METADATA, identity: undefined, fields: undefined };
  it("takes identify()'s address first, else an email field, lower-cased; null for anything else", () => {
    expect(reporterEmail({ metadata: { ...base, identity: { email: " Ana@X.example " } } })).toBe("ana@x.example");
    expect(
      reporterEmail({ metadata: { ...base, fields: [{ label: "E", value: "b@y.example", type: "email" }] } }),
    ).toBe("b@y.example");
    expect(reporterEmail({ metadata: { ...base, fields: [{ label: "E", value: "b@y.example" }] } })).toBeNull();
    expect(reporterEmail({ metadata: { ...base, identity: { email: "not an email" } } })).toBeNull();
    expect(reporterEmail({ metadata: base })).toBeNull();
  });
});

describe("POST /ingest/fixed", () => {
  function ask(projectKey: string, ids: string[], origin?: string) {
    return app.request("/ingest/fixed", {
      method: "POST",
      headers: { "content-type": "application/json", ...(origin && { origin }) },
      body: JSON.stringify({ projectKey, ids }),
    });
  }

  it("says which of the asked-about reports are fixed, and which to stop asking about", async () => {
    const { project, cookie } = await setup({ email: false, widget: true, message: "All better." });
    const fixed = await makeIssue(project.id);
    const open = await makeIssue(project.id);
    const closed = await makeIssue(project.id);
    const elsewhere = await makeIssue((await setup()).project.id);
    await patch(`/api/issues/${fixed.id}`, cookie, { status: "resolved" });
    await patch(`/api/issues/${closed.id}`, cookie, { status: "closed", closeReason: "duplicate" });

    const res = await ask(project.key, [fixed.id, open.id, closed.id, elsewhere.id, "gone"]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as FixedReportsAnswer;
    expect(body).toEqual({ fixed: [fixed.id], forget: [closed.id, elsewhere.id, "gone"], message: "All better." });
  });

  it("answers nothing while the project doesn't show the notice", async () => {
    const { project, cookie } = await setup({ email: true, widget: false, message: "x" });
    const fixed = await makeIssue(project.id);
    await patch(`/api/issues/${fixed.id}`, cookie, { status: "resolved" });
    expect(await (await ask(project.key, [fixed.id])).json()).toEqual({ fixed: [], forget: [], message: null });
  });

  it("keeps to the project's allowed origins, and refuses an unknown key or a bad body", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id, ["https://shop.example"]);
    expect((await ask(project.key, [], "https://evil.example")).status).toBe(403);
    expect((await ask(project.key, [], "https://shop.example")).status).toBe(200);
    expect((await ask("pk_unknown", [])).status).toBe(401);
    expect((await ask(project.key, Array.from({ length: 21 }, (_, i) => `id${i}`))).status).toBe(400);
    // More than the question can ever be: refused before it is parsed.
    const huge = await app.request("/ingest/fixed", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectKey: project.key, ids: [], padding: "x".repeat(10_000) }),
    });
    expect(huge.status).toBe(413);
  });

  it("answers a preflight from another origin", async () => {
    const res = await app.request("/ingest/fixed", {
      method: "OPTIONS",
      headers: {
        origin: "https://shop.example",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://shop.example");
  });
});
