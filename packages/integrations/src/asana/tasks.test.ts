import { describe, expect, it, vi } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket, TicketFile } from "../ticket.ts";
import {
  asanaTasks,
  asanaTaskUrl,
  getAsanaTask,
  parseAsanaTaskUrl,
  setAsanaTaskCompleted,
  type AsanaTasksOptions,
} from "./tasks.ts";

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
  links: {
    dashboard: "https://app.tellfix.app/i/1",
    screenshot: "https://api.tellfix.app/f/shot",
  },
};

const base: AsanaTasksOptions = { token: "as-token", workspaceId: "1001", projectId: "2001" };

function file(name: string): TicketFile {
  return { name, contentType: "image/png", load: async () => new Uint8Array([1, 2, 3]) };
}

const created = { status: 201, body: { data: { gid: "3001", resource_type: "task" } } };
const uploaded = (gid: string) => ({
  status: 200,
  body: { data: { gid, permanent_url: `https://app.asana.com/app/asana/-/get_asset?asset_id=${gid}` } },
});

type Body = { data: Record<string, unknown> };

describe("asanaTasks", () => {
  it("makes a task in the project with the report in Asana's rich text, and links it", async () => {
    const fetch = fakeFetch(created);
    const dest = asanaTasks({ ...base, fetch });
    const result = await dest.deliver(ticket);

    expect(dest.kind).toBe("asana");
    expect(result).toEqual({ ok: true, externalId: "3001", url: "https://app.asana.com/1/1001/task/3001" });
    const call = fetch.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://app.asana.com/api/1.0/tasks?opt_fields=gid");
    expect(call.headers.authorization).toBe("Bearer as-token");
    const data = (call.body as Body).data;
    expect(data).toMatchObject({ name: "Save does nothing <script>", projects: ["2001"] });
    const html = data.html_notes as string;
    expect(html.startsWith("<body>") && html.endsWith("</body>")).toBe(true);
    expect(html).toContain("Save does nothing &lt;script&gt;");
    expect(html).toContain('<a href="https://api.tellfix.app/f/shot">Screenshot</a>');
    expect(html).not.toMatch(/<(p|br|table|img src)\b/);
    expect(fetch.calls).toHaveLength(1);
  });

  it("falls back to plain notes when Asana won't take the rich text", async () => {
    const fetch = fakeFetch({ status: 400, body: { errors: [{ message: "XML is invalid" }] } }, created);
    const result = await asanaTasks({ ...base, fetch }).deliver(ticket);
    expect(result.ok).toBe(true);
    const data = (fetch.calls[1]!.body as Body).data;
    expect(data).not.toHaveProperty("html_notes");
    expect(data.notes).toContain("Save does nothing <script>");
  });

  it("puts a bug in the section, and a feature request in the feature section", async () => {
    const fetch = fakeFetch(created, { status: 200, body: { data: {} } }, created, { status: 200, body: { data: {} } });
    const dest = asanaTasks({ ...base, sectionId: "s-bugs", featureSectionId: "s-ideas", fetch });
    await dest.deliver(ticket);
    await dest.deliver({ ...ticket, kind: "feature" });
    expect(fetch.calls[1]).toMatchObject({
      method: "POST",
      url: "https://app.asana.com/api/1.0/sections/s-bugs/addTask",
      body: { data: { task: "3001" } },
    });
    expect(fetch.calls[3]!.url).toBe("https://app.asana.com/api/1.0/sections/s-ideas/addTask");
  });

  it("still files the task when the section won't take it", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = fakeFetch(created, { status: 404, body: { errors: [{ message: "section: Unknown object" }] } });
    expect(await asanaTasks({ ...base, sectionId: "gone", fetch }).deliver(ticket)).toMatchObject({
      ok: true,
      externalId: "3001",
    });
    error.mockRestore();
  });

  it("uploads the files to the task, then shows the screenshot inline and links Asana's copies", async () => {
    const fetch = fakeFetch(created, uploaded("4001"), uploaded("4002"), {
      status: 200,
      body: { data: { gid: "3001" } },
    });
    const result = await asanaTasks({ ...base, fetch }).deliver({
      ...ticket,
      links: { ...ticket.links, video: "https://api.tellfix.app/f/video" },
      files: { screenshot: file("shot.png"), video: file("rec.webm") },
    });
    expect(result.ok).toBe(true);
    const [, shot, video, update] = fetch.calls;
    expect(shot!.url).toBe("https://app.asana.com/api/1.0/attachments?opt_fields=gid,permanent_url");
    const form = shot!.body as FormData;
    expect(form.get("parent")).toBe("3001");
    expect((form.get("file") as File).name).toBe("shot.png");
    expect(((video!.body as FormData).get("file") as File).name).toBe("rec.webm");
    expect(update).toMatchObject({ method: "PUT", url: "https://app.asana.com/api/1.0/tasks/3001?opt_fields=gid" });
    const html = (update!.body as Body).data.html_notes as string;
    expect(html).toContain('<img data-asana-gid="4001"/>');
    expect(html).toContain("asset_id=4002");
    expect(html).not.toContain("https://api.tellfix.app/f/shot");
    expect(html).not.toContain("https://api.tellfix.app/f/video");
  });

  it("links the image instead when Asana won't show it inline", async () => {
    const fetch = fakeFetch(
      created,
      uploaded("4001"),
      { status: 400, body: { errors: [{ message: "img" }] } },
      { status: 200, body: { data: {} } },
    );
    await asanaTasks({ ...base, fetch }).deliver({ ...ticket, files: { screenshot: file("shot.png") } });
    const retry = (fetch.calls[3]!.body as Body).data.html_notes as string;
    expect(retry).not.toContain("<img");
    expect(retry).toContain("asset_id=4001");
  });

  it("keeps the public link for a file that won't upload", async () => {
    const fetch = fakeFetch(created, { status: 500, body: { errors: [{ message: "Server Error" }] } });
    const result = await asanaTasks({ ...base, fetch }).deliver({ ...ticket, files: { screenshot: file("shot.png") } });
    expect(result.ok).toBe(true);
    expect(fetch.calls).toHaveLength(2);
  });

  it("reports Asana's error and status, and never throws", async () => {
    const fetch = fakeFetch({ status: 401, body: { errors: [{ message: "Not Authorized" }] } });
    expect(await asanaTasks({ ...base, fetch }).deliver(ticket)).toEqual({
      ok: false,
      status: 401,
      error: "Asana rejected the token (Not Authorized)",
    });
    const broken = fakeFetch(new Error("socket hang up"));
    expect(await asanaTasks({ ...base, fetch: broken }).deliver(ticket)).toMatchObject({
      ok: false,
      error: "socket hang up",
    });
  });
});

