import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket, TicketFile } from "../ticket.ts";
import {
  getTeamworkTask,
  setTeamworkTaskDone,
  teamworkTaskIdOf,
  teamworkTaskUrl,
  teamworkTasks,
  type TeamworkTasksOptions,
} from "./tasks.ts";

const apiBase = "https://acme.teamwork.com";
const ticket: Ticket = {
  id: "iss_1",
  createdAt: "2026-10-11T09:30:00.000Z",
  text: "Save does nothing <script>",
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
};
const base: TeamworkTasksOptions = { token: "tw-token", apiBase, tasklistId: "10" };
const created = { status: 201, body: { task: { id: 501, name: "x" } } };
const presigned = {
  status: 200,
  body: { ref: "tf_abc", url: "https://tw-bucket.s3.amazonaws.com/tf_abc?X-Amz-Expires=600" },
};

function file(name: string): TicketFile {
  return { name, contentType: "image/png", load: async () => new Uint8Array([1, 2, 3]) };
}

afterEach(() => vi.restoreAllMocks());

describe("teamworkTasks", () => {
  it("makes a task in the list with the report as an HTML description, and links the task's page", async () => {
    const fetch = fakeFetch(created);
    const dest = teamworkTasks({ ...base, fetch });
    const result = await dest.deliver(ticket);
    expect(dest.kind).toBe("teamwork");
    expect(result).toEqual({ ok: true, externalId: "501", url: "https://acme.teamwork.com/app/tasks/501" });
    const create = fetch.calls[0]!;
    expect(create).toMatchObject({ method: "POST", url: `${apiBase}/projects/api/v3/tasklists/10/tasks.json` });
    const task = (create.body as { task: { name: string; description: string; descriptionContentType: string } }).task;
    expect(task.name).toBe("Save does nothing <script>");
    expect(task.descriptionContentType).toBe("HTML");
    expect(task.description).toContain("Save does nothing &lt;script&gt;");
    expect(task.description).toContain(
      '<a href="https://api.tellfix.app/f/shot" rel="noopener noreferrer">View the screenshot</a>',
    );
    // No file to hand: the link is what the task has.
    expect(fetch.calls).toHaveLength(1);
  });

  it("files feature requests in their own list", async () => {
    const fetch = fakeFetch(created);
    await teamworkTasks({ ...base, featureTasklistId: "11", fetch }).deliver({ ...ticket, kind: "feature" });
    expect(fetch.calls[0]!.url).toBe(`${apiBase}/projects/api/v3/tasklists/11/tasks.json`);
  });

  it("uploads the screenshot to a presigned URL and attaches its reference to the task", async () => {
    const fetch = fakeFetch(
      created,
      presigned,
      { status: 200 },
      { status: 201, body: { affectedTaskIds: "501", assignedFileIds: ["9"], STATUS: "OK" } },
    );
    const result = await teamworkTasks({ ...base, fetch }).deliver({
      ...ticket,
      files: { screenshot: file("screenshot one.png") },
    });
    expect(result.ok).toBe(true);
    expect(fetch.calls[1]!.url).toBe(
      `${apiBase}/projects/api/v1/pendingfiles/presignedurl.json?fileName=screenshot+one.png&fileSize=3`,
    );
    const put = fetch.calls[2]!;
    expect(put).toMatchObject({ method: "PUT", url: "https://tw-bucket.s3.amazonaws.com/tf_abc?X-Amz-Expires=600" });
    expect(put.headers["x-amz-acl"]).toBe("public-read");
    expect(put.headers.authorization).toBeUndefined();
    expect(put.body).toEqual(new Uint8Array([1, 2, 3]));
    expect(fetch.calls[3]).toMatchObject({
      method: "POST",
      url: `${apiBase}/tasks/501/files.json`,
      body: {
        task: {
          pendingFileAttachments: "tf_abc",
          pendingFileAttachmentsCategoryIds: "0",
          updateFiles: true,
          removeOtherFiles: false,
        },
      },
    });
  });

  it("still delivers, the description's link the fallback, when the upload fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = fakeFetch(created, presigned, { status: 403 });
    expect(
      await teamworkTasks({ ...base, fetch }).deliver({ ...ticket, files: { screenshot: file("s.png") } }),
    ).toMatchObject({ ok: true, externalId: "501" });
    const plain = fakeFetch(created, { status: 200, body: { ref: "tf_x", url: "http://evil.example/up" } });
    expect(
      await teamworkTasks({ ...base, fetch: plain }).deliver({ ...ticket, files: { screenshot: file("s.png") } }),
    ).toMatchObject({ ok: true });
    expect(plain.calls).toHaveLength(2);
  });

  it("answers Teamwork's refusal", async () => {
    const fetch = fakeFetch({ status: 404, body: { errors: [{ title: "Not found", detail: "Task list not found" }] } });
    expect(await teamworkTasks({ ...base, fetch }).deliver(ticket)).toEqual({
      ok: false,
      status: 404,
      error: "Task list not found",
    });
  });
});

