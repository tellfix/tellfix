import { describe, expect, it } from "vitest";
import type { CrashSummary } from "@tellfix/shared";

import { agoText, crashHeadline, crashLines, stackNote } from "./crash.ts";

const crash: CrashSummary = {
  kind: "crash",
  at: 5_400_000,
  reason: "REASON_CRASH",
  exception: "java.lang.IllegalStateException: Card token missing",
  appVersion: "2.3.0",
  build: "45",
  stackHead: "java.lang.IllegalStateException: Card token missing\n\tat com.acme.Pay.pay(Pay.kt:88)",
  stackLines: 40,
};

describe("agoText", () => {
  it("says how long before, in the unit that reads best", () => {
    expect(agoText(40_000)).toBe("40 s");
    expect(agoText(12 * 60_000)).toBe("12 min");
    expect(agoText(185 * 60_000)).toBe("3 h 5 min");
    expect(agoText(2 * 3_600_000)).toBe("2 h");
    expect(agoText(3 * 86_400_000)).toBe("3 days");
    expect(agoText(-5)).toBe("0 s");
  });
});

describe("crashHeadline", () => {
  it("is the exception, else the reason, with the signal", () => {
    expect(crashHeadline(crash)).toBe("java.lang.IllegalStateException: Card token missing");
    expect(crashHeadline({ reason: "EXC_BAD_ACCESS", signal: "SIGSEGV" })).toBe("EXC_BAD_ACCESS SIGSEGV");
  });
});

describe("crashLines", () => {
  it("writes the crash out with its stack and where the rest is", () => {
    expect(crashLines(crash, "crash.json")).toEqual([
      "Crash (the app's last exit, recorded by the system):",
      "  Kind:       Crash",
      "  When:       1 h 30 min before the report",
      "  Reason:     REASON_CRASH",
      "  Exception:  java.lang.IllegalStateException: Card token missing",
      "  Version:    2.3.0 (45)",
      "  Stack (the first 2 of 40 lines, raw: unsymbolicated on iOS, possibly obfuscated on Android; all of it: crash.json):",
      "    java.lang.IllegalStateException: Card token missing",
      "    \tat com.acme.Pay.pay(Pay.kt:88)",
    ]);
  });

  it("names an ANR and a hang", () => {
    expect(crashLines({ ...crash, kind: "anr" })[0]).toBe("ANR (the app's last exit, recorded by the system):");
    expect(crashLines({ ...crash, kind: "hang", stackHead: "" })).toHaveLength(6);
  });
});

describe("stackNote", () => {
  it("says the whole stack is there when it is", () => {
    expect(stackNote({ ...crash, stackLines: 2 })).toMatch(/^2 lines,/);
  });
});
