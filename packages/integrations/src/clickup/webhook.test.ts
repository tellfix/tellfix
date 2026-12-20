import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { CLICKUP_WEBHOOK_EVENTS, clickupTaskEvent, verifyClickupSignature } from "./webhook.ts";

const secret = "O94IM25S7PXBPYTMNXLLET230SRP0S89COR7B1YOJ2ZIE8WQNK5UUKEF26W0Z5GA";
const body = JSON.stringify({
  event: "taskStatusUpdated",
  task_id: "1vj38vv",
  webhook_id: "7fa3ec74",
  history_items: [],
});
const sign = (s: string, b: string) => createHmac("sha256", s).update(b).digest("hex");

describe("verifyClickupSignature", () => {
  it("accepts the signature ClickUp sends: hex HMAC-SHA256 of the body with the webhook's secret", async () => {
    expect(await verifyClickupSignature(body, sign(secret, body), secret)).toBe(true);
    expect(await verifyClickupSignature(body, ` ${sign(secret, body).toUpperCase()} `, secret)).toBe(true);
  });

  it("rejects a wrong secret, a tampered body, and a missing or malformed header", async () => {
    expect(await verifyClickupSignature(body, sign("other", body), secret)).toBe(false);
    expect(await verifyClickupSignature(`${body} `, sign(secret, body), secret)).toBe(false);
    expect(await verifyClickupSignature(body, null, secret)).toBe(false);
    expect(await verifyClickupSignature(body, undefined, secret)).toBe(false);
    expect(await verifyClickupSignature(body, `sha256=${sign(secret, body)}`, secret)).toBe(false);
    expect(await verifyClickupSignature(body, "zz", secret)).toBe(false);
  });

  it("rejects everything when the secret is empty", async () => {
    expect(await verifyClickupSignature(body, sign("", body), "")).toBe(false);
  });
});

describe("clickupTaskEvent", () => {
  it("listens for status changes and deletions", () => {
    expect([...CLICKUP_WEBHOOK_EVENTS]).toEqual(["taskStatusUpdated", "taskDeleted"]);
  });

  it("reads a status change", () => {
    expect(
      clickupTaskEvent({
        event: "taskStatusUpdated",
        history_items: [
          { field: "status", before: { status: "to do", type: "open" }, after: { status: "complete", type: "closed" } },
        ],
        task_id: "1vj38vv",
        webhook_id: "7fa3ec74-69a8-4530-a251-8a13730bd204",
      }),
    ).toEqual({ webhookId: "7fa3ec74-69a8-4530-a251-8a13730bd204", taskId: "1vj38vv", kind: "status" });
  });

  it("reads a deletion, which has no history", () => {
    expect(clickupTaskEvent({ event: "taskDeleted", task_id: "1vj37mc", webhook_id: "w" })).toEqual({
      webhookId: "w",
      taskId: "1vj37mc",
      kind: "deleted",
    });
  });

  it("ignores every other event and anything malformed", () => {
    expect(clickupTaskEvent({ event: "taskUpdated", task_id: "1", webhook_id: "w" })).toBeNull();
    expect(clickupTaskEvent({ event: "taskStatusUpdated", webhook_id: "w" })).toBeNull();
    expect(clickupTaskEvent({ event: "taskStatusUpdated", task_id: "1" })).toBeNull();
    expect(clickupTaskEvent(null)).toBeNull();
    expect(clickupTaskEvent("taskStatusUpdated")).toBeNull();
  });
});
