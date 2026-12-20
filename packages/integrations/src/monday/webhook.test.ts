import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { mondayChallenge, mondayStatusEvent, verifyMondayJwt } from "./webhook.ts";

const secret = "monday-signing-secret";
const b64 = (v: object | string) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

/** A JWT as monday signs one: HS256 with the app's Signing Secret. */
function jwt(claims: object, key = secret, header: object = { alg: "HS256", typ: "JWT" }) {
  const head = `${b64(header)}.${b64(claims)}`;
  return `${head}.${createHmac("sha256", key).update(head).digest("base64url")}`;
}

const NOW = 1_800_000_000_000;
const claims = {
  accountId: 9001,
  userId: 77,
  aud: "https://api.tellfix.app/webhooks/monday/c/p",
  iat: NOW / 1000 - 5,
  exp: NOW / 1000 + 60,
};

describe("verifyMondayJwt", () => {
  it("accepts a token signed with the Signing Secret, with or without Bearer, and gives its claims", async () => {
    const token = jwt(claims);
    expect(await verifyMondayJwt(token, secret, { now: NOW })).toMatchObject({ accountId: "9001", userId: "77" });
    expect(await verifyMondayJwt(`Bearer ${token}`, secret, { now: NOW })).toMatchObject({ accountId: "9001" });
  });

  it("rejects another secret, a changed claim, an expired token, alg none, and junk", async () => {
    expect(await verifyMondayJwt(jwt(claims, "other"), secret, { now: NOW })).toBeNull();
    const [h, , s] = jwt(claims).split(".");
    expect(await verifyMondayJwt(`${h}.${b64({ ...claims, accountId: 1 })}.${s}`, secret, { now: NOW })).toBeNull();
    expect(await verifyMondayJwt(jwt({ ...claims, exp: NOW / 1000 - 600 }), secret, { now: NOW })).toBeNull();
    expect(await verifyMondayJwt(`${b64({ alg: "none" })}.${b64(claims)}.`, secret, { now: NOW })).toBeNull();
    expect(await verifyMondayJwt(jwt(claims, secret, { alg: "HS512" }), secret, { now: NOW })).toBeNull();
    expect(await verifyMondayJwt("a.b", secret, { now: NOW })).toBeNull();
    expect(await verifyMondayJwt(undefined, secret, { now: NOW })).toBeNull();
    expect(await verifyMondayJwt(jwt(claims), "", { now: NOW })).toBeNull();
  });

  it("rejects a token with no exp, or issued in the future", async () => {
    const { exp: _exp, ...forever } = claims;
    expect(await verifyMondayJwt(jwt(forever), secret, { now: NOW })).toBeNull();
    expect(
      await verifyMondayJwt(jwt({ ...claims, iat: NOW / 1000 + 3600, exp: NOW / 1000 + 4000 }), secret, { now: NOW }),
    ).toBeNull();
  });

  it("checks aud against the address the event came to", async () => {
    const token = jwt(claims);
    expect(await verifyMondayJwt(token, secret, { now: NOW, audience: claims.aud })).toMatchObject({
      accountId: "9001",
    });
    expect(await verifyMondayJwt(token, secret, { now: NOW, audience: `${claims.aud}/` })).toMatchObject({
      accountId: "9001",
    });
    expect(
      await verifyMondayJwt(token, secret, { now: NOW, audience: "https://api.tellfix.app/webhooks/monday/c/other" }),
    ).toBeNull();
    const { aud: _aud, ...noAud } = claims;
    expect(await verifyMondayJwt(jwt(noAud), secret, { now: NOW, audience: claims.aud })).toBeNull();
  });
});

describe("mondayChallenge", () => {
  it("is the challenge a new webhook is checked with, and nothing for an event", () => {
    expect(mondayChallenge({ challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P" })).toBe(
      "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P",
    );
    expect(mondayChallenge({ event: { type: "update_column_value" } })).toBeNull();
    expect(mondayChallenge(null)).toBeNull();
  });
});

describe("mondayStatusEvent", () => {
  it("reads the board, item and column from a status change, as monday sends it", () => {
    const payload = {
      event: {
        app: "monday",
        type: "update_column_value",
        triggerTime: "2026-12-16T10:00:00.000Z",
        subscriptionId: 73759690,
        userId: 77,
        originalTriggerUuid: null,
        boardId: 4001,
        groupId: "topics",
        pulseId: 5001,
        pulseName: "Checkout fails",
        columnId: "status",
        columnType: "color",
        columnTitle: "Status",
        value: { label: { index: 1, text: "Done", style: { color: "#00c875", border: "#00b461" } }, post_id: null },
        previousValue: null,
        changedAt: 1734343200.1,
        isTopGroup: true,
        triggerUuid: "4d2b",
      },
    };
    expect(mondayStatusEvent(payload)).toEqual({ boardId: "4001", itemId: "5001", columnId: "status" });
  });

  it("ignores other events and other column types", () => {
    expect(mondayStatusEvent({ event: { type: "create_pulse", boardId: 1, pulseId: 2 } })).toBeNull();
    expect(
      mondayStatusEvent({
        event: { type: "update_column_value", boardId: 1, pulseId: 2, columnId: "text", columnType: "text" },
      }),
    ).toBeNull();
    expect(mondayStatusEvent({ challenge: "x" })).toBeNull();
  });
});
