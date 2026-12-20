import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket, TicketFile } from "../ticket.ts";
import {
  basecampTodos,
  basecampTodoUrl,
  getBasecampTodo,
  parseBasecampTodoUrl,
  setBasecampTodoCompleted,
  type BasecampTodosOptions,
} from "./todos.ts";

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

const base: BasecampTodosOptions = { token: "bc-token", accountId: "999", projectId: "20", todolistId: "22" };

function file(name: string): TicketFile {
  return { name, contentType: "image/png", load: async () => new Uint8Array([1, 2, 3]) };
}

const created = {
  status: 201,
  body: { id: 3001, content: "x", completed: false, app_url: "https://3.basecamp.com/999/buckets/20/todos/3001" },
};
const attachment = { status: 201, body: { id: 1, attachable_sgid: "BAh7sgid", filename: "screenshot.png" } };

type Todo = { content: string; description: string };

afterEach(() => vi.restoreAllMocks());

describe("basecampTodos", () => {
  it("makes a to-do in the list with the report as its description, and links it", async () => {
    const fetch = fakeFetch(created);
    const dest = basecampTodos({ ...base, fetch });
    const result = await dest.deliver(ticket);

    expect(dest.kind).toBe("basecamp");
    expect(result).toEqual({ ok: true, externalId: "3001", url: "https://3.basecamp.com/999/buckets/20/todos/3001" });
    const call = fetch.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://3.basecampapi.com/999/todolists/22/todos.json");
    const body = call.body as Todo;
    expect(body.content).toBe("Save does nothing <script>");
    expect(body.description).toContain("Save does nothing &lt;script&gt;");
    expect(body.description).toContain('<a href="https://api.tellfix.app/f/shot">View the screenshot</a>');
    expect(fetch.calls).toHaveLength(1);
  });

  it("uploads the screenshot first and puts it in the description with its sgid", async () => {
    const fetch = fakeFetch(attachment, created);
    const result = await basecampTodos({ ...base, fetch }).deliver({
      ...ticket,
      files: { screenshot: file("screenshot.png") },
    });
    expect(result.ok).toBe(true);
    expect(fetch.calls[0]).toMatchObject({
      method: "POST",
      url: "https://3.basecampapi.com/999/attachments.json?name=screenshot.png",
    });
    expect(fetch.calls[0]!.headers["content-type"]).toBe("image/png");
    const description = (fetch.calls[1]!.body as Todo).description;
    expect(description).toContain('<bc-attachment sgid="BAh7sgid" caption="Screenshot"></bc-attachment>');
    expect(description).not.toContain("/f/shot");
  });

  it("uploads the crop, not the screenshot, when there is one", async () => {
    const fetch = fakeFetch(attachment, created);
    await basecampTodos({ ...base, fetch }).deliver({
      ...ticket,
      links: { ...ticket.links, crop: "https://api.tellfix.app/f/crop" },
      files: { screenshot: file("screenshot.png"), crop: file("crop.png") },
    });
    expect(fetch.calls[0]!.url).toBe("https://3.basecampapi.com/999/attachments.json?name=crop.png");
    expect((fetch.calls[1]!.body as Todo).description).toContain('caption="Highlighted region"');
  });

  it("links the screenshot when it won't upload", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = fakeFetch({ status: 507, body: null }, created);
    const result = await basecampTodos({ ...base, fetch }).deliver({
      ...ticket,
      files: { screenshot: file("screenshot.png") },
    });
    expect(result.ok).toBe(true);
    expect((fetch.calls[1]!.body as Todo).description).toContain(
      '<a href="https://api.tellfix.app/f/shot">View the screenshot</a>',
    );
  });

  it("files the to-do with the link when Basecamp won't take the attachment in it", async () => {
    const fetch = fakeFetch(attachment, { status: 422, body: { error: "Attachment not ready" } }, created);
    const result = await basecampTodos({ ...base, fetch }).deliver({
      ...ticket,
      files: { screenshot: file("screenshot.png") },
    });
    expect(result.ok).toBe(true);
    expect((fetch.calls[2]!.body as Todo).description).not.toContain("bc-attachment");
    expect((fetch.calls[2]!.body as Todo).description).toContain("/f/shot");
  });

  it("puts a feature request in the feature list", async () => {
    const fetch = fakeFetch(created);
    await basecampTodos({ ...base, featureTodolistId: "23", fetch }).deliver({ ...ticket, kind: "feature" });
    expect(fetch.calls[0]!.url).toBe("https://3.basecampapi.com/999/todolists/23/todos.json");
  });

  it("returns Basecamp's status and message on failure", async () => {
    const fetch = fakeFetch({ status: 401, body: { error: "OAuth token expired (old age)" } });
    expect(await basecampTodos({ ...base, fetch }).deliver(ticket)).toEqual({
      ok: false,
      status: 401,
      error: "Basecamp rejected the token (OAuth token expired (old age))",
    });
  });

  it("returns network errors as data", async () => {
    const fetch = fakeFetch(new Error("ECONNRESET"));
    expect(await basecampTodos({ ...base, fetch }).deliver(ticket)).toEqual({
      ok: false,
      error: "Basecamp could not be reached: ECONNRESET",
    });
  });
});

describe("to-do links", () => {
  it("makes and reads the link a to-do is opened at", () => {
    const url = basecampTodoUrl("999", "20", "3001");
    expect(url).toBe("https://3.basecamp.com/999/buckets/20/todos/3001");
    expect(parseBasecampTodoUrl(url)).toEqual({ accountId: "999", projectId: "20", todoId: "3001" });
    expect(parseBasecampTodoUrl(basecampTodoUrl("1", "2", "3", "http://localhost:8805"))).toEqual({
      accountId: "1",
      projectId: "2",
      todoId: "3",
    });
    expect(parseBasecampTodoUrl("https://3.basecamp.com/999/buckets/20/messages/3001")).toBeNull();
  });
});

describe("to-do completion", () => {
  const ref = { token: "bc-token", accountId: "999", todoId: "3001" };

  it("reads whether the to-do is completed", async () => {
    const fetch = fakeFetch({ status: 200, body: { id: 3001, status: "active", completed: true } });
    expect(await getBasecampTodo({ ...ref, fetch })).toEqual({ ok: true, completed: true });
    expect(fetch.calls[0]!.url).toBe("https://3.basecampapi.com/999/todos/3001.json");
  });

  it("treats a trashed to-do as one it can't read", async () => {
    const fetch = fakeFetch({ status: 200, body: { id: 3001, status: "trashed", completed: false } });
    expect(await getBasecampTodo({ ...ref, fetch })).toMatchObject({ ok: false, status: 404 });
  });

  it("completes with a POST and uncompletes with a DELETE of its completion", async () => {
    const fetch = fakeFetch({ status: 204 }, { status: 204 }, { status: 403, body: null });
    expect(await setBasecampTodoCompleted({ ...ref, fetch }, true)).toEqual({ ok: true });
    expect(await setBasecampTodoCompleted({ ...ref, fetch }, false)).toEqual({ ok: true });
    expect(fetch.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST https://3.basecampapi.com/999/todos/3001/completion.json",
      "DELETE https://3.basecampapi.com/999/todos/3001/completion.json",
    ]);
    expect(await setBasecampTodoCompleted({ ...ref, fetch }, true)).toMatchObject({ ok: false, status: 403 });
  });
});
