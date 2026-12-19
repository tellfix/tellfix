import { describe, expect, it } from "vitest";

import { fileKeyFromToken } from "./public-files.ts";
import { sign } from "./signed.ts";

describe("fileKeyFromToken", () => {
  const secret = "test-secret-key";

  it("returns the key for a valid signed storage key", () => {
    const token = sign("proj_1/issue_1/screenshot.png", secret);
    expect(fileKeyFromToken(token, secret)).toBe("proj_1/issue_1/screenshot.png");
  });

  it("rejects signed tokens containing traversal, backslashes, null bytes, or empty segments", () => {
    const invalidKeys = [
      "",
      "/proj_1/issue_1/screenshot.png",
      "proj_1/../other/screenshot.png",
      "proj_1/./screenshot.png",
      "proj_1//screenshot.png",
      "proj_1/issue_1/",
      "proj_1/..\\other\\screenshot.png",
      "proj_1/issue_1/screenshot\0.png",
    ];

    for (const key of invalidKeys) {
      const token = sign(key, secret);
      expect(fileKeyFromToken(token, secret), JSON.stringify(key)).toBeNull();
    }
  });
});
