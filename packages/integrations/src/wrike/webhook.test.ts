import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  isWrikeHandshake,
  verifyWrikeSignature,
  wrikeHandshakeAnswer,
  wrikeSign,
  wrikeStatusEvents,
} from "./webhook.ts";

const secret = "s3cret";
const nodeHmac = (data: string) => createHmac("sha256", secret).update(data).digest();

describe("Wrike's secure webhooks", () => {
  it("answers the handshake with HMAC-SHA256(secret, challenge) as hex", async () => {
    expect(await wrikeHandshakeAnswer("abcDEF123", secret)).toBe(nodeHmac("abcDEF123").toString("hex"));
  });

  it("refuses a challenge Wrike wouldn't send: JSON characters, or over 100 characters", async () => {
    expect(await wrikeHandshakeAnswer('{"a":1}', secret)).toBeNull();
    expect(await wrikeHandshakeAnswer("a".repeat(101), secret)).toBeNull();
    expect(await wrikeHandshakeAnswer("", secret)).toBeNull();
  });

  it("checks X-Hook-Signature against the raw body, in hex or base64", async () => {
    const body = '[{"taskId":"T1","eventType":"TaskStatusChanged"}]';
    expect(await verifyWrikeSignature(body, nodeHmac(body).toString("hex"), secret)).toBe(true);
    expect(await verifyWrikeSignature(body, nodeHmac(body).toString("hex").toUpperCase(), secret)).toBe(true);
    expect(await verifyWrikeSignature(body, nodeHmac(body).toString("base64"), secret)).toBe(true);
    expect(await verifyWrikeSignature(`${body} `, nodeHmac(body).toString("hex"), secret)).toBe(false);
    expect(await verifyWrikeSignature(body, nodeHmac(body).toString("hex"), "other")).toBe(false);
    expect(await verifyWrikeSignature(body, undefined, secret)).toBe(false);
    expect(await verifyWrikeSignature(body, "nope", secret)).toBe(false);
    expect(await wrikeSign(secret, body)).toBe(nodeHmac(body).toString("hex"));
  });

  it("tells the handshake's body from events", () => {
    expect(isWrikeHandshake({ requestType: "WebHook secret verification" })).toBe(true);
    expect(isWrikeHandshake([{ eventType: "TaskStatusChanged" }])).toBe(false);
  });

  it("reads the tasks a delivery says changed status, once each", () => {
    const event = (taskId: string, eventType = "TaskStatusChanged") => ({
      oldStatus: "New",
      status: "In Progress",
      oldCustomStatusId: "IEAADQQLJMAAAAAA",
      customStatusId: "IEAADQQLJMA7IM7A",
      taskId,
      webhookId: "IEAAABC6JAAAABAS",
      eventAuthorId: "KUAALDRX",
      eventType,
      lastUpdatedDate: "2016-11-22T11:09:58Z",
    });
    expect(wrikeStatusEvents([event("T1"), event("T2", "TaskTitleChanged"), event("T1"), event("T3")])).toEqual([
      { taskId: "T1", webhookId: "IEAAABC6JAAAABAS" },
      { taskId: "T3", webhookId: "IEAAABC6JAAAABAS" },
    ]);
    expect(wrikeStatusEvents({ requestType: "WebHook secret verification" })).toEqual([]);
    expect(wrikeStatusEvents("nope")).toEqual([]);
  });
});
