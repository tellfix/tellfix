import type { CapturedMetadata, NotionStatusMapping } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket } from "../ticket.ts";
import {
  getNotionPageStatus,
  notionPages,
  notionPageUrl,
  parseNotionPageUrl,
  setNotionPageDone,
  type NotionMapping,
} from "./pages.ts";

const metadata: CapturedMetadata = {
  url: "https://app.example.com/cart",
  title: "Cart",
  viewport: { width: 1280, height: 800 },
  devicePixelRatio: 1,
  userAgent: "Chrome",
  language: "en",
  timezone: "UTC",
  consoleErrors: [],
};

const PAGE = "1429989f-e8ac-4eff-bc8f-57f56486db54";
const STATUS: NotionStatusMapping = {
  property: { id: "st", name: "Status", type: "status" },
  done: { id: "o-done", name: "Done" },
  open: { id: "o-new", name: "Not started" },
};
const MAPPING: NotionMapping = {
  title: { id: "title", name: "Name", type: "title" },
  status: STATUS,
  kind: { id: "kd", name: "Kind", type: "select" },
  importance: { id: "im", name: "Importance", type: "multi_select" },
};

function ticket(over: Partial<Ticket> = {}): Ticket {
  return {
    id: "iss_1",
    createdAt: "2026-12-16T09:00:00.000Z",
    text: "Coupon is ignored",
    metadata,
    links: { dashboard: "https://app.tellfix.app/i/1", screenshot: "https://api.tellfix.app/f/shot" },
    ...over,
  };
}

// The data source as Notion answers it, matching MAPPING: looked at before each page.
const SCHEMA = {
  status: 200,
  body: {
    object: "data_source",
    id: "ds-1",
    properties: {
      Name: { id: "title", name: "Name", type: "title", title: {} },
      Status: {
        id: "st",
        name: "Status",
        type: "status",
        status: {
          options: [
            { id: "o-new", name: "Not started" },
            { id: "o-done", name: "Done" },
          ],
        },
      },
      Kind: { id: "kd", name: "Kind", type: "select", select: { options: [] } },
      Importance: { id: "im", name: "Importance", type: "multi_select", multi_select: { options: [] } },
    },
  },
};

const shot = {
  screenshot: { name: "shot.png", contentType: "image/png", load: async () => new Uint8Array([1, 2, 3]) },
};
const options = (fetch: ReturnType<typeof fakeFetch>, mapping = MAPPING) => ({
  token: "tok",
  dataSourceId: "ds-1",
  mapping,
  fetch,
});

