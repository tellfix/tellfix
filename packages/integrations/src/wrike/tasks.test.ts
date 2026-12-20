import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket, TicketFile } from "../ticket.ts";
import type { WrikeWorkflow } from "./catalog.ts";
import {
  getWrikeTask,
  getWrikeTaskByPermalink,
  setWrikeTaskDone,
  wrikeDone,
  wrikeStatusFor,
  wrikeTasks,
  type WrikeTasksOptions,
} from "./tasks.ts";

const apiBase = "https://www.wrike.com/api/v4";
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
const base: WrikeTasksOptions = { token: "wr-token", apiBase, folderId: "F1" };
const created = {
  status: 200,
  body: {
    kind: "tasks",
    data: [{ id: "T1", title: "x", status: "Active", permalink: "https://www.wrike.com/open.htm?id=101" }],
  },
};
const attached = { status: 200, body: { kind: "attachments", data: [{ id: "A1", name: "screenshot.png" }] } };

function file(name: string): TicketFile {
  return { name, contentType: "image/png", load: async () => new Uint8Array([1, 2, 3]) };
}

afterEach(() => vi.restoreAllMocks());

describe("wrikeTasks", () => {
  it("makes a task in the folder with the report as its description, attaches Wrike's copy of the screenshot, and links the permalink", async () => {
    const fetch = fakeFetch(created, attached);
    const dest = wrikeTasks({ ...base, fetch });
    const result = await dest.deliver(ticket);
    expect(dest.kind).toBe("wrike");
    expect(result).toEqual({ ok: true, externalId: "T1", url: "https://www.wrike.com/open.htm?id=101" });
    const create = fetch.calls[0]!;
    expect(create).toMatchObject({ method: "POST", url: `${apiBase}/folders/F1/tasks` });
    const form = Object.fromEntries(new URLSearchParams(create.body as string));
    expect(form.title).toBe("Save does nothing <script>");
    expect(form.description).toContain("Save does nothing &lt;script&gt;");
    expect(form.description).toContain(
      '<a href="https://api.tellfix.app/f/shot" rel="nofollow">View the screenshot</a>',
    );
    // No file to hand: Wrike fetches the public copy.
    expect(fetch.calls[1]).toMatchObject({
      method: "POST",
      url: `${apiBase}/tasks/T1/attachments`,
      body: `url=${encodeURIComponent("https://api.tellfix.app/f/shot")}`,
    });
  });

  it("uploads the screenshot itself when it has the file", async () => {
    const fetch = fakeFetch(created, attached);
    await wrikeTasks({ ...base, fetch }).deliver({ ...ticket, files: { screenshot: file("screenshot.png") } });
    expect(fetch.calls).toHaveLength(2);
    expect(fetch.calls[1]!.headers["x-file-name"]).toBe("screenshot.png");
    expect(fetch.calls[1]!.body).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("falls back to Wrike fetching the link, then to the link alone, when the upload fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = { status: 400, body: { error: "invalid_request", errorDescription: "no attachment body" } };
    const fetch = fakeFetch(created, refused, refused);
    const result = await wrikeTasks({ ...base, fetch }).deliver({
      ...ticket,
      files: { screenshot: file("screenshot.png") },
    });
    expect(result.ok).toBe(true);
    expect(fetch.calls.map((c) => c.url)).toEqual([
      `${apiBase}/folders/F1/tasks`,
      `${apiBase}/tasks/T1/attachments`,
      `${apiBase}/tasks/T1/attachments`,
    ]);
  });

  it("attaches the crop when there is one", async () => {
    const fetch = fakeFetch(created, attached);
    await wrikeTasks({ ...base, fetch }).deliver({
      ...ticket,
      links: { ...ticket.links, crop: "https://api.tellfix.app/f/crop" },
      files: { screenshot: file("screenshot.png"), crop: file("crop.png") },
    });
    expect(fetch.calls[1]!.headers["x-file-name"]).toBe("crop.png");
  });

  it("files feature requests in their own folder", async () => {
    const fetch = fakeFetch(created, attached);
    await wrikeTasks({ ...base, featureFolderId: "F2", fetch }).deliver({ ...ticket, kind: "feature" });
    expect(fetch.calls[0]!.url).toBe(`${apiBase}/folders/F2/tasks`);
  });

  it("answers Wrike's refusal as a failed delivery", async () => {
    const fetch = fakeFetch({
      status: 403,
      body: { error: "access_forbidden", errorDescription: "Access to folder denied" },
    });
    expect(await wrikeTasks({ ...base, fetch }).deliver(ticket)).toEqual({
      ok: false,
      status: 403,
      error: "Access to folder denied",
    });
  });
});

describe("reading tasks", () => {
  it("reads a task by id, and by its permalink", async () => {
    const row = {
      id: "T1",
      status: "Completed",
      customStatusId: "S2",
      permalink: "https://www.wrike.com/open.htm?id=101",
      scope: "WsTask",
    };
    const fetch = fakeFetch(
      { status: 200, body: { kind: "tasks", data: [row] } },
      { status: 200, body: { kind: "tasks", data: [row] } },
    );
    const ref = { token: "t", apiBase, fetch };
    const want = { ok: true, task: { id: "T1", status: "Completed", customStatusId: "S2", permalink: row.permalink } };
    expect(await getWrikeTask(ref, "T1")).toEqual(want);
    expect(await getWrikeTaskByPermalink(ref, row.permalink)).toEqual(want);
    expect(fetch.calls[1]!.url).toBe(`${apiBase}/tasks?permalink=${encodeURIComponent(row.permalink)}`);
  });

  it("says a task in the recycle bin, or none, is gone", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { kind: "tasks", data: [{ id: "T1", status: "Active", scope: "RbTask" }] } },
      { status: 200, body: { kind: "tasks", data: [] } },
    );
    expect(await getWrikeTask({ token: "t", apiBase, fetch }, "T1")).toMatchObject({ ok: false, status: 404 });
    expect(await getWrikeTaskByPermalink({ token: "t", apiBase, fetch }, "x")).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("counts Completed and Cancelled as done", () => {
    expect(["Active", "Deferred", "Completed", "Cancelled"].map(wrikeDone)).toEqual([false, false, true, true]);
  });
});