describe("task links", () => {
  it("turns a task page back into its id, only on the site's own origin", () => {
    expect(teamworkTaskUrl(apiBase, "501")).toBe("https://acme.teamwork.com/app/tasks/501");
    expect(teamworkTaskIdOf("https://acme.teamwork.com/app/tasks/501", apiBase)).toBe("501");
    expect(teamworkTaskIdOf("https://acme.teamwork.com/#/tasks/501", apiBase)).toBe("501");
    expect(teamworkTaskIdOf("https://other.teamwork.com/app/tasks/501", apiBase)).toBeUndefined();
    expect(teamworkTaskIdOf("https://acme.teamwork.com/app/projects/501", apiBase)).toBeUndefined();
    expect(teamworkTaskIdOf("nonsense", apiBase)).toBeUndefined();
  });
});

describe("task status", () => {
  const ref = { token: "t", apiBase };
  it("reads a task as done when it is completed", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { task: { id: 501, status: "completed", completedAt: "2026-12-16T10:00:00Z" } } },
      { status: 200, body: { task: { id: 501, status: "reopened", completedAt: null } } },
      { status: 200, body: { task: { id: 501, status: "deleted" } } },
      { status: 404, body: { errors: [{ detail: "Not found" }] } },
    );
    expect(await getTeamworkTask({ ...ref, fetch }, "501")).toEqual({
      ok: true,
      task: { id: "501", done: true, completedAt: Date.parse("2026-12-16T10:00:00Z") },
    });
    expect(await getTeamworkTask({ ...ref, fetch }, "501")).toEqual({ ok: true, task: { id: "501", done: false } });
    expect(await getTeamworkTask({ ...ref, fetch }, "501")).toMatchObject({ ok: false, status: 404 });
    expect(await getTeamworkTask({ ...ref, fetch }, "501")).toMatchObject({ ok: false, status: 404 });
    expect(fetch.calls[0]!.url).toBe(`${apiBase}/projects/api/v3/tasks/501.json`);
  });
  it("completes or reopens a task without firing webhooks, and leaves one already there", async () => {
    const fetch = fakeFetch({ status: 200, body: { STATUS: "OK" } }, { status: 200, body: { STATUS: "OK" } });
    expect(await setTeamworkTaskDone({ ...ref, fetch }, { id: "501", done: false }, true)).toEqual({ ok: true });
    expect(await setTeamworkTaskDone({ ...ref, fetch }, { id: "501", done: true }, false)).toEqual({ ok: true });
    expect(await setTeamworkTaskDone({ ...ref, fetch }, { id: "501", done: true }, true)).toEqual({ ok: true });
    expect(fetch.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `PUT ${apiBase}/tasks/501/complete.json?fireWebhook=false`,
      `PUT ${apiBase}/tasks/501/uncomplete.json?fireWebhook=false`,
    ]);
  });
  it("answers a 401 with its status", async () => {
    const fetch = fakeFetch({ status: 401, body: { MESSAGE: "Invalid token" } });
    expect(await setTeamworkTaskDone({ ...ref, fetch }, { id: "501", done: false }, true)).toMatchObject({
      ok: false,
      status: 401,
    });
  });
});
