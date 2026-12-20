import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { basecamp } from "./catalog.ts";
import { basecampTodoEvent } from "./webhook.ts";

const opts = { token: "bc-token", accountId: "999" };
const dock = (todoset: { id: number; enabled: boolean } | null) => [
  { id: 1, title: "Message Board", name: "message_board", enabled: true },
  ...(todoset ? [{ id: todoset.id, title: "To-dos", name: "todoset", enabled: todoset.enabled }] : []),
];

describe("basecamp catalog", () => {
  it("lists active projects with a To-dos tool, by name", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: [
        { id: 20, name: "Website", status: "active", dock: dock({ id: 21, enabled: true }) },
        { id: 30, name: "Docs only", status: "active", dock: dock({ id: 31, enabled: false }) },
        { id: 40, name: "App", status: "active", dock: dock({ id: 41, enabled: true }) },
        { id: 50, name: "No tools", status: "active", dock: dock(null) },
      ],
    });
    expect(await basecamp({ ...opts, fetch }).projects()).toEqual([
      { id: "40", name: "App" },
      { id: "20", name: "Website" },
    ]);
    expect(fetch.calls[0]!.url).toBe("https://3.basecampapi.com/999/projects.json");
  });

  it("lists a project's to-do lists through its to-do set", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { id: 20, name: "Website", status: "active", dock: dock({ id: 21, enabled: true }) } },
      {
        status: 200,
        body: [
          { id: 22, title: "Bugs", name: "Bugs" },
          { id: 23, title: "Ideas", name: "Ideas" },
        ],
      },
    );
    expect(await basecamp({ ...opts, fetch }).todolists("20")).toEqual([
      { id: "22", name: "Bugs" },
      { id: "23", name: "Ideas" },
    ]);
    expect(fetch.calls.map((c) => c.url)).toEqual([
      "https://3.basecampapi.com/999/projects/20.json",
      "https://3.basecampapi.com/999/todosets/21/todolists.json",
    ]);
  });

  it("reads one to-do list on its own, only while it is active and the project's", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { id: 22, title: "Bugs", status: "active", bucket: { id: 20, type: "Project" } } },
      { status: 200, body: { id: 22, title: "Bugs", status: "active", bucket: { id: 30, type: "Project" } } },
      { status: 200, body: { id: 22, title: "Bugs", status: "trashed", bucket: { id: 20, type: "Project" } } },
      { status: 404, body: null },
    );
    const catalog = basecamp({ ...opts, fetch });
    expect(await catalog.todolist("20", "22")).toEqual({ id: "22", name: "Bugs" });
    expect(fetch.calls[0]!.url).toBe("https://3.basecampapi.com/999/todolists/22.json");
    expect(await catalog.todolist("20", "22")).toBeNull();
    expect(await catalog.todolist("20", "22")).toBeNull();
    expect(await catalog.todolist("20", "22")).toBeNull();
  });

  it("has no to-do lists for a project without a To-dos tool", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { id: 20, name: "Website", status: "active", dock: dock({ id: 21, enabled: false }) },
    });
    expect(await basecamp({ ...opts, fetch }).todolists("20")).toEqual([]);
  });

  it("throws Basecamp's status for a project out of reach", async () => {
    const fetch = fakeFetch({ status: 404, body: null });
    await expect(basecamp({ ...opts, fetch }).project("77")).rejects.toMatchObject({ status: 404 });
  });

  it("makes a project webhook for to-dos, reads and removes it", async () => {
    const fetch = fakeFetch(
      {
        status: 201,
        body: { id: 70, active: true, payload_url: "https://api.tellfix.app/webhooks/basecamp/c/p/k", types: ["Todo"] },
      },
      { status: 200, body: { id: 70, active: false, payload_url: "https://api.tellfix.app/webhooks/basecamp/c/p/k" } },
      { status: 404, body: null },
      { status: 204 },
      { status: 404, body: null },
    );
    const catalog = basecamp({ ...opts, fetch });
    expect(await catalog.addWebhook("20", "https://api.tellfix.app/webhooks/basecamp/c/p/k", ["Todo"])).toEqual({
      id: "70",
    });
    expect(fetch.calls[0]).toMatchObject({
      method: "POST",
      url: "https://3.basecampapi.com/999/buckets/20/webhooks.json",
      body: { payload_url: "https://api.tellfix.app/webhooks/basecamp/c/p/k", types: ["Todo"] },
    });
    expect(await catalog.webhook("70")).toEqual({
      id: "70",
      active: false,
      payloadUrl: "https://api.tellfix.app/webhooks/basecamp/c/p/k",
    });
    expect(await catalog.webhook("71")).toBeNull();
    expect(await catalog.deleteWebhook("70")).toBe(true);
    expect(fetch.calls[3]).toMatchObject({ method: "DELETE", url: "https://3.basecampapi.com/999/webhooks/70.json" });
    expect(await catalog.deleteWebhook("70")).toBe(false);
  });
});

describe("basecampTodoEvent", () => {
  const event = (kind: string, type = "Todo") => ({
    id: 9007199254741210,
    kind,
    details: {},
    created_at: "2026-12-16T10:00:00.000Z",
    recording: {
      id: 1069479848,
      status: "active",
      type,
      title: "Fix it",
      bucket: { id: 2085958504, name: "Website", type: "Project" },
    },
    creator: { id: 1, name: "Ada" },
  });

  it("reads the to-do and its project from a completed or uncompleted event", () => {
    expect(basecampTodoEvent(event("todo_completed"))).toEqual({ todoId: "1069479848", projectId: "2085958504" });
    expect(basecampTodoEvent(event("todo_uncompleted"))).toEqual({ todoId: "1069479848", projectId: "2085958504" });
  });

  it("ignores every other event", () => {
    expect(basecampTodoEvent(event("todo_created"))).toBeNull();
    expect(basecampTodoEvent(event("todo_completed", "Todolist"))).toBeNull();
    expect(basecampTodoEvent({ kind: "todo_completed" })).toBeNull();
    expect(basecampTodoEvent(null)).toBeNull();
  });
});
