import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { asana } from "./catalog.ts";
import { AsanaApiError } from "./client.ts";

describe("asana catalog", () => {
  it("says who the token is, as a bearer token", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { data: { gid: "111", name: "Ada Lovelace", email: "ada@example.com" } },
    });
    expect(await asana({ token: "tok", fetch }).me()).toEqual({ id: "111", name: "Ada Lovelace" });
    expect(fetch.calls[0]!.url).toBe("https://app.asana.com/api/1.0/users/me?opt_fields=name,email");
    expect(fetch.calls[0]!.headers.authorization).toBe("Bearer tok");
  });

  it("lists workspaces by name, following every page", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: { data: [{ gid: "2", name: "Zeta" }], next_page: { offset: "eyJ0", path: "/workspaces?offset=eyJ0" } },
      },
      { status: 200, body: { data: [{ gid: "1", name: "Acme" }], next_page: null } },
    );
    expect(await asana({ token: "t", fetch }).workspaces()).toEqual([
      { id: "1", name: "Acme" },
      { id: "2", name: "Zeta" },
    ]);
    expect(fetch.calls[0]!.url).toBe("https://app.asana.com/api/1.0/workspaces?opt_fields=name&limit=100");
    expect(fetch.calls[1]!.url).toBe("https://app.asana.com/api/1.0/workspaces?opt_fields=name&limit=100&offset=eyJ0");
  });

  it("lists a workspace's projects that aren't archived, and a project's sections in order", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: {
          data: [
            { gid: "p2", name: "Website", archived: false },
            { gid: "p1", name: "Bugs", archived: false },
            { gid: "p0", name: "Old", archived: true },
          ],
        },
      },
      {
        status: 200,
        body: {
          data: [
            { gid: "s1", name: "Inbox" },
            { gid: "s2", name: "Ideas" },
          ],
        },
      },
    );
    const catalog = asana({ token: "t", fetch });
    expect(await catalog.projects("w 1")).toEqual([
      { id: "p1", name: "Bugs" },
      { id: "p2", name: "Website" },
    ]);
    expect(fetch.calls[0]!.url).toBe(
      "https://app.asana.com/api/1.0/workspaces/w%201/projects?archived=false&opt_fields=name,archived&limit=100",
    );
    expect(await catalog.sections("p1")).toEqual([
      { id: "s1", name: "Inbox" },
      { id: "s2", name: "Ideas" },
    ]);
  });

  it("reads a project with its workspace", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { data: { gid: "p1", name: "Bugs", archived: true, workspace: { gid: "w1" } } },
    });
    expect(await asana({ token: "t", fetch }).project("p1")).toEqual({
      id: "p1",
      name: "Bugs",
      workspaceId: "w1",
      archived: true,
    });
  });

  it("throws Asana's own message, and its status", async () => {
    const fetch = fakeFetch({ status: 401, body: { errors: [{ message: "Not Authorized" }] } });
    const err = await asana({ token: "t", fetch })
      .me()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AsanaApiError);
    expect((err as AsanaApiError).status).toBe(401);
    expect((err as AsanaApiError).message).toBe("Asana rejected the token (Not Authorized)");
  });

  it("makes a webhook with filters, and takes the handshake's secret from the answer", async () => {
    const fetch = fakeFetch({
      status: 201,
      body: { data: { gid: "wh1", active: false, target: "https://x/hook" }, "X-Hook-Secret": "b537207f20cb" },
    });
    const filters = [{ resource_type: "task", action: "changed", fields: ["completed"] }];
    expect(
      await asana({ token: "t", fetch }).addWebhook({ resource: "p1", target: "https://x/hook", filters }),
    ).toEqual({
      id: "wh1",
      secret: "b537207f20cb",
    });
    expect(fetch.calls[0]!.method).toBe("POST");
    expect(fetch.calls[0]!.body).toEqual({ data: { resource: "p1", target: "https://x/hook", filters } });
  });

  it("refuses a made webhook with no secret, and throws when Asana won't make it", async () => {
    const catalog = (status: number, body: unknown) => asana({ token: "t", fetch: fakeFetch({ status, body }) });
    await expect(
      catalog(201, { data: { gid: "wh1" } }).addWebhook({ resource: "p1", target: "https://x" }),
    ).rejects.toThrow("unexpected webhook");
    await expect(
      catalog(400, {
        errors: [{ message: "The remote server did not respond with the handshake secret." }],
      }).addWebhook({
        resource: "p1",
        target: "https://x",
      }),
    ).rejects.toThrow("handshake secret");
  });

  it("lists a workspace's webhooks, and removes one, a missing one resolving false", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: { data: [{ gid: "wh1", target: "https://x/a", resource: { gid: "p1" }, active: true }, { gid: "bad" }] },
      },
      { status: 200, body: { data: {} } },
      { status: 404, body: { errors: [{ message: "Unknown object" }] } },
    );
    const catalog = asana({ token: "t", fetch });
    expect(await catalog.webhooks("w1")).toEqual([
      { id: "wh1", target: "https://x/a", resourceId: "p1", active: true },
    ]);
    expect(fetch.calls[0]!.url).toBe(
      "https://app.asana.com/api/1.0/webhooks?workspace=w1&opt_fields=target,resource,active&limit=100",
    );
    expect(await catalog.deleteWebhook("wh1")).toBe(true);
    expect(fetch.calls[1]).toMatchObject({ method: "DELETE", url: "https://app.asana.com/api/1.0/webhooks/wh1" });
    expect(await catalog.deleteWebhook("wh1")).toBe(false);
  });
});
