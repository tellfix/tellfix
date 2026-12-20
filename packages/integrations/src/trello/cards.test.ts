import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket, TicketFile } from "../ticket.ts";
import {
  DESC_MAX,
  getTrelloCard,
  moveTrelloCard,
  parseTrelloCardUrl,
  trelloCards,
  trelloCardUrl,
  type TrelloCardsOptions,
} from "./cards.ts";

const ticket: Ticket = {
  id: "iss_1",
  createdAt: "2026-10-11T09:30:00.000Z",
  text: "Save does nothing",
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
    crop: "https://api.tellfix.app/f/crop",
    screenshot: "https://api.tellfix.app/f/shot",
  },
};

const base: TrelloCardsOptions = { token: "tr-token", listId: "list1" };

function file(name: string): TicketFile {
  return { name, contentType: "image/png", load: async () => new Uint8Array([1, 2, 3]) };
}

const created = {
  status: 200,
  body: { id: "card1", shortLink: "AbC123", shortUrl: "https://trello.com/c/AbC123", idList: "list1", closed: false },
};

type Body = Record<string, unknown>;

describe("trelloCards", () => {
  it("makes a card at the top of the list with a Markdown description and labels, and links it", async () => {
    const fetch = fakeFetch(created);
    const dest = trelloCards({ ...base, labelIds: ["lb1", "lb2", "lb1"], fetch });
    const result = await dest.deliver(ticket);

    expect(dest.kind).toBe("trello");
    expect(result).toEqual({ ok: true, externalId: "card1", url: "https://trello.com/c/AbC123" });
    const call = fetch.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://api.trello.com/1/cards");
    expect(call.headers.authorization).toBe("Bearer tr-token");
    const body = call.body as Body;
    expect(body).toMatchObject({ idList: "list1", name: "Save does nothing", pos: "top", idLabels: "lb1,lb2" });
    expect(body.desc).toContain("![Highlighted region](https://api.tellfix.app/f/crop)");
    expect(fetch.calls).toHaveLength(1);
  });

  it("leaves labels out when there are none", async () => {
    const fetch = fakeFetch(created);
    await trelloCards({ ...base, fetch }).deliver(ticket);
    expect(fetch.calls[0]!.body).not.toHaveProperty("idLabels");
  });

  it("uploads the files, the screenshot as the cover, and links Trello's copies in the description", async () => {
    const fetch = fakeFetch(
      created,
      { status: 200, body: [{ id: "a1", url: "https://trello.com/1/cards/card1/attachments/a1/download/crop.png" }] },
      { status: 200, body: { id: "a2", url: "https://trello.com/1/cards/card1/attachments/a2/download/shot.png" } },
      { status: 200, body: { id: "card1" } },
    );
    const result = await trelloCards({ ...base, fetch }).deliver({
      ...ticket,
      files: { crop: file("crop.png"), screenshot: file("shot.png") },
    });
    expect(result.ok).toBe(true);
    const [, crop, shot, update] = fetch.calls;
    expect(crop!.url).toBe("https://api.trello.com/1/cards/card1/attachments");
    const cropForm = crop!.body as FormData;
    expect((cropForm.get("file") as File).name).toBe("crop.png");
    expect(cropForm.get("setCover")).toBeNull();
    expect((shot!.body as FormData).get("setCover")).toBe("true");
    expect(update!.method).toBe("PUT");
    expect(update!.url).toBe("https://api.trello.com/1/cards/card1");
    const desc = (update!.body as Body).desc as string;
    expect(desc).toContain("https://trello.com/1/cards/card1/attachments/a1/download/crop.png");
    expect(desc).not.toContain("https://api.tellfix.app/f/crop");
  });

  it("keeps the public link of a file that won't upload, and files the card anyway", async () => {
    const fetch = fakeFetch(created, { status: 413, body: "request entity too large" });
    const result = await trelloCards({ ...base, fetch }).deliver({ ...ticket, files: { crop: file("crop.png") } });
    expect(result).toEqual({ ok: true, externalId: "card1", url: "https://trello.com/c/AbC123" });
    expect(fetch.calls).toHaveLength(2);
  });

  it("adds a webhook on the new card with sync on; a refused webhook leaves the card filed", async () => {
    const ok = fakeFetch(created, { status: 200, body: { id: "wh1" } });
    await trelloCards({ ...base, webhookUrl: "https://api.tellfix.app/webhooks/trello/conn1", fetch: ok }).deliver(
      ticket,
    );
    expect(ok.calls[1]!.url).toBe("https://api.trello.com/1/webhooks");
    expect(ok.calls[1]!.body).toMatchObject({
      callbackURL: "https://api.tellfix.app/webhooks/trello/conn1",
      idModel: "card1",
    });

    const refused = fakeFetch(created, { status: 400, body: "URL did not return 200 status code" });
    const result = await trelloCards({ ...base, webhookUrl: "https://x.test/w", fetch: refused }).deliver(ticket);
    expect(result.ok).toBe(true);
  });

  it("cuts a description longer than Trello takes", async () => {
    const fetch = fakeFetch(created);
    await trelloCards({ ...base, fetch }).deliver({ ...ticket, text: "x".repeat(DESC_MAX * 2) });
    const desc = (fetch.calls[0]!.body as Body).desc as string;
    expect(desc.length).toBeLessThanOrEqual(DESC_MAX);
    expect(desc).toContain("cut to fit");
  });

  it("returns Trello's status and message on failure", async () => {
    expect(
      await trelloCards({ ...base, fetch: fakeFetch({ status: 401, body: "invalid token" }) }).deliver(ticket),
    ).toEqual({
      ok: false,
      status: 401,
      error: "Trello rejected the token (invalid token)",
    });
    expect((await trelloCards({ ...base, fetch: fakeFetch(new Error("ECONNRESET")) }).deliver(ticket)).ok).toBe(false);
  });
});

