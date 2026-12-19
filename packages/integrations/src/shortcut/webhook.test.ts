import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { shortcutStoriesMoved, verifyShortcutSignature } from "./webhook.ts";

const secret = "sc-webhook-secret";
const body = JSON.stringify({ id: "e-1", version: "v1", actions: [] });
const sign = (s: string, b: string) => createHmac("sha256", s).update(b).digest("hex");

describe("verifyShortcutSignature", () => {
  it("accepts the signature Shortcut sends: bare hex HMAC-SHA256 of the body", async () => {
    expect(await verifyShortcutSignature(body, sign(secret, body), secret)).toBe(true);
    expect(await verifyShortcutSignature(body, sign(secret, body).toUpperCase(), secret)).toBe(true);
  });

  it("rejects a wrong secret, a tampered body, and a missing or malformed header", async () => {
    expect(await verifyShortcutSignature(body, sign("other", body), secret)).toBe(false);
    expect(await verifyShortcutSignature(`${body} `, sign(secret, body), secret)).toBe(false);
    expect(await verifyShortcutSignature(body, null, secret)).toBe(false);
    expect(await verifyShortcutSignature(body, undefined, secret)).toBe(false);
    expect(await verifyShortcutSignature(body, `sha256=${sign(secret, body)}`, secret)).toBe(false);
    expect(await verifyShortcutSignature(body, "nothex", secret)).toBe(false);
  });

  it("rejects everything when the secret is empty", async () => {
    expect(await verifyShortcutSignature(body, sign("", body), "")).toBe(false);
  });
});

describe("shortcutStoriesMoved", () => {
  it("finds the stories whose workflow state changed, once each", () => {
    const payload = {
      id: "e-1",
      version: "v1",
      member_id: "m-1",
      actions: [
        {
          id: 1495,
          entity_type: "story",
          action: "update",
          name: "Save does nothing",
          changes: { workflow_state_id: { new: 500000013, old: 500000011 }, started: { new: true, old: false } },
        },
        { id: 1495, entity_type: "story", action: "update", changes: { workflow_state_id: { new: 1, old: 2 } } },
        { id: 1496, entity_type: "story", action: "update", changes: { name: { new: "a", old: "b" } } },
        { id: 1497, entity_type: "story", action: "create", changes: { workflow_state_id: { new: 1 } } },
        { id: 9, entity_type: "epic", action: "update", changes: { workflow_state_id: { new: 1, old: 2 } } },
        { id: "x", entity_type: "story", action: "update", changes: { workflow_state_id: { new: 1, old: 2 } } },
      ],
      references: [{ id: 500000013, entity_type: "workflow-state", name: "Done" }],
    };
    expect(shortcutStoriesMoved(payload)).toEqual([1495]);
  });

  it("is empty for anything else", () => {
    expect(shortcutStoriesMoved(null)).toEqual([]);
    expect(shortcutStoriesMoved({ actions: "nope" })).toEqual([]);
    expect(shortcutStoriesMoved([])).toEqual([]);
  });
});
