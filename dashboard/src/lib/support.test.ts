import { describe, expect, it } from "vitest";

import { supportUrl } from "./support";

describe("supportUrl", () => {
  it("returns the configured support URL", () => {
    expect(supportUrl("https://tellfix.app/support")).toBe("https://tellfix.app/support");
  });

  it("trims whitespace and trailing slashes", () => {
    expect(supportUrl("  https://tellfix.app/support///  ")).toBe("https://tellfix.app/support");
  });

  it("returns null when unset or empty so self-hosted copies can hide Tellfix support links", () => {
    expect(supportUrl(undefined)).toBeNull();
    expect(supportUrl("")).toBeNull();
    expect(supportUrl("   ")).toBeNull();
  });
});
