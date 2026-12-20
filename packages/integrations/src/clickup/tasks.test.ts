import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket, TicketFile } from "../ticket.ts";
import {
  clickupTasks,
  clickupTaskUrl,
  getClickupTask,
  parseClickupTaskUrl,
  setClickupTaskStatus,
  type ClickupTasksOptions,
} from "./tasks.ts";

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
    consoleErrors: [],
  },
  links: {
    dashboard: "https://app.tellfix.app/i/1",
    crop: "https://api.tellfix.app/f/crop",
    screenshot: "https://api.tellfix.app/f/shot",
  },
};

const base: ClickupTasksOptions = { token: "cu-token", listId: "900100" };

function file(name: string): TicketFile {
  return { name, contentType: "image/png", load: async () => new Uint8Array([1, 2, 3]) };
}

const created = {
  status: 200,
  body: { id: "86abc", url: "https://app.clickup.com/t/86abc", status: { status: "to do" } },
};

type Body = Record<string, unknown>;

describe("clickupTasks", () => {
  it("makes a task in the list with a Markdown description, the status and tags, and links it", async () => {
    const fetch = fakeFetch(created);
    const dest = clickupTasks({ ...base, status: "triage", tags: ["tellfix", " ", "feedback ", "tellfix"], fetch });
    const result = await dest.deliver(ticket);

    expect(dest.kind).toBe("clickup");
    expect(result).toEqual({ ok: true, externalId: "86abc", url: "https://app.clickup.com/t/86abc" });
    const call = fetch.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://api.clickup.com/api/v2/list/900100/task");
    expect(call.headers.authorization).toBe("Bearer cu-token");
    const body = call.body as Body;
    expect(body).toMatchObject({ name: "Save does nothing", status: "triage", tags: ["tellfix", "feedback"] });
    // Markdown goes in markdown_content, never the plain-text description.
    expect(body.markdown_content).toContain("![Highlighted region](https://api.tellfix.app/f/crop)");
    expect(body).not.toHaveProperty("description");
    // No files: nothing to upload, nothing to rewrite.
    expect(fetch.calls).toHaveLength(1);
  });

  it("leaves the status and tags to ClickUp when none are set", async () => {
    const fetch = fakeFetch(created);
    await clickupTasks({ ...base, fetch }).deliver(ticket);
    expect(fetch.calls[0]!.body).not.toHaveProperty("status");
    expect(fetch.calls[0]!.body).not.toHaveProperty("tags");
  });

  it("uploads the files to the task and rewrites the description with ClickUp's copies", async () => {
    const fetch = fakeFetch(
      created,
      { status: 200, body: { id: "a1.png", url: "https://t.clickup-attachments.com/crop.png" } },
      { status: 200, body: { id: "a2.png", url: "https://t.clickup-attachments.com/shot.png" } },
      { status: 200, body: { id: "86abc" } },
    );
    const result = await clickupTasks({ ...base, fetch }).deliver({
      ...ticket,
      files: { crop: file("crop.png"), screenshot: file("screenshot.png") },
    });

    expect(result).toMatchObject({ ok: true, externalId: "86abc" });
    const [, crop, shot, update] = fetch.calls;
    expect(crop!.url).toBe("https://api.clickup.com/api/v2/task/86abc/attachment");
    expect(crop!.method).toBe("POST");
    const form = crop!.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect((form.get("attachment") as File).name).toBe("crop.png");
    // The form sets its own content type, with the boundary.
    expect(crop!.headers["content-type"]).toBeUndefined();
    expect(((shot!.body as FormData).get("attachment") as File).name).toBe("screenshot.png");

    expect(update!.method).toBe("PUT");
    expect(update!.url).toBe("https://api.clickup.com/api/v2/task/86abc");
    const markdown = (update!.body as Body).markdown_content as string;
    expect(markdown).toContain("https://t.clickup-attachments.com/crop.png");
    expect(markdown).toContain("https://t.clickup-attachments.com/shot.png");
    expect(markdown).not.toContain("https://api.tellfix.app/f/");
  });

  it("keeps a file's public link when its upload fails, and the task either way", async () => {
    const fetch = fakeFetch(
      created,
      { status: 500, body: { err: "upload failed" } },
      { status: 200, body: { url: "https://t.clickup-attachments.com/shot.png" } },
      new Error("network down"),
    );
    const result = await clickupTasks({ ...base, fetch }).deliver({
      ...ticket,
      files: { crop: file("crop.png"), screenshot: file("screenshot.png") },
    });
    expect(result).toMatchObject({ ok: true, externalId: "86abc" });
    const markdown = (fetch.calls[3]!.body as Body).markdown_content as string;
    expect(markdown).toContain("https://api.tellfix.app/f/crop");
    expect(markdown).toContain("https://t.clickup-attachments.com/shot.png");
  });

  it("returns ClickUp's error and status when the task isn't made", async () => {
    const fetch = fakeFetch({ status: 401, body: { err: "Token invalid", ECODE: "OAUTH_025" } });
    expect(await clickupTasks({ ...base, fetch }).deliver(ticket)).toEqual({
      ok: false,
      status: 401,
      error: "Token invalid (OAUTH_025)",
    });
  });

  it("returns an error, never throws, when the request fails or the answer is odd", async () => {
    expect(await clickupTasks({ ...base, fetch: fakeFetch(new Error("offline")) }).deliver(ticket)).toEqual({
      ok: false,
      error: "offline",
    });
    expect(await clickupTasks({ ...base, fetch: fakeFetch({ status: 200, body: {} }) }).deliver(ticket)).toMatchObject({
      ok: false,
      error: "ClickUp returned an unexpected task body",
    });
  });

  it("links tasks on another app URL, such as the local fake", async () => {
    const fetch = fakeFetch(created);
    const result = await clickupTasks({
      ...base,
      apiUrl: "http://localhost:8793",
      appUrl: "http://localhost:8793",
      fetch,
    }).deliver(ticket);
    expect(fetch.calls[0]!.url).toBe("http://localhost:8793/api/v2/list/900100/task");
    expect(result).toMatchObject({ url: "http://localhost:8793/t/86abc" });
  });
});

