import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket } from "../ticket.ts";
import {
  createJiraIssueComment,
  extractJiraCommentText,
  getJiraIssueState,
  jiraIssues,
  jiraLabels,
  parseJiraIssueUrl,
  transitionJiraIssue,
  type JiraIssuesOptions,
} from "./issues.ts";

const base = "https://api.atlassian.com/ex/jira/cloud-1/rest/api/3";

const file = (name: string) => ({ name, contentType: "image/png", load: async () => new Uint8Array([1, 2, 3]) });

const ticket: Ticket = {
  id: "iss_1",
  createdAt: "2026-12-15T09:30:00.000Z",
  text: "Save does nothing",
  metadata: {
    url: "https://app.example.com/",
    title: "Example",
    viewport: { width: 800, height: 600 },
    devicePixelRatio: 1,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
  },
  links: { dashboard: "https://app.tellfix.app/i/1", screenshot: "https://api.tellfix.app/f/shot" },
  files: { screenshot: file("screenshot.png") },
};

const options: JiraIssuesOptions = {
  cloudId: "cloud-1",
  siteUrl: "https://acme.atlassian.net/",
  projectId: "10001",
  token: "tok",
  issueTypeId: "10004",
  labels: ["tellfix", "user feedback"],
  priorityId: "3",
  environment: true,
  fields: { customfield_1: { id: "100" } },
  feature: { issueTypeId: "10006", labels: ["idea"] },
};

const created = { status: 201, body: { id: "20001", key: "WEB-7", self: `${base}/issue/20001` } };

describe("jiraIssues", () => {
  it("files the issue, attaches the screenshot, links back to Tellfix, and returns the browse link", async () => {
    const fetch = fakeFetch(created, { status: 200, body: [{ id: "1" }] }, { status: 201, body: { id: 1 } });
    const warnings: string[] = [];
    const result = await jiraIssues({ ...options, fetch, onWarning: (m) => warnings.push(m) }).deliver(ticket);
    expect(result).toEqual({ ok: true, externalId: "WEB-7", url: "https://acme.atlassian.net/browse/WEB-7" });
    expect(warnings).toEqual([]);

    const [create, attach, link] = fetch.calls;
    expect(create).toMatchObject({ url: `${base}/issue`, method: "POST", headers: { authorization: "Bearer tok" } });
    const fields = (create?.body as { fields: Record<string, unknown> } | undefined)?.fields ?? {};
    expect(fields).toMatchObject({
      project: { id: "10001" },
      issuetype: { id: "10004" },
      summary: "Save does nothing",
      labels: ["tellfix", "user-feedback"],
      priority: { id: "3" },
      customfield_1: { id: "100" },
      description: { type: "doc", version: 1 },
      environment: { type: "doc", version: 1 },
    });
    // The screenshot is attached, so its public link isn't in the description.
    expect(JSON.stringify(fields.description)).toContain("screenshot.png");
    expect(JSON.stringify(fields.description)).not.toContain("/f/shot");

    expect(attach).toMatchObject({
      url: `${base}/issue/WEB-7/attachments`,
      method: "POST",
      headers: { "x-atlassian-token": "no-check" },
    });
    expect(attach?.body).toBeInstanceOf(FormData);
    const sent = (attach?.body as FormData | undefined)?.get("file") as File;
    expect(sent.name).toBe("screenshot.png");
    expect(attach?.headers["content-type"]).toBeUndefined();

    expect(link).toMatchObject({
      url: `${base}/issue/WEB-7/remotelink`,
      body: { globalId: "tellfix:iss_1", object: { url: "https://app.tellfix.app/i/1", title: "Tellfix report" } },
    });
  });

  it("files a feature request with its own type and labels, and no environment when the type has none", async () => {
    const fetch = fakeFetch(created, { status: 200, body: [] }, { status: 200, body: {} });
    await jiraIssues({ ...options, fetch }).deliver({ ...ticket, kind: "feature", importance: "critical" });
    const fields = (fetch.calls[0]?.body as { fields: Record<string, unknown> } | undefined)?.fields ?? {};
    expect(fields).toMatchObject({ issuetype: { id: "10006" }, labels: ["idea"] });
    expect(fields.environment).toBeUndefined();
    expect(fields.priority).toBeUndefined();
  });

  it("still counts as sent when the screenshot won't attach, and puts its link back", async () => {
    const fetch = fakeFetch(
      created,
      { status: 413, body: { errorMessages: ["File too large"] } },
      { status: 204 },
      { status: 201, body: {} },
    );
    const warnings: string[] = [];
    const result = await jiraIssues({ ...options, fetch, onWarning: (m) => warnings.push(m) }).deliver(ticket);
    expect(result).toMatchObject({ ok: true, externalId: "WEB-7" });
    expect(warnings).toEqual(["could not attach screenshot.png to WEB-7: File too large"]);
    const update = fetch.calls[2];
    expect(update).toMatchObject({ url: `${base}/issue/WEB-7`, method: "PUT" });
    expect(JSON.stringify(update?.body)).toContain("https://api.tellfix.app/f/shot");
  });

  it("still counts as sent when the link back fails", async () => {
    const fetch = fakeFetch(
      created,
      { status: 200, body: [] },
      { status: 403, body: { errorMessages: ["No permission"] } },
    );
    const warnings: string[] = [];
    const result = await jiraIssues({ ...options, fetch, onWarning: (m) => warnings.push(m) }).deliver(ticket);
    expect(result.ok).toBe(true);
    expect(warnings).toEqual(["could not link WEB-7 back to Tellfix: No permission"]);
  });

  it("fails with Jira's per-field errors when the issue is refused", async () => {
    const fetch = fakeFetch({
      status: 400,
      body: { errorMessages: [], errors: { customfield_2: "Team is required." } },
    });
    expect(await jiraIssues({ ...options, fetch }).deliver(ticket)).toEqual({
      ok: false,
      status: 400,
      error: "customfield_2: Team is required.",
    });
    expect(fetch.calls).toHaveLength(1);
  });

  it("passes on the status of a token that can't be had", async () => {
    const { JiraApiError } = await import("./client.ts");
    const token = () => Promise.reject(new JiraApiError(401, null, "refresh refused"));
    expect(await jiraIssues({ ...options, token, fetch: fakeFetch() }).deliver(ticket)).toEqual({
      ok: false,
      status: 401,
      error: "token: refresh refused",
    });
  });
});

