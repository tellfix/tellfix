import { describe, expect, it } from "vitest";

import { legalLinks } from "./legal";

describe("legalLinks", () => {
  it("points at the terms and privacy pages under the configured base", () => {
    expect(legalLinks("https://tellfix.app/legal")).toEqual({
      terms: "https://tellfix.app/legal/terms",
      privacy: "https://tellfix.app/legal/privacy",
    });
  });

  it("tolerates a trailing slash", () => {
    expect(legalLinks("https://tellfix.app/legal/")?.terms).toBe("https://tellfix.app/legal/terms");
  });

  it("is off when the deployment sets none, so a self-hosted copy never quotes Tellfix's terms", () => {
    expect(legalLinks(undefined)).toBeNull();
    expect(legalLinks("")).toBeNull();
    expect(legalLinks("   ")).toBeNull();
  });
});