describe("card links", () => {
  it("round-trip through the short link", () => {
    expect(trelloCardUrl("AbC123")).toBe("https://trello.com/c/AbC123");
    expect(trelloCardUrl("AbC123", "http://localhost:8786")).toBe("http://localhost:8786/c/AbC123");
    expect(parseTrelloCardUrl("https://trello.com/c/AbC123")).toBe("AbC123");
    expect(parseTrelloCardUrl("https://trello.com/b/AbC123")).toBeNull();
  });
});

describe("getTrelloCard / moveTrelloCard", () => {
  it("reads the card's list, board and whether it is archived", async () => {
    const fetch = fakeFetch({ status: 200, body: { id: "card1", idList: "l2", idBoard: "b1", closed: true } });
    expect(await getTrelloCard({ card: "AbC123", token: "t", fetch })).toEqual({
      ok: true,
      card: { id: "card1", listId: "l2", boardId: "b1", closed: true },
    });
    expect(fetch.calls[0]!.url).toBe("https://api.trello.com/1/cards/AbC123?fields=id,idList,idBoard,closed");
  });

  it("moves a card and takes it out of the archive", async () => {
    const fetch = fakeFetch({ status: 200, body: {} });
    expect(await moveTrelloCard({ card: "card1", token: "t", fetch }, { listId: "l1", closed: false })).toEqual({
      ok: true,
    });
    expect(fetch.calls[0]!.method).toBe("PUT");
    expect(fetch.calls[0]!.body).toEqual({ idList: "l1", closed: false });
  });

  it("says why it failed", async () => {
    expect(
      await getTrelloCard({
        card: "x",
        token: "t",
        fetch: fakeFetch({ status: 404, body: "The requested resource was not found." }),
      }),
    ).toEqual({
      ok: false,
      status: 404,
      error: "The requested resource was not found.",
    });
    expect(
      await moveTrelloCard(
        { card: "x", token: "t", fetch: fakeFetch({ status: 401, body: "invalid token" }) },
        { closed: false },
      ),
    ).toMatchObject({
      ok: false,
      status: 401,
    });
  });
});
