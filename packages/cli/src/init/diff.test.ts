import { describe, expect, it } from "vitest";

import { unifiedDiff } from "./diff.ts";

describe("unifiedDiff", () => {
  it("shows nothing for the same text", () => {
    expect(unifiedDiff("a.txt", "x\ny\n", "x\ny\n")).toEqual([]);
  });

  it("shows a new file as all added", () => {
    expect(unifiedDiff("a.txt", null, "x\ny\n")).toEqual([
      "--- /dev/null",
      "+++ b/a.txt",
      "@@ -0,0 +1,2 @@",
      "+x",
      "+y",
    ]);
  });

  it("keeps changes far apart in hunks of their own, with context", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    const after = [...before];
    after.splice(15, 1, "changed 16");
    after.splice(1, 0, "added");
    expect(unifiedDiff("f", `${before.join("\n")}\n`, `${after.join("\n")}\n`, 1)).toEqual([
      "--- a/f",
      "+++ b/f",
      "@@ -1,2 +1,3 @@",
      " line 1",
      "+added",
      " line 2",
      "@@ -15,3 +16,3 @@",
      " line 15",
      "-line 16",
      "+changed 16",
      " line 17",
    ]);
  });

  it("numbers a hunk that only adds from the line before it", () => {
    expect(unifiedDiff("f", "a\nb\n", "a\nnew\nb\n", 0)).toEqual(["--- a/f", "+++ b/f", "@@ -1,0 +2,1 @@", "+new"]);
  });
});