describe("notionPages", () => {
  it("uploads the screenshot, then makes the page with the mapped properties, the image from Notion's copy, and links it", async () => {
    const fetch = fakeFetch(
      SCHEMA,
      {
        status: 200,
        body: {
          object: "file_upload",
          id: "fu-1",
          status: "pending",
          upload_url: "https://api.notion.com/v1/file_uploads/fu-1/send",
        },
      },
      { status: 200, body: { object: "file_upload", id: "fu-1", status: "uploaded" } },
      {
        status: 200,
        body: { object: "page", id: PAGE, url: "https://www.notion.so/Coupon-1429989fe8ac4effbc8f57f56486db54" },
      },
    );
    const result = await notionPages(options(fetch)).deliver(
      ticket({ kind: "feature", importance: "important", files: shot }),
    );
    expect(result).toEqual({
      ok: true,
      externalId: PAGE,
      url: "https://www.notion.so/1429989fe8ac4effbc8f57f56486db54",
    });

    expect(fetch.calls[0]).toMatchObject({ url: "https://api.notion.com/v1/data_sources/ds-1", method: "GET" });
    expect(fetch.calls[1]).toMatchObject({
      url: "https://api.notion.com/v1/file_uploads",
      method: "POST",
      body: { mode: "single_part", filename: "shot.png", content_type: "image/png" },
    });
    expect(fetch.calls[2]!.url).toBe("https://api.notion.com/v1/file_uploads/fu-1/send");
    const form = fetch.calls[2]!.body as FormData;
    expect((form.get("file") as File).name).toBe("shot.png");
    const page = fetch.calls[3]!;
    expect(page.url).toBe("https://api.notion.com/v1/pages");
    expect(page.headers["notion-version"]).toBe("2026-12-01");
    const body = page.body as {
      parent: unknown;
      properties: Record<string, unknown>;
      children: Array<{ type: string; image?: unknown }>;
    };
    expect(body.parent).toEqual({ type: "data_source_id", data_source_id: "ds-1" });
    expect(body.properties).toEqual({
      title: { title: [{ type: "text", text: { content: "Coupon is ignored" } }] },
      st: { status: { id: "o-new" } },
      kd: { select: { name: "Feature request" } },
      im: { multi_select: [{ name: "Important" }] },
    });
    expect(body.children[0]).toEqual({
      object: "block",
      type: "image",
      image: { type: "file_upload", file_upload: { id: "fu-1" } },
    });
  });

  it("shows the public link when Notion won't take the upload, as on a free workspace's 5 MiB limit", async () => {
    const fetch = fakeFetch(
      SCHEMA,
      { status: 200, body: { object: "file_upload", id: "fu-1", status: "pending" } },
      {
        status: 400,
        body: {
          object: "error",
          status: 400,
          code: "validation_error",
          message: "File size exceeds the limit for your workspace.",
        },
      },
      { status: 200, body: { object: "page", id: PAGE } },
    );
    const result = await notionPages(options(fetch)).deliver(ticket({ files: shot }));
    expect(result.ok).toBe(true);
    const body = fetch.calls[3]!.body as { children: unknown[]; properties: Record<string, unknown> };
    expect(body.children[0]).toEqual({
      object: "block",
      type: "image",
      image: { type: "external", external: { url: "https://api.tellfix.app/f/shot" } },
    });
    // A bug has no importance.
    expect(body.properties.kd).toEqual({ select: { name: "Bug" } });
    expect(body.properties.im).toBeUndefined();
  });

  it("appends what doesn't fit in one request, 100 blocks at a time", async () => {
    const text = Array.from({ length: 230 }, (_, i) => `Paragraph ${i}`).join("\n\n");
    const fetch = fakeFetch(
      SCHEMA,
      { status: 200, body: { object: "page", id: PAGE } },
      { status: 200, body: { object: "list", results: [] } },
      { status: 200, body: { object: "list", results: [] } },
    );
    expect((await notionPages(options(fetch)).deliver(ticket({ text }))).ok).toBe(true);
    expect((fetch.calls[1]!.body as { children: unknown[] }).children).toHaveLength(100);
    expect(fetch.calls[2]).toMatchObject({ method: "PATCH", url: `https://api.notion.com/v1/blocks/${PAGE}/children` });
    expect((fetch.calls[2]!.body as { children: unknown[] }).children).toHaveLength(100);
    expect((fetch.calls[3]!.body as { children: unknown[] }).children.length).toBeGreaterThan(0);
  });

  it("says which mapped property was deleted or changed, before filing or when Notion refuses the page", async () => {
    const refused = {
      status: 400,
      body: { object: "error", status: 400, code: "validation_error", message: "kd is expected to be select." },
    };
    // A status is mapped: its options are checked first.
    const deleted = fakeFetch({
      status: 200,
      body: {
        object: "data_source",
        id: "ds-1",
        properties: {
          Name: { id: "title", name: "Name", type: "title" },
          Kind: { id: "kd", name: "Kind", type: "select", select: { options: [] } },
        },
      },
    });
    expect(await notionPages(options(deleted)).deliver(ticket())).toEqual({
      ok: false,
      status: 400,
      error: 'The Notion property "Status" was deleted. Map it again in Settings.',
    });
    expect(deleted.calls).toHaveLength(1);
    // No status: the page is tried, and Notion's refusal explained.
    const retyped = fakeFetch(refused, {
      status: 200,
      body: {
        object: "data_source",
        id: "ds-1",
        properties: {
          Name: { id: "title", name: "Name", type: "title" },
          Stage: {
            id: "st",
            name: "Stage",
            type: "status",
            status: { options: [{ id: "o-new", name: "Not started" }] },
          },
          Kind: { id: "kd", name: "Kind", type: "rich_text" },
        },
      },
    });
    expect(
      (
        (await notionPages(options(retyped, { title: MAPPING.title, kind: MAPPING.kind })).deliver(ticket())) as {
          error: string;
        }
      ).error,
    ).toBe('The Notion property "Kind" is no longer a select property. Map it again in Settings.');
    // A select turned multi-select takes its value in another shape: named too.
    const multi = fakeFetch(refused, {
      status: 200,
      body: {
        object: "data_source",
        id: "ds-1",
        properties: {
          Name: { id: "title", name: "Name", type: "title" },
          Kind: { id: "kd", name: "Kind", type: "multi_select", multi_select: { options: [] } },
        },
      },
    });
    expect(
      (
        (await notionPages(options(multi, { title: MAPPING.title, kind: MAPPING.kind })).deliver(ticket())) as {
          error: string;
        }
      ).error,
    ).toBe('The Notion property "Kind" is no longer a select property. Map it again in Settings.');
    // The done option is only sent later, when a report is resolved: still caught now.
    const optionGone = fakeFetch({
      status: 200,
      body: {
        object: "data_source",
        id: "ds-1",
        properties: {
          Name: { id: "title", name: "Name", type: "title" },
          Stage: {
            id: "st",
            name: "Stage",
            type: "status",
            status: { options: [{ id: "o-new", name: "Not started" }] },
          },
        },
      },
    });
    expect(
      (
        (await notionPages(options(optionGone, { title: MAPPING.title, status: STATUS })).deliver(ticket())) as {
          error: string;
        }
      ).error,
    ).toBe('The option "Done" of "Status" was deleted in Notion. Map it again in Settings.');
    expect(optionGone.calls).toHaveLength(1);
  });

  it("passes Notion's own message on when the schema still matches", async () => {
    const revoked = {
      status: 401,
      body: { object: "error", status: 401, code: "unauthorized", message: "API token is invalid." },
    };
    const fetch = fakeFetch(revoked, revoked);
    expect(await notionPages(options(fetch)).deliver(ticket())).toEqual({
      ok: false,
      status: 401,
      error: "Notion rejected the token (API token is invalid.)",
    });
  });
});

