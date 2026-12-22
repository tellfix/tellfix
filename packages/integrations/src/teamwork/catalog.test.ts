import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { teamwork } from "./catalog.ts";

const apiBase = "https://acme.teamwork.com";

describe("teamwork catalog", () => {
  it("lists the active projects by name, page by page", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: {
          projects: [
            { id: 2, name: "Website", status: "active" },
            { id: 3, name: "Old", status: "inactive" },
          ],
          meta: { page: { pageOffset: 0, pageSize: 500, hasMore: true } },
        },
      },
      {
        status: 200,
        body: {
          projects: [{ id: 1, name: "App", status: "active" }],
          meta: { page: { pageOffset: 1, pageSize: 500, hasMore: false } },
        },
      },
    );
    expect(await teamwork({ token: "t", apiBase, fetch }).projects()).toEqual([
      { id: "1", name: "App" },
      { id: "2", name: "Website" },
    ]);
    expect(fetch.calls.map((c) => c.url)).toEqual([
      `${apiBase}/projects/api/v3/projects.json?orderBy=name&page=1&pageSize=500`,
      `${apiBase}/projects/api/v3/projects.json?orderBy=name&page=2&pageSize=500`,
    ]);
  });
  it("lists a project's open task lists in order", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        tasklists: [
          { id: 10, name: "Bugs", status: "new" },
          { id: 11, name: "Done", status: "completed" },
          { id: 12, name: "Ideas", status: "reopened" },
        ],
        meta: { page: { hasMore: false } },
      },
    });
    expect(await teamwork({ token: "t", apiBase, fetch }).tasklists("5")).toEqual([
      { id: "10", name: "Bugs" },
      { id: "12", name: "Ideas" },
    ]);
    expect(fetch.calls[0]!.url).toBe(`${apiBase}/projects/api/v3/projects/5/tasklists.json?page=1&pageSize=500`);
  });
  it("pages through recent completions and reopenings, excluding new, stale and invalid tasks", async () => {
    const since = new Date("2026-12-17T15:00:00.123Z");
    const dateUpdated = "2026-12-18T10:00:00Z";
    const fetch = fakeFetch(
      {
        status: 200,
        body: {
          tasks: [
            { id: 1, status: "completed", dateUpdated },
            { id: 2, status: "new", dateUpdated },
            { id: 3, status: "completed", dateUpdated: "2026-12-15T00:00:00Z" },
            { id: 4, status: "deleted", dateUpdated },
            { id: 5, status: "completed", dateUpdated: "unknown" },
            { id: "../6", status: "completed", dateUpdated },
          ],
          meta: { page: { hasMore: true } },
        },
      },
      { status: 200, body: { tasks: [{ id: 7, status: "reopened", updatedAt: dateUpdated }] } },
    );
    expect(await teamwork({ token: "t", apiBase, fetch }).changedTasks("5", since)).toEqual([
      { id: "1", done: true, updatedAt: Date.parse(dateUpdated) },
      { id: "7", done: false, updatedAt: Date.parse(dateUpdated) },
    ]);
    expect(fetch.calls).toHaveLength(2);
    for (const [i, call] of fetch.calls.entries()) {
      const url = new URL(call.url);
      expect(url.pathname).toBe("/projects/api/v3/projects/5/tasks.json");
      expect(url.searchParams.get("updatedAfter")).toBe("2026-12-17T15:00:00Z");
      expect(url.searchParams.get("includeCompletedTasks")).toBe("true");
      expect(url.searchParams.get("showCompletedLists")).toBe("true");
      expect(url.searchParams.get("page")).toBe(String(i + 1));
    }
  });
  it("makes a signed version 2 JSON webhook on the project", async () => {
    const fetch = fakeFetch({ status: 200, body: { id: "123", STATUS: "OK" } });
    expect(
      await teamwork({ token: "t", apiBase, fetch }).addWebhook(
        "5",
        "TASK.COMPLETED",
        "https://api.tellfix.app/webhooks/teamwork/c/p/k",
        "sig",
      ),
    ).toEqual({ id: "123" });
    expect(fetch.calls[0]).toMatchObject({
      method: "POST",
      url: `${apiBase}/projects/5/webhooks`,
      body: {
        webhook: {
          event: "TASK.COMPLETED",
          url: "https://api.tellfix.app/webhooks/teamwork/c/p/k",
          version: "2",
          contentType: "application/json",
          token: "sig",
        },
      },
    });
  });
  it("throws when Teamwork won't make a webhook (a plan without them)", async () => {
    const fetch = fakeFetch({ status: 403, body: { MESSAGE: "Webhooks are not available on your plan" } });
    await expect(
      teamwork({ token: "t", apiBase, fetch }).addWebhook("5", "TASK.COMPLETED", "https://x", "s"),
    ).rejects.toMatchObject({
      status: 403,
      message: "Webhooks are not available on your plan",
    });
  });
  it("reads a webhook's state, resumes one, and deletes", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: { webhook: { id: "34", event: "TASK.COMPLETED", status: "INACTIVE", url: "https://x" }, STATUS: "OK" },
      },
      { status: 404, body: { MESSAGE: "Not found" } },
      { status: 200, body: { STATUS: "OK" } },
      { status: 200, body: { STATUS: "OK" } },
      { status: 404, body: { MESSAGE: "Not found" } },
    );
    const catalog = teamwork({ token: "t", apiBase, fetch });
    expect(await catalog.webhook("34")).toEqual({ id: "34", event: "TASK.COMPLETED", active: false });
    expect(await catalog.webhook("35")).toBeNull();
    await catalog.resumeWebhook("34");
    expect(fetch.calls[2]).toMatchObject({ method: "PUT", url: `${apiBase}/webhooks/34/resume.json` });
    expect(await catalog.deleteWebhook("34")).toBe(true);
    expect(await catalog.deleteWebhook("34")).toBe(false);
    expect(fetch.calls[3]).toMatchObject({ method: "DELETE", url: `${apiBase}/webhooks/34.json` });
  });
});
