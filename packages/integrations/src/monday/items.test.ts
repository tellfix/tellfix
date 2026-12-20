import { describe, expect, it, vi } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket, TicketFile } from "../ticket.ts";
import {
  getMondayItemStatus,
  mondayItems,
  mondayItemUrl,
  parseMondayItemUrl,
  setMondayItemStatus,
  type MondayItemsOptions,
} from "./items.ts";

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

const base: MondayItemsOptions = {
  token: "mon-token",
  boardId: "4001",
  groupId: "topics",
  appUrl: "https://fabrikam.monday.com",
};

function file(name: string): TicketFile {
  return { name, contentType: "image/png", load: async () => new Uint8Array([1, 2, 3]) };
}

const item = { status: 200, body: { data: { create_item: { id: "5001" } } } };
const update = { status: 200, body: { data: { create_update: { id: "6001" } } } };
const asset = { status: 200, body: { data: { add_file_to_update: { id: "7001" } } } };

type Gql = { query: string; variables: Record<string, unknown> };

describe("mondayItems", () => {
  it("makes an item in the group, posts the report as its update, and links the item", async () => {
    const fetch = fakeFetch(item, update);
    const dest = mondayItems({ ...base, fetch });
    const result = await dest.deliver(ticket);

    expect(dest.kind).toBe("monday");
    expect(result).toEqual({
      ok: true,
      externalId: "5001",
      url: "https://fabrikam.monday.com/boards/4001/pulses/5001",
    });
    const made = fetch.calls[0]!;
    expect(made.url).toBe("https://api.monday.com/v2");
    expect(made.headers.authorization).toBe("Bearer mon-token");
    expect(made.headers["api-version"]).toBe("2026-10");
    expect((made.body as Gql).query).toContain(
      "create_item(board_id: $board, group_id: $group, item_name: $name, column_values: $values)",
    );
    // The report's words are a variable, never part of the document.
    expect((made.body as Gql).query).not.toContain("Save does nothing");
    expect((made.body as Gql).variables).toEqual({
      board: "4001",
      group: "topics",
      name: "Save does nothing <script>",
    });

    const posted = fetch.calls[1]!.body as Gql;
    expect(posted.query).toContain("create_update(item_id: $item, body: $body)");
    expect(posted.variables.item).toBe("5001");
    const body = posted.variables.body as string;
    expect(body).toContain("<p>Save does nothing &lt;script&gt;</p>");
    expect(body).toContain('<a href="https://api.tellfix.app/f/shot">View the screenshot</a>');
    expect(body).toContain('<a href="https://app.tellfix.app/i/1">Open in Tellfix</a>');
    expect(body).not.toMatch(/<(table|img|pre)\b/);
    expect(fetch.calls).toHaveLength(2);
  });

  it("puts feature requests in their own group, and starts the status at the open label", async () => {
    const fetch = fakeFetch(item, update);
    await mondayItems({
      ...base,
      featureGroupId: "group_ideas",
      status: { columnId: "status", openLabelId: 0 },
      fetch,
    }).deliver({
      ...ticket,
      kind: "feature",
    });
    const vars = (fetch.calls[0]!.body as Gql).variables;
    expect(vars.group).toBe("group_ideas");
    expect(vars.values).toBe(JSON.stringify({ status: { index: 0 } }));
  });

  it("leaves the group out without one, so monday uses the board's top group", async () => {
    const fetch = fakeFetch(item, update);
    await mondayItems({ ...base, groupId: undefined, fetch }).deliver(ticket);
    expect((fetch.calls[0]!.body as Gql).variables).not.toHaveProperty("group");
  });

  it("uploads the screenshot to the update through /v2/file, and names it there instead of linking it", async () => {
    const fetch = fakeFetch(item, update, asset);
    const result = await mondayItems({ ...base, fetch }).deliver({
      ...ticket,
      files: { screenshot: file("shot.png") },
    });
    expect(result.ok).toBe(true);
    const body = (fetch.calls[1]!.body as Gql).variables.body as string;
    expect(body).toContain("<strong>Screenshot:</strong> attached below");
    expect(body).not.toContain("https://api.tellfix.app/f/shot");

    const upload = fetch.calls[2]!;
    expect(upload.url).toBe("https://api.monday.com/v2/file");
    expect(upload.headers["api-version"]).toBe("2026-10");
    expect(upload.headers["content-type"]).toBeUndefined();
    const form = upload.body as FormData;
    expect(form.get("query")).toBe(
      'mutation ($file: File!) { add_file_to_update(update_id: "6001", file: $file) { id } }',
    );
    expect((form.get("variables[file]") as File).name).toBe("shot.png");
    expect(fetch.calls).toHaveLength(3);
  });

  it("links a file that won't upload in a reply to the update", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = fakeFetch(
      item,
      update,
      { status: 200, body: { errors: [{ message: "Unsupported file type" }] } },
      { status: 200, body: { data: { create_update: { id: "6002" } } } },
    );
    const result = await mondayItems({ ...base, fetch }).deliver({
      ...ticket,
      files: { screenshot: file("shot.png") },
    });
    expect(result).toMatchObject({ ok: true, externalId: "5001" });
    const replied = fetch.calls[3]!.body as Gql;
    expect(replied.variables).toMatchObject({ item: "5001", parent: "6001" });
    expect(replied.variables.body).toContain('<a href="https://api.tellfix.app/f/shot">Screenshot</a>');
    error.mockRestore();
  });

  it("keeps the item when monday won't take the update, and links the report in a plain one", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = fakeFetch(item, { status: 200, body: { errors: [{ message: "Body is too long" }] } }, update);
    const result = await mondayItems({ ...base, fetch }).deliver(ticket);
    expect(result).toMatchObject({ ok: true, externalId: "5001" });
    const fallback = fetch.calls[2]!.body as Gql;
    expect(fallback.variables).not.toHaveProperty("parent");
    expect(fallback.variables.body).toContain("https://app.tellfix.app/i/1");
    error.mockRestore();
  });

  it("returns monday's error for an item it won't make, and a 401 for a rejected token", async () => {
    const refused = fakeFetch({
      status: 200,
      body: {
        errors: [{ message: "Group not found", extensions: { code: "InvalidGroupIdException", status_code: 400 } }],
      },
    });
    expect(await mondayItems({ ...base, fetch: refused }).deliver(ticket)).toEqual({
      ok: false,
      status: 400,
      error: "Group not found",
    });
    const revoked = fakeFetch({ status: 401, body: { errors: [{ message: "Not Authenticated" }] } });
    expect(await mondayItems({ ...base, fetch: revoked }).deliver(ticket)).toMatchObject({ ok: false, status: 401 });
    const down = fakeFetch(new TypeError("fetch failed"));
    expect(await mondayItems({ ...base, fetch: down }).deliver(ticket)).toEqual({ ok: false, error: "fetch failed" });
  });

  it("reads an error's status_code of 200 by its code: a bad request is a 400, a spent budget a 429", async () => {
    const bad = fakeFetch({
      status: 200,
      body: {
        errors: [{ message: "Column value invalid", extensions: { code: "ColumnValueException", status_code: 200 } }],
      },
    });
    expect(await mondayItems({ ...base, fetch: bad }).deliver(ticket)).toEqual({
      ok: false,
      status: 400,
      error: "Column value invalid",
    });
    const spent = fakeFetch({
      status: 200,
      body: {
        errors: [
          { message: "Complexity budget exhausted", extensions: { code: "ComplexityException", status_code: 200 } },
        ],
      },
    });
    expect(await mondayItems({ ...base, fetch: spent }).deliver(ticket)).toMatchObject({ ok: false, status: 429 });
    const limited = fakeFetch({
      status: 429,
      body: { errors: [{ message: "Rate limit exceeded", extensions: { code: "RATE_LIMIT_EXCEEDED" } }] },
    });
    expect(await mondayItems({ ...base, fetch: limited }).deliver(ticket)).toMatchObject({ ok: false, status: 429 });
  });
});

