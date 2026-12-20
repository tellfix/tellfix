import { describe, expect, it } from "vitest";

import { signZendeskWebhook, verifyZendeskSignature, zendeskTicketEvent } from "./webhook.ts";

const body = JSON.stringify({ ticket_id: "42" });
const at = "2026-12-19T10:00:00Z";
const now = Date.parse(at);

describe("verifyZendeskSignature", () => {
  it("takes Zendesk's signature over the timestamp and body", async () => {
    const sig = await signZendeskWebhook(body, at, "s3cret");
    expect(await verifyZendeskSignature(body, sig, at, "s3cret", now)).toBe(true);
  });

  it("refuses another body, timestamp or secret, and a missing header", async () => {
    const sig = await signZendeskWebhook(body, at, "s3cret");
    expect(await verifyZendeskSignature(`${body} `, sig, at, "s3cret", now)).toBe(false);
    expect(await verifyZendeskSignature(body, sig, "2026-12-19T10:00:01Z", "s3cret", now)).toBe(false);
    expect(await verifyZendeskSignature(body, sig, at, "other", now)).toBe(false);
    expect(await verifyZendeskSignature(body, null, at, "s3cret", now)).toBe(false);
    expect(await verifyZendeskSignature(body, sig, null, "s3cret", now)).toBe(false);
    expect(await verifyZendeskSignature(body, "not base64!", at, "s3cret", now)).toBe(false);
  });

  it("refuses a request signed too long ago, so it can't be replayed", async () => {
    const sig = await signZendeskWebhook(body, at, "s3cret");
    expect(await verifyZendeskSignature(body, sig, at, "s3cret", now + 11 * 60_000)).toBe(false);
  });
});

describe("zendeskTicketEvent", () => {
  it("reads the ticket id the trigger sends", () => {
    expect(zendeskTicketEvent({ ticket_id: "42" })).toEqual({ ticketId: "42" });
    expect(zendeskTicketEvent({ ticket_id: 42 })).toEqual({ ticketId: "42" });
    expect(zendeskTicketEvent({ ticket_id: "../x" })).toBeNull();
    expect(zendeskTicketEvent(null)).toBeNull();
  });
});
