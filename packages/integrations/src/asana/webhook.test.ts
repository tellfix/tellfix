import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { asanaCompletedTasks, verifyAsanaSignature } from "./webhook.ts";

// What Asana handed back in the handshake's X-Hook-Secret.
const secret = "b537207f20cbfa02357cf448134da559e8bd39d61597dcd5631b8012eae53e81";
const completed = (gid: string) => ({
  user: { gid: "12345", resource_type: "user" },
  created_at: "2026-12-16T10:00:00.000Z",
  action: "changed",
  resource: { gid, resource_type: "task", resource_subtype: "default_task" },
  parent: null,
  change: { field: "completed", action: "changed" },
});
const body = JSON.stringify({ events: [completed("1201")] });
const sign = (key: string, raw: string) => createHmac("sha256", key).update(raw).digest("hex");

describe("verifyAsanaSignature", () => {
  it("accepts Asana's signature: the hex HMAC-SHA256 of the body, keyed with the handshake's secret", async () => {
    expect(await verifyAsanaSignature(body, sign(secret, body), secret)).toBe(true);
    expect(await verifyAsanaSignature(body, ` ${sign(secret, body).toUpperCase()} `, secret)).toBe(true);
  });

  it("rejects another secret, a tampered body, and a missing or malformed header", async () => {
    expect(await verifyAsanaSignature(body, sign("other", body), secret)).toBe(false);
    expect(await verifyAsanaSignature(`${body} `, sign(secret, body), secret)).toBe(false);
    expect(await verifyAsanaSignature(body, undefined, secret)).toBe(false);
    expect(await verifyAsanaSignature(body, "", secret)).toBe(false);
    expect(await verifyAsanaSignature(body, "zz", secret)).toBe(false);
    expect(await verifyAsanaSignature(body, sign(secret, body), "")).toBe(false);
  });
});

describe("asanaCompletedTasks", () => {
  it("names each task marked complete or incomplete, once", () => {
    expect(asanaCompletedTasks({ events: [completed("1201"), completed("1202"), completed("1201")] })).toEqual([
      "1201",
      "1202",
    ]);
  });

  it("is empty for a heartbeat, other fields, other resources and junk", () => {
    expect(asanaCompletedTasks({ events: [] })).toEqual([]);
    expect(
      asanaCompletedTasks({ events: [{ ...completed("1"), change: { field: "name", action: "changed" } }] }),
    ).toEqual([]);
    expect(asanaCompletedTasks({ events: [{ ...completed("1"), action: "added", change: undefined }] })).toEqual([]);
    expect(
      asanaCompletedTasks({ events: [{ ...completed("1"), resource: { gid: "1", resource_type: "story" } }] }),
    ).toEqual([]);
    expect(asanaCompletedTasks(null)).toEqual([]);
    expect(asanaCompletedTasks({ events: "nope" })).toEqual([]);
  });
});