describe("monday item links", () => {
  it("makes and reads an item's link", () => {
    const url = mondayItemUrl("https://fabrikam.monday.com", "4001", "5001");
    expect(url).toBe("https://fabrikam.monday.com/boards/4001/pulses/5001");
    expect(parseMondayItemUrl(url)).toEqual({ boardId: "4001", itemId: "5001" });
    expect(parseMondayItemUrl("https://fabrikam.monday.com/boards/4001")).toBeNull();
  });
});

describe("monday item status", () => {
  const ref = { itemId: "5001", boardId: "4001", token: "mon-token" };

  it("reads the label in the status column, by its id", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: { data: { items: [{ id: "5001", state: "active", column_values: [{ id: "status", index: 1 }] }] } },
      },
      {
        status: 200,
        body: { data: { items: [{ id: "5001", state: "active", column_values: [{ id: "status", index: null }] }] } },
      },
    );
    expect(await getMondayItemStatus({ ...ref, fetch }, "status")).toEqual({ ok: true, labelId: 1 });
    expect((fetch.calls[0]!.body as Gql).variables).toEqual({ ids: ["5001"], columns: ["status"] });
    expect(await getMondayItemStatus({ ...ref, fetch }, "status")).toEqual({ ok: true, labelId: null });
  });

  it("says an item that's gone or deleted is not found", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { data: { items: [] } } },
      { status: 200, body: { data: { items: [{ id: "5001", state: "deleted", column_values: [] }] } } },
    );
    expect(await getMondayItemStatus({ ...ref, fetch }, "status")).toMatchObject({ ok: false, status: 404 });
    expect(await getMondayItemStatus({ ...ref, fetch }, "status")).toMatchObject({ ok: false, status: 404 });
  });

  it("sets the status to a label, or clears it", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { data: { change_multiple_column_values: { id: "5001" } } } },
      { status: 200, body: { data: { change_multiple_column_values: { id: "5001" } } } },
      { status: 401, body: { errors: [{ message: "Not Authenticated" }] } },
    );
    expect(await setMondayItemStatus({ ...ref, fetch }, "status", 1)).toEqual({ ok: true });
    expect((fetch.calls[0]!.body as Gql).variables).toEqual({
      board: "4001",
      item: "5001",
      values: JSON.stringify({ status: { index: 1 } }),
    });
    expect(await setMondayItemStatus({ ...ref, fetch }, "status", null)).toEqual({ ok: true });
    expect((fetch.calls[1]!.body as Gql).variables.values).toBe(JSON.stringify({ status: null }));
    expect(await setMondayItemStatus({ ...ref, fetch }, "status", 1)).toMatchObject({ ok: false, status: 401 });
  });
});
