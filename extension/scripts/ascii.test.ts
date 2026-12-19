import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { asciiOnly } from "./ascii.ts";

describe("asciiOnly", () => {
  it("writes every other character as the \\u escape that means the same", () => {
    const text = "￾里面 😀";
    const out = asciiOnly(JSON.stringify(text));
    expect([...out].every((c) => c.charCodeAt(0) < 0x80)).toBe(true);
    expect(out).toBe('"\\ufffe\\u91cc\\u9762 \\ud83d\\ude00"');
    // a JSON string's escapes are JavaScript's
    expect(JSON.parse(out)).toBe(text);
  });

  it("keeps a character that was already escaped the same character", () => {
    const source = String.raw`["\é", "\\é", /^\é$/.test("é")]`;
    const out = asciiOnly(source);
    expect(out).toBe(String.raw`["\u00e9", "\\\u00e9", /^\u00e9$/.test("é")]`.replace("é", "\\u00e9"));
    // the code means what it meant before
    expect(runInNewContext(out)).toEqual(runInNewContext(source));
  });

  it("leaves ASCII as it is", () => {
    expect(asciiOnly("a = 1; // ok")).toBe("a = 1; // ok");
  });
});