describe("Notion page links", () => {
  it("links a page by its id, which survives a rename, and reads the id back", () => {
    expect(notionPageUrl(PAGE)).toBe("https://www.notion.so/1429989fe8ac4effbc8f57f56486db54");
    expect(parseNotionPageUrl(notionPageUrl(PAGE, "http://localhost:8803"))).toBe(PAGE);
    expect(parseNotionPageUrl("https://www.notion.so/Some-title")).toBeNull();
  });
});

describe("Notion page status", () => {
  const page = (status: unknown, extra: object = {}) => ({
    status: 200,
    body: {
      object: "page",
      id: PAGE,
      in_trash: false,
      properties: { Name: { id: "title", type: "title" }, Status: { id: "st", type: "status", status }, ...extra },
    },
  });
  const ref = (fetch: ReturnType<typeof fakeFetch>, status: NotionStatusMapping = STATUS) => ({
    pageId: PAGE,
    token: "t",
    status,
    fetch,
  });

  it("reads done from the status option's id, so a renamed option still counts", async () => {
    expect(await getNotionPageStatus(ref(fakeFetch(page({ id: "o-done", name: "Shipped" }))))).toEqual({
      ok: true,
      done: true,
      inTrash: false,
    });
    expect(await getNotionPageStatus(ref(fakeFetch(page({ id: "o-new", name: "Not started" }))))).toEqual({
      ok: true,
      done: false,
      inTrash: false,
    });
    expect(await getNotionPageStatus(ref(fakeFetch(page(null))))).toMatchObject({ done: false });
  });

  it("reads a checkbox, and says when the property is gone from the page", async () => {
    const checkbox: NotionStatusMapping = { property: { id: "fx", name: "Fixed", type: "checkbox" } };
    expect(
      await getNotionPageStatus(
        ref(fakeFetch(page(null, { Fixed: { id: "fx", type: "checkbox", checkbox: true } })), checkbox),
      ),
    ).toMatchObject({ done: true });
    expect(await getNotionPageStatus(ref(fakeFetch(page(null)), checkbox))).toMatchObject({ ok: false, status: 400 });
  });

  it("moves the page to the done option, back to open, and clears a select with no open option", async () => {
    const fetch = fakeFetch({ status: 200, body: {} }, { status: 200, body: {} }, { status: 200, body: {} });
    expect(await setNotionPageDone(ref(fetch), true)).toEqual({ ok: true });
    expect(fetch.calls[0]).toMatchObject({
      method: "PATCH",
      url: `https://api.notion.com/v1/pages/${PAGE}`,
      body: { properties: { st: { status: { id: "o-done" } } } },
    });
    await setNotionPageDone(ref(fetch), false);
    expect(fetch.calls[1]!.body).toEqual({ properties: { st: { status: { id: "o-new" } } } });
    const select: NotionStatusMapping = {
      property: { id: "sl", name: "Stage", type: "select" },
      done: { id: "d", name: "Done" },
    };
    await setNotionPageDone(ref(fetch, select), false);
    expect(fetch.calls[2]!.body).toEqual({ properties: { sl: { select: null } } });
  });

  it("gives Notion's status and code on failure", async () => {
    const fetch = fakeFetch({
      status: 404,
      body: { object: "error", status: 404, code: "object_not_found", message: "Could not find page." },
    });
    expect(await getNotionPageStatus(ref(fetch))).toEqual({
      ok: false,
      status: 404,
      code: "object_not_found",
      error: "Could not find page.",
    });
  });
});