describe("jiraLabels", () => {
  it("trims, dashes spaces, and drops blanks and repeats", () => {
    expect(jiraLabels([" a b ", "a-b", "", "c"])).toEqual(["a-b", "c"]);
  });
});

describe("parseJiraIssueUrl", () => {
  it("reads the site and key of a browse link, and nothing else", () => {
    expect(parseJiraIssueUrl("https://acme.atlassian.net/browse/WEB-7")).toEqual({
      siteUrl: "https://acme.atlassian.net",
      key: "WEB-7",
    });
    expect(parseJiraIssueUrl("https://acme.atlassian.net/browse/WEB")).toBeNull();
    expect(parseJiraIssueUrl("https://acme.atlassian.net/browse/WEB-7/extra")).toBeNull();
    expect(parseJiraIssueUrl("https://github.com/a/b/issues/1")).toBeNull();
  });
});

describe("getJiraIssueState", () => {
  it("reads the status's category and the resolution", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        fields: { status: { name: "Closed", statusCategory: { key: "done" } }, resolution: { name: "Won't Do" } },
      },
    });
    expect(await getJiraIssueState({ cloudId: "cloud-1", key: "WEB-7", token: "t", fetch })).toEqual({
      ok: true,
      issue: { status: "Closed", category: "done", resolution: "Won't Do" },
    });
    expect(fetch.calls[0]?.url).toBe(`${base}/issue/WEB-7?fields=status%2Cresolution`);
  });

  it("falls back to the category's id when it has no key", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { fields: { status: { name: "Doing", statusCategory: { id: 4 } }, resolution: null } },
    });
    expect(await getJiraIssueState({ cloudId: "cloud-1", key: "WEB-7", token: "t", fetch })).toEqual({
      ok: true,
      issue: { status: "Doing", category: "indeterminate" },
    });
  });
});

