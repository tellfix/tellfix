import { describe, expect, it } from "vitest";
import type { Identity, ReportField } from "@tellfix/shared";
import { read, same, syncFields, syncIdentity } from "./bindings.ts";

describe("read()", () => {
  it("returns static values directly and invokes getter functions", () => {
    expect(read("hello")).toBe("hello");
    expect(read(undefined)).toBeUndefined();
    expect(read(() => ({ name: "Ana" }))).toEqual({ name: "Ana" });
  });
});

describe("same()", () => {
  it("compares primitives by identity and plain objects/arrays by value", () => {
    expect(same(null, null)).toBe(true);
    expect(same(undefined, undefined)).toBe(true);
    expect(same({ name: "Ana" }, { name: "Ana" })).toBe(true);
    expect(same({ name: "Ana" }, { name: "Bea" })).toBe(false);
    expect(same([{ label: "Plan", value: "Pro" }], [{ label: "Plan", value: "Pro" }])).toBe(true);
    expect(same([{ label: "Plan", value: "Pro" }], [{ label: "Plan", value: "Team" }])).toBe(false);
  });
});

describe("syncIdentity()", () => {
  it("identifies on change, clears on sign-out, and skips unchanged or absent transitions", () => {
    const calls: (Identity | null)[] = [];
    const handle = { identify: (identity: Identity | null) => calls.push(identity) };

    // No-op when absent stays absent (null <-> undefined)
    let last: Identity | null = syncIdentity(handle, undefined, null);
    expect(last).toBeNull();
    last = syncIdentity(handle, null, undefined);
    expect(last).toBeNull();
    expect(calls).toEqual([]);

    // Setting a user identifies
    last = syncIdentity(handle, { name: "Ana" }, last);
    expect(last).toEqual({ name: "Ana" });

    // Structurally equal user is a no-op
    last = syncIdentity(handle, { name: "Ana" }, last);
    expect(calls).toEqual([{ name: "Ana" }]);

    // Switching user identifies new user
    last = syncIdentity(handle, { name: "Bea" }, last);
    expect(last).toEqual({ name: "Bea" });

    // Signing out (undefined or null) clears with null
    last = syncIdentity(handle, undefined, last);
    expect(last).toBeNull();

    // Repeated sign-out is a no-op
    last = syncIdentity(handle, null, last);
    expect(last).toBeNull();

    expect(calls).toEqual([{ name: "Ana" }, { name: "Bea" }, null]);
  });
});

describe("syncFields()", () => {
  it("replaces fields on change, clears with [] when undefined, and skips equal arrays", () => {
    const calls: ReportField[][] = [];
    const handle = { setFields: (fields: ReportField[]) => calls.push(fields) };

    let last: ReportField[] | undefined = [{ label: "Plan", value: "Pro" }];

    // Structurally equal array is a no-op
    last = syncFields(handle, [{ label: "Plan", value: "Pro" }], last);
    expect(calls).toEqual([]);

    // Updated array calls setFields
    last = syncFields(handle, [{ label: "Plan", value: "Team" }], last);
    expect(last).toEqual([{ label: "Plan", value: "Team" }]);

    // Dropping to undefined clears with []
    last = syncFields(handle, undefined, last);
    expect(last).toBeUndefined();

    // Staying undefined is a no-op
    last = syncFields(handle, undefined, last);
    expect(last).toBeUndefined();

    expect(calls).toEqual([[{ label: "Plan", value: "Team" }], []]);
  });
});
