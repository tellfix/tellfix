import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { monday, statusLabels } from "./catalog.ts";
import { MONDAY_API_VERSION, MondayApiError, failure } from "./client.ts";

type Gql = { query: string; variables: Record<string, unknown> };

const labels = [
  { id: 0, label: "Working on it", color: "working_orange", index: 0, is_done: false },
  { id: 1, label: "Done", color: "done_green", index: 2, is_done: true },
  { id: 2, label: "Stuck", color: "stuck_red", index: 1, is_done: false },
  { id: 5, label: "Old", color: "grey", index: 3, is_done: false, is_deactivated: true },
];

describe("monday catalog", () => {
  it("asks who the token is, as a GraphQL POST with the pinned API version", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { data: { me: { id: "77", name: "Ada", account: { id: 9001, name: "Fabrikam", slug: "fabrikam" } } } },
    });
    expect(await monday({ token: "tok", fetch }).me()).toEqual({
      id: "77",
      name: "Ada",
      account: { id: "9001", name: "Fabrikam", slug: "fabrikam" },
    });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://api.monday.com/v2");
    expect(call.method).toBe("POST");
    expect(call.headers.authorization).toBe("Bearer tok");
    expect(call.headers["api-version"]).toBe(MONDAY_API_VERSION);
    expect(MONDAY_API_VERSION).toBe("2026-10");
    expect((call.body as Gql).query).toContain("me { id name account { id name slug } }");
  });

  it("lists active boards by name, page by page, without subitem boards, workdocs or custom objects", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      id: String(1000 + i),
      name: `Board ${String(i).padStart(3, "0")}`,
      type: "board",
    }));
    page1[3] = { id: "1003", name: "Subitems of Board 002", type: "sub_items_board" };
    page1[4] = { id: "1004", name: "Triage notes", type: "document" };
    page1[5] = { id: "1005", name: "Vendors", type: "custom_object" };
    const fetch = fakeFetch(
      { status: 200, body: { data: { boards: page1 } } },
      { status: 200, body: { data: { boards: [{ id: "2000", name: "Aardvark", type: "board" }] } } },
    );
    const boards = await monday({ token: "tok", fetch }).boards();
    expect(boards).toHaveLength(98);
    expect(boards[0]).toEqual({ id: "2000", name: "Aardvark" });
    expect(boards.some((b) => ["1003", "1004", "1005"].includes(b.id))).toBe(false);
    expect((fetch.calls[1]!.body as Gql).variables).toEqual({ limit: 100, page: 2 });
  });

  it("reads one board's groups and status columns, with each column's labels in monday's order", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        data: {
          boards: [
            {
              id: "4001",
              name: "Bugs",
              state: "active",
              groups: [
                { id: "topics", title: "New" },
                { id: "group_ideas", title: "Ideas" },
              ],
              columns: [
                { id: "name", title: "Name", type: "name", settings: {} },
                { id: "status", title: "Status", type: "status", settings: { labels } },
                { id: "text", title: "Notes", type: "text", settings: {} },
              ],
            },
          ],
        },
      },
    });
    const board = await monday({ token: "tok", fetch }).board("4001");
    expect(board).toEqual({
      id: "4001",
      name: "Bugs",
      groups: [
        { id: "topics", name: "New" },
        { id: "group_ideas", name: "Ideas" },
      ],
      statusColumns: [
        {
          id: "status",
          name: "Status",
          labels: [
            { id: 0, name: "Working on it", color: "working_orange", isDone: false },
            { id: 2, name: "Stuck", color: "stuck_red", isDone: false },
            { id: 1, name: "Done", color: "done_green", isDone: true },
          ],
        },
      ],
    });
    expect((fetch.calls[0]!.body as Gql).variables).toEqual({ ids: ["4001"] });
  });

  it("says a board that's gone, archived or out of reach is not found", async () => {
    const none = fakeFetch({ status: 200, body: { data: { boards: [] } } });
    await expect(monday({ token: "tok", fetch: none }).board("1")).rejects.toMatchObject({ status: 404 });
    const archived = fakeFetch({
      status: 200,
      body: { data: { boards: [{ id: "1", name: "Old", state: "archived", groups: [], columns: [] }] } },
    });
    await expect(monday({ token: "tok", fetch: archived }).board("1")).rejects.toMatchObject({ status: 404 });
  });

  it("adds a status webhook on the column, and lists and deletes the app's webhooks", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { data: { create_webhook: { id: "12", board_id: 4001 } } } },
      {
        status: 200,
        body: { data: { webhooks: [{ id: "12", event: "change_status_column_value", board_id: "4001" }] } },
      },
      { status: 200, body: { data: { delete_webhook: { id: "12" } } } },
    );
    const catalog = monday({ token: "tok", fetch });
    expect(
      await catalog.addWebhook({
        boardId: "4001",
        url: "https://api.tellfix.app/webhooks/monday/c/p",
        columnId: "status",
      }),
    ).toEqual({ id: "12" });
    const made = fetch.calls[0]!.body as Gql;
    expect(made.query).toContain("event: change_status_column_value");
    expect(made.variables).toEqual({
      board: "4001",
      url: "https://api.tellfix.app/webhooks/monday/c/p",
      config: JSON.stringify({ columnId: "status", columnValue: { $any$: true } }),
    });
    expect(await catalog.webhooks("4001")).toEqual([
      { id: "12", event: "change_status_column_value", boardId: "4001" },
    ]);
    expect((fetch.calls[1]!.body as Gql).query).toContain("app_webhooks_only: true");
    expect(await catalog.deleteWebhook("12")).toBe(true);
  });

  it("throws monday's own error, whether it answers 200 with errors or a 401", async () => {
    const errored = fakeFetch({
      status: 200,
      body: {
        errors: [
          {
            message: "User unauthorized to perform action",
            extensions: { code: "UserUnauthorizedException", status_code: 403 },
          },
        ],
        account_id: 1,
      },
    });
    const err = (await monday({ token: "tok", fetch: errored })
      .boards()
      .catch((e: unknown) => e)) as MondayApiError;
    expect(err).toBeInstanceOf(MondayApiError);
    expect(err.status).toBe(403);
    expect(err.code).toBe("UserUnauthorizedException");
    expect(err.message).toBe("User unauthorized to perform action");

    const revoked = fakeFetch({ status: 401, body: { errors: [{ message: "Not Authenticated" }] } });
    const r = (await monday({ token: "tok", fetch: revoked })
      .me()
      .catch((e: unknown) => e)) as MondayApiError;
    expect(r.status).toBe(401);
    expect(r.message).toBe("Monday.com rejected the token (Not Authenticated)");
  });
});

describe("statusLabels", () => {
  it("reads labels from older settings that map ids to names, and from a JSON string", () => {
    expect(statusLabels('{"labels":{"0":"Working on it","1":"Done","5":""},"done_colors":[1]}')).toEqual([
      { id: 0, name: "Working on it", isDone: false },
      { id: 1, name: "Done", isDone: true },
    ]);
    expect(statusLabels("not json")).toEqual([]);
    expect(statusLabels(null)).toEqual([]);
  });

  it("reads an error sent without a status as one to retry when monday failed or is limiting, and as refused otherwise", () => {
    const statusOf = (code?: string) =>
      failure({ status: 200, data: null, errors: [{ message: "x", ...(code && { code }) }] })?.status;
    expect(statusOf()).toBe(500);
    expect(statusOf("INTERNAL_SERVER_ERROR")).toBe(500);
    expect(statusOf("ComplexityException")).toBe(429);
    expect(statusOf("InvalidColumnIdException")).toBe(400);
  });
});
