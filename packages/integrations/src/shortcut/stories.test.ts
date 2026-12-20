import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket, TicketFile } from "../ticket.ts";
import {
  getShortcutStory,
  parseShortcutStoryUrl,
  setShortcutStoryState,
  shortcutStories,
  shortcutStoryUrl,
  type ShortcutStoriesOptions,
} from "./stories.ts";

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

const base: ShortcutStoriesOptions = { token: "sc-token", workspaceSlug: "acme", workflowStateId: 500000011 };

function file(name: string): TicketFile {
  return { name, contentType: "image/png", load: async () => new Uint8Array([1, 2, 3]) };
}

const created = { status: 201, body: { id: 42, app_url: "https://app.shortcut.com/acme/story/42/save-does-nothing" } };

type Body = Record<string, unknown>;

describe("shortcutStories", () => {
  it("makes a bug story in the chosen state, with labels and team, and links it", async () => {
    const fetch = fakeFetch(created);
    const dest = shortcutStories({ ...base, groupId: "g-1", labels: ["tellfix", " ", "feedback "], fetch });
    const result = await dest.deliver(ticket);

    expect(dest.kind).toBe("shortcut");
    expect(result).toEqual({ ok: true, externalId: "42", url: "https://app.shortcut.com/acme/story/42" });
    const call = fetch.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://api.app.shortcut.com/api/v3/stories");
    expect(call.headers["shortcut-token"]).toBe("sc-token");
    expect(call.headers["content-type"]).toBe("application/json");
    const body = call.body as Body;
    expect(body).toMatchObject({
      name: "Save does nothing",
      story_type: "bug",
      workflow_state_id: 500000011,
      group_id: "g-1",
      labels: [{ name: "tellfix" }, { name: "feedback" }],
    });
    // No files to upload: the description links the public copies.
    expect(body.description).toContain("![Highlighted region](https://api.tellfix.app/f/crop)");
    expect(body).not.toHaveProperty("file_ids");
  });

  it("files a feature request as a feature", async () => {
    const fetch = fakeFetch(created);
    await shortcutStories({ ...base, fetch }).deliver({ ...ticket, kind: "feature", importance: "critical" });
    expect(fetch.calls[0]!.body).toMatchObject({ story_type: "feature" });
    expect(fetch.calls[0]!.body).not.toHaveProperty("group_id");
    expect(fetch.calls[0]!.body).not.toHaveProperty("labels");
  });

  it("uploads the files first and shows Shortcut's copies in place of the public links", async () => {
    const fetch = fakeFetch(
      {
        status: 201,
        body: [
          { id: 7, name: "crop.png", url: "https://media.app.shortcut.com/7/crop.png" },
          { id: 8, name: "screenshot.png", url: "https://media.app.shortcut.com/8/screenshot.png" },
        ],
      },
      created,
    );
    const result = await shortcutStories({ ...base, fetch }).deliver({
      ...ticket,
      files: { screenshot: file("screenshot.png"), crop: file("crop.png") },
    });
    expect(result.ok).toBe(true);

    const [up, story] = fetch.calls;
    expect(up!.url).toBe("https://api.app.shortcut.com/api/v3/files");
    expect(up!.headers["shortcut-token"]).toBe("sc-token");
    // The form sets its own content type, with the boundary.
    expect(up!.headers["content-type"]).toBeUndefined();
    const form = up!.body as FormData;
    expect((form.get("file0") as File).name).toBe("crop.png");
    expect((form.get("file1") as File).name).toBe("screenshot.png");

    const body = story!.body as Body;
    expect(body.file_ids).toEqual([7, 8]);
    expect(body.description).toContain("![Highlighted region](https://media.app.shortcut.com/7/crop.png)");
    expect(body.description).toContain("[Full screenshot](https://media.app.shortcut.com/8/screenshot.png)");
    expect(body.description).not.toContain("api.tellfix.app/f/");
  });

  it("matches renamed files by order only when every file came back", async () => {
    const files = { screenshot: file("screenshot.png"), crop: file("crop.png") };
    const renamed = (body: unknown[]) => fakeFetch({ status: 201, body }, created);

    const all = renamed([
      { id: 7, name: "crop (1).png", url: "https://media.app.shortcut.com/7/a.png" },
      { id: 8, name: "screenshot (1).png", url: "https://media.app.shortcut.com/8/b.png" },
    ]);
    await shortcutStories({ ...base, fetch: all }).deliver({ ...ticket, files });
    expect((all.calls[1]!.body as Body).file_ids).toEqual([7, 8]);

    // One came back, renamed: which file it is can't be told, so neither is swapped.
    const one = renamed([{ id: 8, name: "screenshot (1).png", url: "https://media.app.shortcut.com/8/b.png" }]);
    await shortcutStories({ ...base, fetch: one }).deliver({ ...ticket, files });
    const body = one.calls[1]!.body as Body;
    expect(body).not.toHaveProperty("file_ids");
    expect(body.description).toContain("![Highlighted region](https://api.tellfix.app/f/crop)");
  });

  it("falls back to the public links when the upload fails", async () => {
    const fetch = fakeFetch({ status: 413, body: { message: "Too large" } }, created);
    const result = await shortcutStories({ ...base, fetch }).deliver({ ...ticket, files: { crop: file("crop.png") } });
    expect(result.ok).toBe(true);
    const body = fetch.calls[1]!.body as Body;
    expect(body).not.toHaveProperty("file_ids");
    expect(body.description).toContain("https://api.tellfix.app/f/crop");
  });

  it("stops at a rejected token on upload, with Shortcut's 401", async () => {
    const fetch = fakeFetch({ status: 401, body: { message: "Unauthorized" } });
    const result = await shortcutStories({ ...base, fetch }).deliver({ ...ticket, files: { crop: file("crop.png") } });
    expect(result).toEqual({ ok: false, status: 401, error: "Unauthorized" });
    expect(fetch.calls).toHaveLength(1);
  });

  it("returns Shortcut's error and status as data", async () => {
    const fetch = fakeFetch({
      status: 422,
      body: { message: "Unprocessable", errors: { workflow_state_id: "invalid" } },
    });
    const result = await shortcutStories({ ...base, fetch }).deliver(ticket);
    expect(result).toEqual({ ok: false, status: 422, error: 'Unprocessable {"workflow_state_id":"invalid"}' });
  });

  it("returns a network failure as data", async () => {
    const result = await shortcutStories({ ...base, fetch: fakeFetch(new Error("socket hang up")) }).deliver(ticket);
    expect(result).toEqual({ ok: false, error: "socket hang up" });
  });

  it("refuses a story body without an id", async () => {
    const result = await shortcutStories({ ...base, fetch: fakeFetch({ status: 201, body: {} }) }).deliver(ticket);
    expect(result).toMatchObject({ ok: false, error: "Shortcut returned an unexpected story body" });
  });

  it("goes to another API host and links to another app host when told", async () => {
    const fetch = fakeFetch(created);
    const result = await shortcutStories({
      ...base,
      apiUrl: "http://localhost:8792",
      appUrl: "http://localhost:8792",
      fetch,
    }).deliver(ticket);
    expect(fetch.calls[0]!.url).toBe("http://localhost:8792/api/v3/stories");
    expect(result).toMatchObject({ url: "http://localhost:8792/acme/story/42" });
  });
});

