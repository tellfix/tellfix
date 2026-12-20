import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { shortcut } from "./catalog.ts";
import { ShortcutApiError } from "./client.ts";

const token = "sc-token";

describe("shortcut catalog", () => {
  it("reads the token's workspace and member", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        id: "m-1",
        name: "Ana Lima",
        mention_name: "ana",
        workspace2: { id: "ws-1", name: "Acme", url_slug: "acme" },
      },
    });
    expect(await shortcut({ token, fetch }).workspace()).toEqual({
      id: "ws-1",
      name: "Acme",
      slug: "acme",
      member: { id: "m-1", name: "Ana Lima" },
    });
    expect(fetch.calls[0]).toMatchObject({
      method: "GET",
      url: "https://api.app.shortcut.com/api/v3/member",
      headers: { "shortcut-token": token },
    });
  });

  it("throws Shortcut's status for a rejected token", async () => {
    const fetch = fakeFetch({ status: 401, body: { message: "Unauthorized" } });
    const err = await shortcut({ token, fetch })
      .workspace()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ShortcutApiError);
    expect(err).toMatchObject({ status: 401, message: "Unauthorized" });
  });

  it("lists workflows by name with their states in order, leaving out what it can't read", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: [
        {
          id: 2,
          name: "Engineering",
          default_state_id: 21,
          states: [
            { id: 23, name: "Done", type: "done", position: 3 },
            { id: 21, name: "Ready", type: "unstarted", position: 1 },
            { id: 22, name: "In Progress", type: "started", position: 2 },
            { id: 24, name: "Odd", type: "mystery", position: 4 },
          ],
        },
        { id: 1, name: "Design", default_state_id: 11, states: [] },
        { name: "No id" },
      ],
    });
    expect(await shortcut({ token, fetch }).workflows()).toEqual([
      { id: 1, name: "Design", defaultStateId: 11, states: [] },
      {
        id: 2,
        name: "Engineering",
        defaultStateId: 21,
        states: [
          { id: 21, name: "Ready", type: "unstarted" },
          { id: 22, name: "In Progress", type: "started" },
          { id: 23, name: "Done", type: "done" },
        ],
      },
    ]);
  });

  it("reads one workflow, and throws a 404 for one that's gone", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { id: 2, name: "Engineering", default_state_id: 21, states: [] } },
      { status: 404, body: { message: "Resource not found" } },
    );
    const catalog = shortcut({ token, fetch });
    expect(await catalog.workflow(2)).toMatchObject({ id: 2, name: "Engineering" });
    expect(fetch.calls[0]!.url).toBe("https://api.app.shortcut.com/api/v3/workflows/2");
    await expect(catalog.workflow(3)).rejects.toMatchObject({ status: 404 });
  });

  it("lists teams and labels that aren't archived, by name", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: [
          { id: "g-2", name: "Web", archived: false, workflow_ids: [2] },
          { id: "g-1", name: "Old", archived: true, workflow_ids: [] },
          { id: "g-3", name: "Apps", archived: false },
        ],
      },
      {
        status: 200,
        body: [
          { id: 5, name: "tellfix", archived: false },
          { id: 6, name: "bug", archived: true },
          { id: 4, name: "feedback" },
        ],
      },
    );
    const catalog = shortcut({ token, fetch });
    expect(await catalog.groups()).toEqual([
      { id: "g-3", name: "Apps", workflowIds: [] },
      { id: "g-2", name: "Web", workflowIds: [2] },
    ]);
    expect(fetch.calls[0]!.url).toBe("https://api.app.shortcut.com/api/v3/groups?archived=false");
    expect(await catalog.labels()).toEqual([
      { id: 4, name: "feedback" },
      { id: 5, name: "tellfix" },
    ]);
  });

  it("adds a webhook with an admin's token, and says when Shortcut won't", async () => {
    const fetch = fakeFetch(
      { status: 204 },
      { status: 403, body: { message: "Forbidden" } },
      { status: 401, body: {} },
    );
    const catalog = shortcut({ token, fetch });
    expect(await catalog.addWebhook("https://api.tellfix.app/webhooks/shortcut/c1", "s3cret")).toBe(true);
    expect(fetch.calls[0]).toMatchObject({
      method: "POST",
      url: "https://api.app.shortcut.com/api/v3/integrations/webhook",
      body: { webhook_url: "https://api.tellfix.app/webhooks/shortcut/c1", secret: "s3cret" },
    });
    expect(await catalog.addWebhook("https://x/y", "s")).toBe(false);
    await expect(catalog.addWebhook("https://x/y", "s")).rejects.toMatchObject({ status: 401 });
  });
});
