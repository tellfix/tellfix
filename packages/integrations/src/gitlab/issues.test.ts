import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { renderTicket, type Ticket, type TicketFile } from "../ticket.ts";
import {
  getGitlabIssueState,
  gitlabIssues,
  gitlabIssueKey,
  multipart,
  parseGitlabIssueKey,
  setGitlabIssueState,
} from "./issues.ts";

const ticket: Ticket = {
  id: "iss_1",
  createdAt: "2026-10-11T09:30:00.000Z",
  text: "Save does nothing",
  metadata: {
    url: "https://app.example.com/",
    title: "Example",
    viewport: { width: 800, height: 600 },
    devicePixelRatio: 1,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: ["TypeError: x is undefined"],
  },
  links: { dashboard: "https://app.tellfix.app/i/1", screenshot: "https://files.tellfix.app/s.png" },
};

const created = { status: 201, body: { iid: 12, web_url: "https://gitlab.com/acme/web/-/issues/12", state: "opened" } };

function file(name: string, bytes = new Uint8Array([1, 2, 3])): TicketFile {
  return { name, contentType: "image/png", load: async () => bytes };
}

const text = (body: unknown) => new TextDecoder().decode(body as Uint8Array);

describe("gitlabIssues", () => {
  it("files the shared Markdown with the bug labels, comma separated", async () => {
    const fetch = fakeFetch(created);
    const dest = gitlabIssues({
      projectId: 7,
      token: "t",
      labels: ["bug", "tellfix"],
      featureLabels: ["feature"],
      fetch,
    });
    expect(await dest.deliver(ticket)).toEqual({ ok: true, externalId: "gitlab.com:7:12", url: created.body.web_url });
    const [call] = fetch.calls;
    expect(call).toMatchObject({ url: "https://gitlab.com/api/v4/projects/7/issues", method: "POST" });
    expect(call?.body).toEqual({
      title: "Save does nothing",
      description: renderTicket(ticket).body,
      labels: "bug,tellfix",
    });
  });

  it("files a feature request with its own labels, and confidential when asked", async () => {
    const fetch = fakeFetch(created);
    const dest = gitlabIssues({
      projectId: 7,
      token: "t",
      labels: ["bug"],
      featureLabels: ["feature"],
      confidential: true,
      fetch,
    });
    await dest.deliver({ ...ticket, kind: "feature" });
    expect(fetch.calls[0]?.body).toMatchObject({ labels: "feature", confidential: true });
  });

  it("uploads the screenshot and crop to the project, and shows those copies instead of the public links", async () => {
    const fetch = fakeFetch(
      {
        status: 201,
        body: { url: "/uploads/aaa/screenshot.png", markdown: "![screenshot](/uploads/aaa/screenshot.png)" },
      },
      { status: 201, body: { url: "/uploads/bbb/crop.png", markdown: "![crop](/uploads/bbb/crop.png)" } },
      created,
    );
    const dest = gitlabIssues({ projectId: 7, token: "t", baseUrl: "https://git.acme.com", fetch });
    await dest.deliver({
      ...ticket,
      links: { ...ticket.links, crop: "https://files.tellfix.app/c.png" },
      files: { screenshot: file("screenshot.png"), crop: file("crop.png") },
    });
    const [shot, crop, create] = fetch.calls;
    expect(shot).toMatchObject({ url: "https://git.acme.com/api/v4/projects/7/uploads", method: "POST" });
    expect(shot?.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
    expect(text(shot?.body)).toContain('Content-Disposition: form-data; name="file"; filename="screenshot.png"');
    expect(text(crop?.body)).toContain('filename="crop.png"');
    const description = (create?.body as { description: string } | undefined)?.description;
    expect(description).toContain("![Highlighted region](/uploads/bbb/crop.png)");
    expect(description).toContain("[Full screenshot](/uploads/aaa/screenshot.png)");
    expect(description).not.toContain("files.tellfix.app");
  });

  it("falls back to the public link when an upload fails", async () => {
    const fetch = fakeFetch({ status: 413, body: { message: "413 Request Entity Too Large" } }, created);
    const dest = gitlabIssues({ projectId: 7, token: "t", fetch });
    const result = await dest.deliver({ ...ticket, files: { screenshot: file("screenshot.png") } });
    expect(result.ok).toBe(true);
    expect((fetch.calls[1]?.body as { description: string } | undefined)?.description).toContain(
      "https://files.tellfix.app/s.png",
    );
  });

  it("answers GitLab's status and reason when it refuses the issue", async () => {
    const fetch = fakeFetch({ status: 403, body: { message: "403 Forbidden" } });
    expect(await gitlabIssues({ projectId: 7, token: "t", fetch }).deliver(ticket)).toEqual({
      ok: false,
      status: 403,
      error: "403 Forbidden",
    });
  });

  it("keeps the status of a token that can't be had", async () => {
    const { GitlabApiError } = await import("./client.ts");
    const dest = gitlabIssues({
      projectId: 7,
      token: () => {
        throw new GitlabApiError(401, "The provided authorization grant is invalid");
      },
    });
    expect(await dest.deliver(ticket)).toMatchObject({ ok: false, status: 401 });
  });
});

describe("multipart", () => {
  it("frames the bytes with one boundary, and keeps quotes out of the file name", () => {
    const { body, contentType } = multipart('a"b\r\n.png', "image/png", new Uint8Array([65, 66]));
    const boundary = contentType.split("boundary=")[1]!;
    const s = text(body);
    expect(s.startsWith(`--${boundary}\r\n`)).toBe(true);
    expect(s.endsWith(`\r\n--${boundary}--\r\n`)).toBe(true);
    expect(s).toContain('filename="a_b__.png"');
    expect(s).toContain("\r\n\r\nAB\r\n");
  });
});

describe("gitlab issue keys", () => {
  it("keeps the server, project id and number, and reads them back", () => {
    const key = gitlabIssueKey("https://git.acme.com:8443/gl", 7, 12);
    expect(key).toBe("git.acme.com:8443:7:12");
    expect(parseGitlabIssueKey(key)).toEqual({ host: "git.acme.com:8443", project: 7, iid: 12 });
  });

  it("refuses anything else", () => {
    expect(parseGitlabIssueKey("12")).toBeNull();
    expect(parseGitlabIssueKey("gitlab.com:acme/web:12")).toBeNull();
  });
});

describe("issue state", () => {
  it("reads whether an issue is open or closed", async () => {
    const fetch = fakeFetch({ status: 200, body: { iid: 12, state: "closed" } });
    expect(await getGitlabIssueState({ project: "acme/web", iid: 12, token: "t", fetch })).toBe("closed");
    expect(fetch.calls[0]?.url).toBe("https://gitlab.com/api/v4/projects/acme%2Fweb/issues/12");
  });

  it("closes and reopens with a state event", async () => {
    const fetch = fakeFetch({ status: 200, body: {} }, { status: 200, body: {} });
    await setGitlabIssueState({ project: 7, iid: 12, token: "t", state: "closed", fetch });
    await setGitlabIssueState({ project: 7, iid: 12, token: "t", state: "opened", fetch });
    expect(fetch.calls.map((c) => [c.method, c.body])).toEqual([
      ["PUT", { state_event: "close" }],
      ["PUT", { state_event: "reopen" }],
    ]);
  });
});