describe("story links", () => {
  it("round-trips a story id", () => {
    const url = shortcutStoryUrl("acme co", 123);
    expect(url).toBe("https://app.shortcut.com/acme%20co/story/123");
    expect(parseShortcutStoryUrl(url)).toBe(123);
  });

  it("is null for anything else", () => {
    expect(parseShortcutStoryUrl("https://app.shortcut.com/acme/epic/1")).toBeNull();
    expect(parseShortcutStoryUrl("https://app.shortcut.com/acme/story/1/title")).toBeNull();
  });
});

describe("story state", () => {
  const ref = { storyId: 42, token: "sc-token" };

  it("reads whether the story is done and where it is", async () => {
    const fetch = fakeFetch({ status: 200, body: { id: 42, completed: true, workflow_id: 5, workflow_state_id: 9 } });
    expect(await getShortcutStory({ ...ref, fetch })).toEqual({
      ok: true,
      story: { id: 42, completed: true, workflowId: 5, workflowStateId: 9 },
    });
    expect(fetch.calls[0]!.url).toBe("https://api.app.shortcut.com/api/v3/stories/42");
  });

  it("reports a failed read with Shortcut's status", async () => {
    const fetch = fakeFetch({ status: 404, body: { message: "Resource not found" } });
    expect(await getShortcutStory({ ...ref, fetch })).toEqual({ ok: false, status: 404, error: "Resource not found" });
  });

  it("moves the story to a state", async () => {
    const fetch = fakeFetch({ status: 200, body: { id: 42 } });
    expect(await setShortcutStoryState({ ...ref, fetch }, 77)).toEqual({ ok: true });
    expect(fetch.calls[0]).toMatchObject({
      method: "PUT",
      url: "https://api.app.shortcut.com/api/v3/stories/42",
      body: { workflow_state_id: 77 },
    });
  });

  it("reports a rejected move", async () => {
    const fetch = fakeFetch({ status: 401, body: {} });
    expect(await setShortcutStoryState({ ...ref, fetch }, 77)).toEqual({
      ok: false,
      status: 401,
      error: "Shortcut rejected the API token",
    });
  });
});
