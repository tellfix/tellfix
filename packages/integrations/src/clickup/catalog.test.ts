import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { clickup, isDoneStatus, statusesOf } from "./catalog.ts";
import { ClickupApiError } from "./client.ts";

const base = { token: "tok" };

describe("clickup catalog", () => {
  it("reads who the token is, with the token as a Bearer header", async () => {
    const fetch = fakeFetch({ status: 200, body: { user: { id: 183, username: "Ada", email: "ada@acme.test" } } });
    expect(await clickup({ ...base, fetch }).user()).toEqual({ id: "183", name: "Ada" });
    expect(fetch.calls[0]!.url).toBe("https://api.clickup.com/api/v2/user");
    expect(fetch.calls[0]!.headers.authorization).toBe("Bearer tok");
  });

  it("names a user without a username by email", async () => {
    const fetch = fakeFetch({ status: 200, body: { user: { id: 1, username: null, email: "a@b.test" } } });
    expect((await clickup({ ...base, fetch }).user()).name).toBe("a@b.test");
  });

  it("throws ClickupApiError for a rejected token", async () => {
    const fetch = fakeFetch({ status: 401, body: { err: "Token invalid", ECODE: "OAUTH_025" } });
    const err = await clickup({ ...base, fetch })
      .user()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClickupApiError);
    expect((err as ClickupApiError).status).toBe(401);
  });

  it("lists Workspaces and spaces by name, leaving archived spaces out", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: {
          teams: [
            { id: "2", name: "Zeta" },
            { id: "1", name: "Acme" },
          ],
        },
      },
      {
        status: 200,
        body: {
          spaces: [
            { id: "s2", name: "Web" },
            { id: "s1", name: "Apps" },
            { id: "s3", name: "Old", archived: true },
          ],
        },
      },
    );
    const catalog = clickup({ ...base, fetch });
    expect(await catalog.workspaces()).toEqual([
      { id: "1", name: "Acme" },
      { id: "2", name: "Zeta" },
    ]);
    expect(await catalog.spaces("1")).toEqual([
      { id: "s1", name: "Apps" },
      { id: "s2", name: "Web" },
    ]);
    expect(fetch.calls[1]!.url).toBe("https://api.clickup.com/api/v2/team/1/space?archived=false");
  });

  it("lists a space's lists: each folder's, with the folder, then the folderless ones", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: {
          folders: [
            {
              id: "f1",
              name: "Product",
              hidden: false,
              lists: [
                { id: "l1", name: "Bugs" },
                { id: "l2", name: "Old", archived: true },
              ],
            },
            { id: "f0", name: "hidden", hidden: true, lists: [{ id: "l9", name: "Folderless twin" }] },
          ],
        },
      },
      { status: 200, body: { lists: [{ id: 901, name: "Inbox" }] } },
    );
    expect(await clickup({ ...base, fetch }).lists("s1")).toEqual([
      { id: "l1", name: "Bugs", folder: { id: "f1", name: "Product" } },
      { id: "901", name: "Inbox" },
    ]);
    expect(fetch.calls.map((c) => c.url).sort()).toEqual([
      "https://api.clickup.com/api/v2/space/s1/folder?archived=false",
      "https://api.clickup.com/api/v2/space/s1/list?archived=false",
    ]);
  });

  it("reads one list with its statuses in ClickUp's order", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        id: "l1",
        name: "Bugs",
        folder: { id: "f1", name: "Product", hidden: false },
        space: { id: "s1", name: "Apps" },
        statuses: [
          { status: "complete", orderindex: 2, color: "#6bc950", type: "closed" },
          { status: "to do", orderindex: 0, color: "#d3d3d3", type: "open" },
          { status: "in review", orderindex: 1, type: "custom" },
        ],
      },
    });
    expect(await clickup({ ...base, fetch }).list("l1")).toEqual({
      id: "l1",
      name: "Bugs",
      folder: { id: "f1", name: "Product" },
      space: { id: "s1", name: "Apps" },
      statuses: [
        { name: "to do", type: "open", color: "#d3d3d3" },
        { name: "in review", type: "custom" },
        { name: "complete", type: "closed", color: "#6bc950" },
      ],
    });
  });

  it("leaves the folder out for a folderless list", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        id: "l9",
        name: "Inbox",
        folder: { id: "f0", name: "hidden", hidden: true },
        space: { id: "s1" },
        statuses: [],
      },
    });
    const list = await clickup({ ...base, fetch }).list("l9");
    expect(list.folder).toBeUndefined();
    expect(list.space).toEqual({ id: "s1", name: "s1" });
  });

  it("lists a space's tags by name, once each", async () => {
    const fetch = fakeFetch({ status: 200, body: { tags: [{ name: "ux" }, { name: "bug" }, { name: "ux" }] } });
    expect(await clickup({ ...base, fetch }).tags("s1")).toEqual([{ name: "bug" }, { name: "ux" }]);
  });

  it("adds a webhook for one list's task events and keeps ClickUp's secret", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { id: "wh-1", webhook: { id: "wh-1", endpoint: "https://x/webhooks/clickup/c/p", secret: "SECRET" } },
    });
    const hook = await clickup({ ...base, fetch }).addWebhook("108", {
      endpoint: "https://x/webhooks/clickup/c/p",
      listId: "900100",
      events: ["taskStatusUpdated", "taskDeleted"],
    });
    expect(hook).toEqual({ id: "wh-1", secret: "SECRET" });
    const call = fetch.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://api.clickup.com/api/v2/team/108/webhook");
    expect(call.body).toEqual({
      endpoint: "https://x/webhooks/clickup/c/p",
      events: ["taskStatusUpdated", "taskDeleted"],
      list_id: 900100,
    });
  });

  it("throws when ClickUp won't add the webhook or answers without a secret", async () => {
    await expect(
      clickup({ ...base, fetch: fakeFetch({ status: 400, body: { err: "Webhook already exists" } }) }).addWebhook("1", {
        endpoint: "e",
        listId: "1",
        events: [],
      }),
    ).rejects.toThrow("Webhook already exists");
    await expect(
      clickup({ ...base, fetch: fakeFetch({ status: 200, body: { id: "w", webhook: { id: "w" } } }) }).addWebhook("1", {
        endpoint: "e",
        listId: "1",
        events: [],
      }),
    ).rejects.toThrow("unexpected webhook");
  });

  it("deletes a webhook, and says when ClickUp has none by that id", async () => {
    const fetch = fakeFetch(
      { status: 200, body: {} },
      { status: 404, body: { err: "Webhook not found" } },
      { status: 500, body: null },
    );
    const catalog = clickup({ ...base, fetch });
    expect(await catalog.deleteWebhook("wh-1")).toBe(true);
    expect(fetch.calls[0]!.method).toBe("DELETE");
    expect(fetch.calls[0]!.url).toBe("https://api.clickup.com/api/v2/webhook/wh-1");
    expect(await catalog.deleteWebhook("wh-2")).toBe(false);
    await expect(catalog.deleteWebhook("wh-3")).rejects.toBeInstanceOf(ClickupApiError);
  });

  it("lists the webhooks the token's user made in a Workspace", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        webhooks: [
          { id: "w1", endpoint: "https://x/1" },
          { id: "w2" },
          { id: "w3", endpoint: "https://x/3", health: { status: "active", fail_count: 0 } },
          { id: "w4", endpoint: "https://x/4", health: { status: "suspended", fail_count: 100 } },
        ],
      },
    });
    expect(await clickup({ ...base, fetch }).webhooks("108")).toEqual([
      { id: "w1", endpoint: "https://x/1", active: true },
      { id: "w3", endpoint: "https://x/3", active: true },
      { id: "w4", endpoint: "https://x/4", active: false },
    ]);
  });
});

describe("statusesOf", () => {
  it("counts a type it doesn't know as custom", () => {
    expect(statusesOf([{ status: "shipped", type: "archived", orderindex: 0 }])).toEqual([
      { name: "shipped", type: "custom" },
    ]);
  });

  it("finishes in closed and done statuses only", () => {
    expect(isDoneStatus("closed")).toBe(true);
    expect(isDoneStatus("done")).toBe(true);
    expect(isDoneStatus("open")).toBe(false);
    expect(isDoneStatus("custom")).toBe(false);
    expect(isDoneStatus(undefined)).toBe(false);
  });
});
