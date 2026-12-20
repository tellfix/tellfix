import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { folderTree, wrike } from "./catalog.ts";

const apiBase = "https://www.wrike.com/api/v4";

describe("wrike catalog", () => {
  it("lists the spaces that aren't archived, by name", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        kind: "spaces",
        data: [
          { id: "SP2", title: "Marketing", archived: false },
          { id: "SP1", title: "Engineering", archived: false },
          { id: "SP3", title: "Old", archived: true },
        ],
      },
    });
    expect(await wrike({ token: "t", apiBase, fetch }).spaces()).toEqual([
      { id: "SP1", name: "Engineering" },
      { id: "SP2", name: "Marketing" },
    ]);
    expect(fetch.calls[0]!.url).toBe(`${apiBase}/spaces`);
  });

  it("lists a space's folders and projects by path, in the tree's order", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        kind: "folderTree",
        data: [
          { id: "SP1", title: "Engineering", scope: "WsFolder", space: true, childIds: ["F1", "P1"] },
          { id: "F1", title: "Web", scope: "WsFolder", childIds: ["F2"] },
          { id: "F2", title: "Bugs", scope: "WsFolder", childIds: [] },
          { id: "P1", title: "Launch", scope: "WsFolder", childIds: [], project: { status: "Green", ownerIds: [] } },
          { id: "RB", title: "Recycle Bin", scope: "RbRoot", childIds: [] },
        ],
      },
    });
    expect(await wrike({ token: "t", apiBase, fetch }).folders("SP1")).toEqual([
      { id: "F1", name: "Web", project: false },
      { id: "F2", name: "Web / Bugs", project: false, parentId: "F1" },
      { id: "P1", name: "Launch", project: true },
    ]);
    expect(fetch.calls[0]!.url).toBe(`${apiBase}/spaces/SP1/folders`);
  });

  it("places folders even without the space's own entry", () => {
    expect(
      folderTree(
        [
          { id: "F1", title: "Web", scope: "WsFolder", childIds: ["F2"] },
          { id: "F2", title: "Bugs", scope: "WsFolder" },
          { id: "F9", title: "Loose", scope: "WsFolder" },
        ],
        "SP1",
      ),
    ).toEqual([
      { id: "F1", name: "Web", project: false },
      { id: "F2", name: "Web / Bugs", project: false, parentId: "F1" },
      { id: "F9", name: "Loose", project: false },
    ]);
  });

  it("reads the account's and the space's workflows, once each", async () => {
    const status = (id: string, group: string, standard = true) => ({
      id,
      name: id,
      group,
      standard,
      hidden: false,
      color: "Blue",
      standardName: false,
    });
    const fetch = fakeFetch(
      {
        status: 200,
        body: {
          kind: "workflows",
          data: [{ id: "W1", name: "Default", customStatuses: [status("S1", "Active"), status("S2", "Completed")] }],
        },
      },
      {
        status: 200,
        body: {
          kind: "workflows",
          data: [
            { id: "W1", name: "Default", customStatuses: [] },
            { id: "W2", name: "Bugs", customStatuses: [status("S3", "Cancelled")] },
          ],
        },
      },
    );
    const flows = await wrike({ token: "t", apiBase, fetch }).workflows("SP1");
    expect(flows.map((w) => w.id)).toEqual(["W1", "W2"]);
    expect(flows[0]!.statuses.map((s) => s.group)).toEqual(["Active", "Completed"]);
    expect(fetch.calls.map((c) => c.url)).toEqual([`${apiBase}/workflows`, `${apiBase}/spaces/SP1/workflows`]);
  });

  it("makes a folder webhook for status changes, signed with the secret", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        kind: "webhooks",
        data: [{ id: "WH1", accountId: "A", folderId: "F1", hookUrl: "https://x", status: "Active" }],
      },
    });
    expect(
      await wrike({ token: "t", apiBase, fetch }).addWebhook(
        "F1",
        "https://api.tellfix.app/webhooks/wrike/c/p/k",
        "sec",
      ),
    ).toEqual({ id: "WH1" });
    const call = fetch.calls[0]!;
    expect(call).toMatchObject({ method: "POST", url: `${apiBase}/folders/F1/webhooks` });
    expect(Object.fromEntries(new URLSearchParams(call.body as string))).toEqual({
      hookUrl: "https://api.tellfix.app/webhooks/wrike/c/p/k",
      secret: "sec",
      events: "[TaskStatusChanged]",
      recursive: "true",
    });
  });

  it("reads a webhook's state, turns a suspended one back on, and deletes", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { kind: "webhooks", data: [{ id: "WH1", hookUrl: "https://x", status: "Suspended" }] } },
      { status: 404, body: { error: "resource_not_found" } },
      { status: 200, body: { kind: "webhooks", data: [{ id: "WH1", hookUrl: "https://x", status: "Active" }] } },
      { status: 200, body: { kind: "webhooks", data: [] } },
      { status: 404, body: { error: "resource_not_found" } },
    );
    const catalog = wrike({ token: "t", apiBase, fetch });
    expect(await catalog.webhook("WH1")).toEqual({ id: "WH1", hookUrl: "https://x", active: false });
    expect(await catalog.webhook("WH9")).toBeNull();
    await catalog.activateWebhook("WH1");
    expect(fetch.calls[2]).toMatchObject({ method: "PUT", url: `${apiBase}/webhooks/WH1`, body: "status=Active" });
    expect(await catalog.deleteWebhook("WH1")).toBe(true);
    expect(await catalog.deleteWebhook("WH1")).toBe(false);
  });
});
