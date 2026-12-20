import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { notion } from "./catalog.ts";
import { NOTION_VERSION, NotionApiError } from "./client.ts";

const title = (s: string) => [{ type: "text", plain_text: s, text: { content: s } }];

describe("notion catalog", () => {
  it("lists the data sources shared with it, by name, following every page and leaving out trashed ones", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: {
          object: "list",
          results: [
            { object: "data_source", id: "ds-2", title: title("Roadmap"), in_trash: false },
            { object: "data_source", id: "ds-3", title: title("Old"), in_trash: true },
          ],
          has_more: true,
          next_cursor: "c1",
        },
      },
      {
        status: 200,
        body: {
          object: "list",
          results: [
            { object: "data_source", id: "ds-1", title: title("Bugs") },
            { object: "data_source", id: "ds-4", title: [] },
          ],
          has_more: false,
          next_cursor: null,
        },
      },
    );
    expect(await notion({ token: "tok", fetch }).dataSources()).toEqual([
      { id: "ds-1", name: "Bugs" },
      { id: "ds-2", name: "Roadmap" },
      { id: "ds-4", name: "Untitled" },
    ]);
    const first = fetch.calls[0]!;
    expect(first.url).toBe("https://api.notion.com/v1/search");
    expect(first.method).toBe("POST");
    expect(first.headers.authorization).toBe("Bearer tok");
    expect(first.headers["notion-version"]).toBe(NOTION_VERSION);
    expect(first.body).toEqual({ filter: { property: "object", value: "data_source" }, page_size: 100 });
    expect(fetch.calls[1]!.body).toMatchObject({ start_cursor: "c1" });
  });

  it("reads a data source's schema: the properties a destination maps, with status options and their groups", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        object: "data_source",
        id: "ds-1",
        title: title("Bugs"),
        properties: {
          Name: { id: "title", name: "Name", type: "title", title: {} },
          Status: {
            id: "st%3A",
            name: "Status",
            type: "status",
            status: {
              options: [
                { id: "o1", name: "Not started", color: "default" },
                { id: "o2", name: "Done", color: "green" },
              ],
              groups: [
                { id: "g1", name: "To-do", option_ids: ["o1"] },
                { id: "g3", name: "Complete", option_ids: ["o2"] },
              ],
            },
          },
          Fixed: { id: "fx", name: "Fixed", type: "checkbox", checkbox: {} },
          Kind: {
            id: "kd",
            name: "Kind",
            type: "select",
            select: { options: [{ id: "k1", name: "Bug", color: "red" }] },
          },
          Due: { id: "du", name: "Due", type: "date", date: {} },
        },
      },
    });
    const schema = await notion({ token: "t", fetch }).schema("ds-1");
    expect(fetch.calls[0]!.url).toBe("https://api.notion.com/v1/data_sources/ds-1");
    expect(schema).toEqual({
      id: "ds-1",
      name: "Bugs",
      properties: [
        { id: "title", name: "Name", type: "title" },
        {
          id: "st%3A",
          name: "Status",
          type: "status",
          options: [
            { id: "o1", name: "Not started", color: "default", group: "To-do" },
            { id: "o2", name: "Done", color: "green", group: "Complete" },
          ],
        },
        { id: "fx", name: "Fixed", type: "checkbox" },
        { id: "kd", name: "Kind", type: "select", options: [{ id: "k1", name: "Bug", color: "red" }] },
      ],
    });
  });

  it("throws Notion's own message, status and code", async () => {
    const fetch = fakeFetch({
      status: 401,
      body: { object: "error", status: 401, code: "unauthorized", message: "API token is invalid." },
    });
    const err = await notion({ token: "t", fetch })
      .dataSources()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotionApiError);
    expect((err as NotionApiError).status).toBe(401);
    expect((err as NotionApiError).code).toBe("unauthorized");
    expect((err as NotionApiError).message).toBe("Notion rejected the token (API token is invalid.)");
  });
});
