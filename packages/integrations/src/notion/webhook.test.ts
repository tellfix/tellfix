import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { notionPropertiesEvent, notionVerificationToken, verifyNotionSignature } from "./webhook.ts";

const TOKEN = "secret_abc123";
const sign = (raw: string, key = TOKEN) => `sha256=${createHmac("sha256", key).update(raw).digest("hex")}`;

describe("Notion webhooks", () => {
  it("finds the verification token in the request that verifies a subscription, and nowhere else", () => {
    expect(notionVerificationToken({ verification_token: TOKEN })).toBe(TOKEN);
    expect(notionVerificationToken({ verification_token: TOKEN, type: "page.created" })).toBeNull();
    expect(notionVerificationToken({ verification_token: "bad\nline" })).toBeNull();
    expect(notionVerificationToken({})).toBeNull();
    expect(notionVerificationToken("x")).toBeNull();
  });

  it("checks X-Notion-Signature: sha256= and the HMAC-SHA256 of the raw body, keyed with the verification token", async () => {
    const raw = JSON.stringify({ type: "page.properties_updated", entity: { id: "p", type: "page" } });
    expect(await verifyNotionSignature(raw, sign(raw), TOKEN)).toBe(true);
    expect(await verifyNotionSignature(raw, sign(raw).toUpperCase().replace("SHA256", "sha256"), TOKEN)).toBe(true);
    expect(await verifyNotionSignature(`${raw} `, sign(raw), TOKEN)).toBe(false);
    expect(await verifyNotionSignature(raw, sign(raw, "secret_other"), TOKEN)).toBe(false);
    expect(await verifyNotionSignature(raw, sign(raw).slice("sha256=".length), TOKEN)).toBe(false);
    expect(await verifyNotionSignature(raw, null, TOKEN)).toBe(false);
    expect(await verifyNotionSignature(raw, sign(raw), "")).toBe(false);
  });

  it("reads the page and workspace from a properties event, and ignores every other event", () => {
    const event = {
      id: "e1",
      timestamp: "2026-12-16T10:00:00.000Z",
      workspace_id: "w-1",
      workspace_name: "Acme",
      subscription_id: "s1",
      integration_id: "i1",
      type: "page.properties_updated",
      authors: [{ id: "u1", type: "person" }],
      attempt_number: 1,
      entity: { id: "1429989fe8ac4effbc8f57f56486db54", type: "page" },
      data: { parent: { id: "ds", type: "data_source" }, updated_properties: ["XGe%40"] },
    };
    expect(notionPropertiesEvent(event)).toEqual({
      pageId: "1429989f-e8ac-4eff-bc8f-57f56486db54",
      workspaceId: "w-1",
    });
    expect(notionPropertiesEvent({ ...event, type: "page.content_updated" })).toBeNull();
    expect(notionPropertiesEvent({ ...event, entity: { id: "x", type: "page" } })).toBeNull();
    expect(notionPropertiesEvent({ ...event, entity: { ...event.entity, type: "database" } })).toBeNull();
    expect(notionPropertiesEvent({ ...event, workspace_id: undefined })).toBeNull();
  });
});