describe("setting status", () => {
  const s = (
    id: string,
    group: "Active" | "Completed" | "Deferred" | "Cancelled",
    standard = false,
    hidden = false,
  ) => ({ id, name: id, group, standard, hidden });
  const flows: WrikeWorkflow[] = [
    {
      id: "W1",
      name: "Default",
      statuses: [s("NEW", "Active", true), s("DONE", "Completed", true), s("WONT", "Cancelled", true)],
    },
    {
      id: "W2",
      name: "Bugs",
      statuses: [
        s("TRIAGE", "Active"),
        s("FIXING", "Active", true),
        s("OLD", "Completed", false, true),
        s("SHIPPED", "Completed"),
        s("LATER", "Deferred", true),
      ],
    },
  ];

  it("picks the task's own workflow's standard status of the group, else its first shown one", () => {
    expect(wrikeStatusFor(flows, "NEW", true)?.id).toBe("DONE");
    expect(wrikeStatusFor(flows, "DONE", false)?.id).toBe("NEW");
    expect(wrikeStatusFor(flows, "TRIAGE", true)?.id).toBe("SHIPPED");
    expect(wrikeStatusFor(flows, "SHIPPED", false)?.id).toBe("FIXING");
    expect(wrikeStatusFor(flows, "UNKNOWN", true)).toBeUndefined();
    expect(wrikeStatusFor(flows, undefined, true)).toBeUndefined();
  });

  it("sets a custom status in the task's workflow", async () => {
    const wf = (data: unknown[]) => ({ status: 200, body: { kind: "workflows", data } });
    const fetch = fakeFetch(
      wf([
        {
          id: "W1",
          customStatuses: [
            { id: "NEW", name: "New", group: "Active", standard: true },
            { id: "DONE", name: "Done", group: "Completed", standard: true },
          ],
        },
      ]),
      wf([]),
      { status: 200, body: { kind: "tasks", data: [{ id: "T1", status: "Completed" }] } },
    );
    const result = await setWrikeTaskDone(
      { token: "t", apiBase, fetch },
      { id: "T1", status: "Active", customStatusId: "NEW" },
      true,
      "SP1",
    );
    expect(result).toEqual({ ok: true });
    expect(fetch.calls[2]).toMatchObject({ method: "PUT", url: `${apiBase}/tasks/T1`, body: "customStatus=DONE" });
  });

  it("sets the legacy status for a task without a workflow it can find, and nothing for one already there", async () => {
    const fetch = fakeFetch({ status: 200, body: { kind: "tasks", data: [{ id: "T1" }] } });
    expect(
      await setWrikeTaskDone({ token: "t", apiBase, fetch }, { id: "T1", status: "Completed" }, false, "SP1"),
    ).toEqual({ ok: true });
    expect(fetch.calls[0]!.body).toBe("status=Active");
    const none = fakeFetch();
    expect(
      await setWrikeTaskDone({ token: "t", apiBase, fetch: none }, { id: "T1", status: "Cancelled" }, true, "SP1"),
    ).toEqual({ ok: true });
    expect(none.calls).toHaveLength(0);
  });

  it("answers Wrike's refusal with its status", async () => {
    const fetch = fakeFetch({ status: 401, body: { error: "not_authorized" } });
    expect(
      await setWrikeTaskDone(
        { token: "t", apiBase, fetch },
        { id: "T1", status: "Active", customStatusId: "NEW" },
        true,
        "SP1",
      ),
    ).toMatchObject({ ok: false, status: 401 });
  });
});
