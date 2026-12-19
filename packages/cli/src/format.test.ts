import { describe, expect, it } from "vitest";

import { fields, oneLine, table, when } from "./format.ts";

describe("table", () => {
  it("pads every column but the last to its widest cell", () => {
    expect(
      table(
        ["ID", "NAME", "REPORTS"],
        [
          ["p1", "Acme Web", "12"],
          ["p22", "Docs", "3"],
        ],
      ),
    ).toEqual(["ID   NAME      REPORTS", "p1   Acme Web  12", "p22  Docs      3"]);
  });

  it("leaves no trailing spaces when the last cell is empty", () => {
    expect(table(["A", "B"], [["one", ""]])).toEqual(["A    B", "one"]);
  });
});

describe("oneLine", () => {
  it("folds line breaks and runs of spaces into single spaces", () => {
    expect(oneLine("The button\n\n  is   broken ", 80)).toBe("The button is broken");
  });

  it("cuts to the limit with an ellipsis", () => {
    const cut = oneLine("a".repeat(100), 10);
    expect(cut).toHaveLength(10);
    expect(cut.endsWith("…")).toBe(true);
    expect(oneLine("hello world", 7)).toBe("hello…");
    expect(oneLine("hello world", 7, { trimEnd: false })).toBe("hello …");
  });
});

describe("when", () => {
  it("is to the minute in UTC, whatever the machine's zone", () => {
    expect(when("2026-12-01T10:29:44.123Z")).toBe("2026-12-01 10:29 UTC");
    expect(when("2026-12-01T12:29:44+02:00")).toBe("2026-12-01 10:29 UTC");
  });

  it("gives back what is not a time", () => {
    expect(when("soon")).toBe("soon");
  });
});

describe("fields", () => {
  it("lines the values up and leaves out rows without one", () => {
    expect(
      fields([
        ["ID", "i1"],
        ["Priority", "high"],
        ["Element", undefined],
        ["Page", ""],
      ]),
    ).toEqual(["ID:        i1", "Priority:  high"]);
    expect(
      fields(
        [
          ["ID", "i1"],
          ["Priority", "high"],
        ],
        " ",
      ),
    ).toEqual(["ID:       i1", "Priority: high"]);
  });
});
