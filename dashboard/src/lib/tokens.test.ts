import { describe, expect, it } from "vitest";

import { expiresInDays, expiryLabel, lastUsedLabel, tokenExpired, tokenKindLabel } from "./tokens.ts";

describe("tokenKindLabel", () => {
  it("lists the browser extension's sign-in as the extension, and others by kind", () => {
    expect(tokenKindLabel({ kind: "cli", name: "Tellfix for Chrome" })).toBe("Browser extension");
    expect(tokenKindLabel({ kind: "cli", name: "dana-laptop" })).toBe("CLI login");
    expect(tokenKindLabel({ kind: "personal", name: "Tellfix for Chrome" })).toBe("Personal token");
  });
});

const now = new Date("2026-06-01T12:00:00Z").getTime();

describe("expiresInDays", () => {
  it("is the days picked, or null for never", () => {
    expect(expiresInDays("30")).toBe(30);
    expect(expiresInDays("365")).toBe(365);
    expect(expiresInDays("never")).toBeNull();
    expect(expiresInDays("")).toBeNull();
  });
});

describe("expiryLabel", () => {
  it("says a token without an expiry has none", () => {
    expect(expiryLabel({ kind: "personal" }, now)).toBe("No expiry");
  });

  it("gives a personal token's last day", () => {
    expect(expiryLabel({ kind: "personal", expiresAt: "2026-08-30T12:00:00Z" }, now)).toBe("Expires Aug 30");
    expect(expiryLabel({ kind: "personal", expiresAt: "2027-01-15T12:00:00Z" }, now)).toBe("Expires Jan 15, 2027");
  });

  it("says a CLI login's date only holds if it goes unused", () => {
    expect(expiryLabel({ kind: "cli", expiresAt: "2026-08-30T12:00:00Z" }, now)).toBe("Logs out Aug 30 if unused");
  });

  it("says when one has run out", () => {
    const expiresAt = "2026-05-31T12:00:00Z";
    expect(tokenExpired({ expiresAt }, now)).toBe(true);
    expect(expiryLabel({ kind: "cli", expiresAt }, now)).toBe("Expired");
    expect(tokenExpired({}, now)).toBe(false);
  });
});

describe("lastUsedLabel", () => {
  it("is never until the token is used", () => {
    expect(lastUsedLabel({})).toBe("Never used");
    expect(lastUsedLabel({ lastUsedAt: new Date().toISOString() })).toBe("Used just now");
  });
});
