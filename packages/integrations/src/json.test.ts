import { describe, expect, it } from "vitest";

import { int, isRecord, nonEmptyStr, records, str } from "./json.ts";

describe("json helpers", () => {
  it("isRecord narrows only plain non-null non-array objects", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord("x")).toBe(false);
    expect(isRecord(42)).toBe(false);
  });

  it("str accepts empty strings and rejects non-strings", () => {
    expect(str("hello")).toBe("hello");
    expect(str("")).toBe("");
    expect(str(0)).toBeUndefined();
    expect(str(null)).toBeUndefined();
    expect(str(undefined)).toBeUndefined();
  });

  it("nonEmptyStr rejects empty strings and non-strings", () => {
    expect(nonEmptyStr("hello")).toBe("hello");
    expect(nonEmptyStr("")).toBeUndefined();
    expect(nonEmptyStr(0)).toBeUndefined();
    expect(nonEmptyStr(null)).toBeUndefined();
  });

  it("int accepts only integer numbers", () => {
    expect(int(0)).toBe(0);
    expect(int(42)).toBe(42);
    expect(int(-7)).toBe(-7);
    expect(int(3.14)).toBeUndefined();
    expect(int(Number.NaN)).toBeUndefined();
    expect(int(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(int("42")).toBeUndefined();
  });

  it("records filters an array down to plain object elements", () => {
    expect(records([{ a: 1 }, null, "x", [1], { b: 2 }])).toEqual([{ a: 1 }, { b: 2 }]);
    expect(records("not-an-array")).toEqual([]);
    expect(records(null)).toEqual([]);
  });
});
