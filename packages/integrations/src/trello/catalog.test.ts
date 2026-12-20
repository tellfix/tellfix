import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { trello } from "./catalog.ts";
import { TrelloApiError } from "./client.ts";

describe("trello catalog", () => {
  it("says who the token is, as a bearer token with no API key", async () => {
    const fetch = fakeFetch({ status: 200, body: { id: "m1", username: "ada", fullName: "Ada Lovelace" } });
    expect(await trello({ token: "tok", fetch }).me()).toEqual({ id: "m1", name: "Ada Lovelace" });
    expect(fetch.calls[0]!.url).toBe("https://api.trello.com/1/members/me?fields=id,username,fullName");
    expect(fetch.calls[0]!.headers.authorization).toBe("Bearer tok");
    expect(fetch.calls[0]!.url).not.toContain("key=");
  });

  it("lists open boards by name", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: [
        { id: "b2", name: "Roadmap", closed: false },
        { id: "b1", name: "Bugs", closed: false },
        { id: "b0", name: "Old", closed: true },
      ],
    });
    expect(await trello({ token: "t", fetch }).boards()).toEqual([
      { id: "b1", name: "Bugs" },
      { id: "b2", name: "Roadmap" },
    ]);
    expect(fetch.calls[0]!.url).toBe("https://api.trello.com/1/members/me/boards?filter=open&fields=id,name,closed");
  });

  it("lists a board's open lists in its order, and its labels named first", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: [
          { id: "l2", name: "Done", pos: 300 },
          { id: "l1", name: "To do", pos: 100 },
          { id: "l0", name: "Gone", pos: 200, closed: true },
        ],
      },
      {
        status: 200,
        body: [
          { id: "g", name: "", color: "green" },
          { id: "u", name: "ux", color: "blue" },
          { id: "b", name: "bug", color: "red" },
        ],
      },
    );
    const catalog = trello({ token: "t", fetch });
    expect(await catalog.lists("b1")).toEqual([
      { id: "l1", name: "To do" },
      { id: "l2", name: "Done" },
    ]);
    expect(await catalog.labels("b1")).toEqual([
      { id: "b", name: "bug", color: "red" },
      { id: "u", name: "ux", color: "blue" },
      { id: "g", name: "", color: "green" },
    ]);
    expect(fetch.calls[0]!.url).toBe("https://api.trello.com/1/boards/b1/lists?filter=open&fields=id,name,closed,pos");
  });

  it("makes and removes webhooks", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { id: "wh1", idModel: "c1", active: true } },
      { status: 200, body: {} },
      { status: 404, body: "model not found" },
    );
    const catalog = trello({ token: "t", fetch });
    expect(
      await catalog.addWebhook({ callbackURL: "https://x.test/webhooks/trello/c", idModel: "c1", description: "d" }),
    ).toEqual({ id: "wh1" });
    expect(fetch.calls[0]!.body).toEqual({
      callbackURL: "https://x.test/webhooks/trello/c",
      idModel: "c1",
      description: "d",
    });
    expect(await catalog.deleteWebhook("wh1")).toBe(true);
    expect(fetch.calls[1]!.method).toBe("DELETE");
    expect(await catalog.deleteWebhook("wh1")).toBe(false);
  });

  it("throws Trello's own message, plain text or JSON", async () => {
    const revoked = await trello({ token: "t", fetch: fakeFetch({ status: 401, body: "invalid token" }) })
      .boards()
      .catch((e: unknown) => e);
    expect(revoked).toBeInstanceOf(TrelloApiError);
    expect((revoked as TrelloApiError).status).toBe(401);
    expect((revoked as TrelloApiError).message).toBe("Trello rejected the token (invalid token)");
    const hook = await trello({
      token: "t",
      fetch: fakeFetch({ status: 400, body: { message: "URL (x) did not return 200 status code, got 404" } }),
    })
      .addWebhook({ callbackURL: "x", idModel: "c", description: "d" })
      .catch((e: unknown) => e);
    expect((hook as Error).message).toBe("URL (x) did not return 200 status code, got 404");
  });
});
