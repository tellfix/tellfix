import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { verifyHmacSha256Hex } from "./hmac.ts";

const secret = "hmac-test-secret";
const payload = '{"event":"updated","id":"123"}';
const sign = (s: string, body: string) => createHmac("sha256", s).update(body).digest("hex");

describe("verifyHmacSha256Hex", () => {
  it("accepts valid lowercase and uppercase hex signatures", async () => {
    const hex = sign(secret, payload);
    expect(await verifyHmacSha256Hex(secret, payload, hex)).toBe(true);
    expect(await verifyHmacSha256Hex(secret, payload, hex.toUpperCase())).toBe(true);
  });

  it("rejects a wrong secret or tampered payload", async () => {
    const hex = sign(secret, payload);
    expect(await verifyHmacSha256Hex("other", payload, hex)).toBe(false);
    expect(await verifyHmacSha256Hex(secret, `${payload} `, hex)).toBe(false);
  });

  it("rejects malformed hex signatures and does not trim surrounding whitespace", async () => {
    const hex = sign(secret, payload);
    expect(await verifyHmacSha256Hex(secret, payload, "")).toBe(false);
    expect(await verifyHmacSha256Hex(secret, payload, "nothex")).toBe(false);
    expect(await verifyHmacSha256Hex(secret, payload, hex.slice(0, 62))).toBe(false);
    expect(await verifyHmacSha256Hex(secret, payload, `${hex}00`)).toBe(false);
    expect(await verifyHmacSha256Hex(secret, payload, `sha256=${hex}`)).toBe(false);
    expect(await verifyHmacSha256Hex(secret, payload, ` ${hex} `)).toBe(false);
  });

  it("rejects everything when the secret is empty", async () => {
    expect(await verifyHmacSha256Hex("", payload, sign("", payload))).toBe(false);
  });
});