describe("task links", () => {
  it("round-trips a task id through its link", () => {
    expect(clickupTaskUrl("86abc")).toBe("https://app.clickup.com/t/86abc");
    expect(parseClickupTaskUrl(clickupTaskUrl("86abc"))).toBe("86abc");
    expect(parseClickupTaskUrl("http://localhost:8793/t/9hx")).toBe("9hx");
    expect(parseClickupTaskUrl("https://github.com/a/b/issues/1")).toBeNull();
    expect(parseClickupTaskUrl("https://app.clickup.com/t/86abc/extra")).toBeNull();
  });
});

describe("getClickupTask / setClickupTaskStatus", () => {
  const ref = { taskId: "86abc", token: "cu-token" };

  it("reads the task's status, whether it is done, and its list", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { id: "86abc", status: { status: "complete", type: "closed" }, list: { id: "900100" } } },
      { status: 200, body: { id: "86abc", status: { status: "in review", type: "custom" }, list: { id: 900200 } } },
    );
    expect(await getClickupTask({ ...ref, fetch })).toEqual({
      ok: true,
      task: { id: "86abc", status: "complete", done: true, listId: "900100" },
    });
    expect(await getClickupTask({ ...ref, fetch })).toEqual({
      ok: true,
      task: { id: "86abc", status: "in review", done: false, listId: "900200" },
    });
    expect(fetch.calls[0]!.url).toBe("https://api.clickup.com/api/v2/task/86abc");
  });

  it("passes ClickUp's status on failure", async () => {
    const fetch = fakeFetch({ status: 404, body: { err: "Task not found" } }, { status: 200, body: { id: "86abc" } });
    expect(await getClickupTask({ ...ref, fetch })).toEqual({ ok: false, status: 404, error: "Task not found" });
    expect(await getClickupTask({ ...ref, fetch })).toMatchObject({
      ok: false,
      error: "ClickUp returned an unexpected task body",
    });
  });

  it("moves a task to a status by name", async () => {
    const fetch = fakeFetch({ status: 200, body: {} }, { status: 401, body: { err: "Token invalid" } });
    expect(await setClickupTaskStatus({ ...ref, fetch }, "complete")).toEqual({ ok: true });
    expect(fetch.calls[0]!.method).toBe("PUT");
    expect(fetch.calls[0]!.body).toEqual({ status: "complete" });
    expect(await setClickupTaskStatus({ ...ref, fetch }, "complete")).toEqual({
      ok: false,
      status: 401,
      error: "Token invalid",
    });
  });
});
