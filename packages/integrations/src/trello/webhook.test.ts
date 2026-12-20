import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { trelloCardEvent, verifyTrelloSignature } from "./webhook.ts";

const secret = "trello-oauth2-client-secret";
const callback = "https://app.tellfix.app/webhooks/trello/conn_1";
const body = JSON.stringify({
  action: {
    type: "updateCard",
    data: {
      card: { id: "5f1c0ffee", shortLink: "AbC123", idList: "list-done", name: "Save does nothing" },
      listBefore: { id: "list-todo", name: "To do" },
      listAfter: { id: "list-done", name: "Done" },
      old: { idList: "list-todo" },
    },
  },
  model: { id: "5f1c0ffee" },
  webhook: { id: "wh-1", idModel: "5f1c0ffee", callbackURL: callback },
});
// Trello's own recipe: base64 HMAC-SHA1 of the body and then the callback URL.
const sign = (key: string, raw: string, url = callback) =>
  createHmac("sha1", key)
    .update(raw + url)
    .digest("base64");

describe("verifyTrelloSignature", () => {
  it("accepts Trello's signature: base64 HMAC-SHA1 of the body plus the callback URL, keyed with the client secret", async () => {
    expect(await verifyTrelloSignature(body, callback, sign(secret, body), secret)).toBe(true);
    expect(await verifyTrelloSignature(body, callback, ` ${sign(secret, body)} `, secret)).toBe(true);
  });

  it("rejects another secret, a tampered body, another callback URL, and a missing or malformed header", async () => {
    expect(await verifyTrelloSignature(body, callback, sign("other", body), secret)).toBe(false);
    expect(await verifyTrelloSignature(`${body} `, callback, sign(secret, body), secret)).toBe(false);
    // Signed for another connection's address: not this one's.
    expect(await verifyTrelloSignature(body, callback, sign(secret, body, `${callback}x`), secret)).toBe(false);
    expect(await verifyTrelloSignature(body, callback, null, secret)).toBe(false);
    expect(await verifyTrelloSignature(body, callback, undefined, secret)).toBe(false);
    expect(await verifyTrelloSignature(body, callback, "not base64!", secret)).toBe(false);
    expect(
      await verifyTrelloSignature(
        body,
        callback,
        createHmac("sha256", secret)
          .update(body + callback)
          .digest("base64"),
        secret,
      ),
    ).toBe(false);
  });

  it("rejects everything when the secret is empty", async () => {
    expect(await verifyTrelloSignature(body, callback, sign("", body), "")).toBe(false);
  });
});

describe("trelloCardEvent", () => {
  it("reads the card and webhook from a list move", () => {
    expect(trelloCardEvent(JSON.parse(body))).toEqual({
      cardId: "5f1c0ffee",
      shortLink: "AbC123",
      type: "updateCard",
      webhookId: "wh-1",
    });
  });

  it("takes archiving and moving boards too", () => {
    const archived = {
      action: { type: "updateCard", data: { card: { id: "c1", closed: true }, old: { closed: false } } },
    };
    expect(trelloCardEvent(archived)).toEqual({ cardId: "c1", type: "updateCard" });
    expect(trelloCardEvent({ action: { type: "moveCardFromBoard", data: { card: { id: "c1" } } } })?.type).toBe(
      "moveCardFromBoard",
    );
  });

  it("ignores everything else", () => {
    expect(trelloCardEvent({ action: { type: "commentCard", data: { card: { id: "c1" } } } })).toBeNull();
    expect(trelloCardEvent({ action: { type: "updateCard", data: {} } })).toBeNull();
    expect(trelloCardEvent({ action: "updateCard" })).toBeNull();
    expect(trelloCardEvent(null)).toBeNull();
  });
});
