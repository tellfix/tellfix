import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { teamworkSign, teamworkTaskEvent, verifyTeamworkSignature } from "./webhook.ts";

describe("Teamwork webhook signatures", () => {
  const body = JSON.stringify({ task: { id: 7, name: "Export" }, eventCreator: { id: 1 } });
  const good = createHmac("sha256", "tok").update(body).digest("hex");

  it("takes the HMAC-SHA256 of the raw body keyed with the token, as hex", async () => {
    expect(await teamworkSign("tok", body)).toBe(good);
    expect(await verifyTeamworkSignature(body, good, "tok")).toBe(true);
    expect(await verifyTeamworkSignature(body, good.toUpperCase(), "tok")).toBe(true);
  });
  it("refuses a wrong, missing or malformed signature, or another token", async () => {
    expect(await verifyTeamworkSignature(body, good, "other")).toBe(false);
    expect(await verifyTeamworkSignature(`${body} `, good, "tok")).toBe(false);
    expect(await verifyTeamworkSignature(body, undefined, "tok")).toBe(false);
    expect(await verifyTeamworkSignature(body, "abc", "tok")).toBe(false);
    expect(await verifyTeamworkSignature(body, good, "")).toBe(false);
  });
});

describe("teamworkTaskEvent", () => {
  it("reads completed and reopened task events, the event from the header", () => {
    expect(teamworkTaskEvent({ task: { id: 7 } }, "TASK.COMPLETED")).toEqual({ event: "TASK.COMPLETED", taskId: "7" });
    expect(teamworkTaskEvent({ task: { id: "8" } }, "task.reopened")).toEqual({ event: "TASK.REOPENED", taskId: "8" });
    expect(teamworkTaskEvent({ id: 9, event: "TASK.COMPLETED" }, undefined)).toEqual({
      event: "TASK.COMPLETED",
      taskId: "9",
    });
  });
  it("leaves other events and bodies out", () => {
    expect(teamworkTaskEvent({ task: { id: 7 } }, "TASK.UPDATED")).toBeNull();
    expect(teamworkTaskEvent({ task: { id: "x" } }, "TASK.COMPLETED")).toBeNull();
    expect(teamworkTaskEvent([], "TASK.COMPLETED")).toBeNull();
  });
});