describe("Asana task links", () => {
  it("links a task in its workspace, and reads its gid back", () => {
    const url = asanaTaskUrl("1001", "3001");
    expect(url).toBe("https://app.asana.com/1/1001/task/3001");
    expect(parseAsanaTaskUrl(url)).toBe("3001");
    expect(parseAsanaTaskUrl(asanaTaskUrl("1001", "3001", "http://localhost:8795"))).toBe("3001");
    expect(parseAsanaTaskUrl("https://app.asana.com/1/1001/project/2001")).toBeNull();
  });
});

describe("Asana task status", () => {
  const ref = { taskId: "3001", token: "t" };

  it("reads whether the task is completed", async () => {
    const fetch = fakeFetch({ status: 200, body: { data: { gid: "3001", completed: true } } });
    expect(await getAsanaTask({ ...ref, fetch })).toEqual({ ok: true, completed: true });
    expect(fetch.calls[0]!.url).toBe("https://app.asana.com/api/1.0/tasks/3001?opt_fields=completed");
    const gone = fakeFetch({ status: 404, body: { errors: [{ message: "task: Unknown object: 3001" }] } });
    expect(await getAsanaTask({ ...ref, fetch: gone })).toMatchObject({ ok: false, status: 404 });
  });

  it("marks the task complete or incomplete", async () => {
    const fetch = fakeFetch({ status: 200, body: { data: { gid: "3001", completed: false } } });
    expect(await setAsanaTaskCompleted({ ...ref, fetch }, false)).toEqual({ ok: true });
    expect(fetch.calls[0]).toMatchObject({ method: "PUT", body: { data: { completed: false } } });
    const revoked = fakeFetch({ status: 401, body: { errors: [{ message: "Not Authorized" }] } });
    expect(await setAsanaTaskCompleted({ ...ref, fetch: revoked }, true)).toMatchObject({ ok: false, status: 401 });
  });
});
