import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { verifyLinearSignature } from "./webhook.ts";

const SECRET = "lin_wh_secret";
const NOW = 1_765_000_000_000;
const sign = (body: string, secret = SECRET) => createHmac("sha256", secret).update(body).digest("hex");
const body = (ts: unknown) =>
  JSON.stringify({ action: "update", type: "Issue", data: { id: "i" }, webhookTimestamp: ts });

describe("verifyLinearSignature", () => {
  it("accepts the HMAC of the raw body, sent within a minute", async () => {
    const raw = body(NOW - 30_000);
    expect(await verifyLinearSignature(raw, sign(raw), SECRET, () => NOW)).toBe(true);
    expect(await verifyLinearSignature(raw, sign(raw).toUpperCase(), SECRET, () => NOW)).toBe(true);
  });

  it("refuses another secret, another body, a missing or malformed signature, or no secret", async () => {
    const raw = body(NOW);
    expect(await verifyLinearSignature(raw, sign(raw, "other"), SECRET, () => NOW)).toBe(false);
    expect(await verifyLinearSignature(`${raw} `, sign(raw), SECRET, () => NOW)).toBe(false);
    expect(await verifyLinearSignature(raw, undefined, SECRET, () => NOW)).toBe(false);
    expect(await verifyLinearSignature(raw, "sha256=abc", SECRET, () => NOW)).toBe(false);
    expect(await verifyLinearSignature(raw, sign(raw, ""), "", () => NOW)).toBe(false);
  });

  it("refuses a replay: a timestamp over a minute away, or none", async () => {
    for (const ts of [NOW - 61_000, NOW + 61_000, undefined, String(NOW)]) {
      const raw = body(ts);
      expect(await verifyLinearSignature(raw, sign(raw), SECRET, () => NOW)).toBe(false);
    }
    const notJson = "not json";
    expect(await verifyLinearSignature(notJson, sign(notJson), SECRET, () => NOW)).toBe(false);
  });
});
