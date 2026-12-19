import { describe, expect, it } from "vitest";

import { fileKeyFromToken } from "./public-files.ts";
import { sign } from "./signed.ts";

const SECRET = "test-secret";

describe("fileKeyFromToken", () => {
  it("returns valid canonical keys from signed tokens", () => {
    const key = "project-a/issue-1/screenshot.png";
    expect(fileKeyFromToken(sign(key, SECRET), SECRET)).toBe(key);
  });

  it("rejects signed tokens containing traversal, backslashes, null bytes, or non-canonical segments", () => {
    const badKeys = [
      "",
      ".",
      "..",
      "/etc/passwd",
      "../outside.txt",
      "a/../../b",
      "a/..\\b",
      "a\\b",
      "a/\0b",
      "a/./b",
      "a//b",
      "a/b/",
    ];

    for (const key of badKeys) {
      expect(fileKeyFromToken(sign(key, SECRET), SECRET), `expected null for ${JSON.stringify(key)}`).toBeNull();
    }
  });

  it("returns null for invalid signatures", () => {
    expect(fileKeyFromToken("not-a-valid-token", SECRET)).toBeNull();
  });
});