describe("transitionJiraIssue", () => {
  const transitions = {
    transitions: [
      { id: "11", name: "Start", to: { name: "In Progress", statusCategory: { key: "indeterminate" } } },
      { id: "21", name: "Reopen", to: { name: "To Do", statusCategory: { key: "new" } } },
      { id: "31", name: "Done", to: { name: "Done", statusCategory: { key: "done" } } },
    ],
  };

  it("takes the first transition into done", async () => {
    const fetch = fakeFetch({ status: 200, body: transitions }, { status: 204 });
    expect(await transitionJiraIssue({ cloudId: "cloud-1", key: "WEB-7", token: "t", fetch, to: "done" })).toEqual({
      ok: true,
      moved: true,
      status: "Done",
    });
    expect(fetch.calls[1]).toMatchObject({
      url: `${base}/issue/WEB-7/transitions`,
      method: "POST",
      body: { transition: { id: "31" } },
    });
  });

  it("reopens to to do before in progress", async () => {
    const fetch = fakeFetch({ status: 200, body: transitions }, { status: 204 });
    await transitionJiraIssue({ cloudId: "cloud-1", key: "WEB-7", token: "t", fetch, to: "open" });
    expect(fetch.calls[1]?.body).toEqual({ transition: { id: "21" } });
  });

  it("moves nothing when no transition gets there (no permission, or no way in the workflow)", async () => {
    const fetch = fakeFetch({ status: 200, body: { transitions: [] } });
    expect(await transitionJiraIssue({ cloudId: "cloud-1", key: "WEB-7", token: "t", fetch, to: "done" })).toEqual({
      ok: true,
      moved: false,
    });
    expect(fetch.calls).toHaveLength(1);
  });

  it("fails when Jira refuses the transition (a screen wants a field)", async () => {
    const fetch = fakeFetch(
      { status: 200, body: transitions },
      { status: 400, body: { errors: { resolution: "Resolution is required." } } },
    );
    expect(await transitionJiraIssue({ cloudId: "cloud-1", key: "WEB-7", token: "t", fetch, to: "done" })).toEqual({
      ok: false,
      status: 400,
      error: "resolution: Resolution is required.",
    });
  });
});

describe("createJiraIssueComment", () => {
  it("posts an ADF comment and returns its id", async () => {
    const fetch = fakeFetch({ status: 201, body: { id: "10500" } });
    expect(
      await createJiraIssueComment({
        cloudId: "cloud-1",
        key: "WEB-7",
        body: "Line one\n\nLine two",
        token: "t",
        fetch,
      }),
    ).toEqual({ ok: true, id: "10500" });
    expect(fetch.calls[0]).toMatchObject({
      url: `${base}/issue/WEB-7/comment`,
      method: "POST",
      body: {
        body: {
          type: "doc",
          version: 1,
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Line one" }] },
            { type: "paragraph", content: [{ type: "text", text: "Line two" }] },
          ],
        },
      },
    });
  });

  it("returns Jira's error as data", async () => {
    const fetch = fakeFetch({ status: 403, body: { errorMessages: ["No permission"] } });
    expect(await createJiraIssueComment({ cloudId: "cloud-1", key: "WEB-7", body: "Hi", token: "t", fetch })).toEqual({
      ok: false,
      status: 403,
      error: "No permission",
    });
  });
});

describe("extractJiraCommentText", () => {
  it("handles plain strings and ADF documents", () => {
    expect(extractJiraCommentText("  Plain comment  ")).toBe("Plain comment");
    expect(extractJiraCommentText(null)).toBe("");
    expect(
      extractJiraCommentText({
        type: "doc",
        version: 1,
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Hello " },
              { type: "mention", attrs: { text: "@alice" } },
              { type: "hardBreak" },
              { type: "text", text: "next line" },
            ],
          },
          {
            type: "paragraph",
            content: [{ type: "inlineCard", attrs: { url: "https://example.com" } }],
          },
        ],
      }),
    ).toBe("Hello @alice\nnext line\nhttps://example.com");
  });
});
