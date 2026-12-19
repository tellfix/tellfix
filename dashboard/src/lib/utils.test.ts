import { describe, expect, it } from "vitest";
import { isToday, normalizeAppId, normalizeOrigin, timeAgo, trimTrailingSlashes, userInitial } from "./utils.ts";

describe("trimTrailingSlashes", () => {
  it("trims every trailing slash and nothing else", () => {
    expect(trimTrailingSlashes("https://eu.i.posthog.com//")).toBe("https://eu.i.posthog.com");
    expect(trimTrailingSlashes("https://tellfix.app/legal")).toBe("https://tellfix.app/legal");
    expect(trimTrailingSlashes("///")).toBe("");
    expect(trimTrailingSlashes("")).toBe("");
  });
});

describe("isToday", () => {
  const noon = new Date("2026-07-24T12:00:00");

  it("is true for the same local calendar day", () => {
    expect(isToday(new Date("2026-07-24T00:30:00").toISOString(), noon)).toBe(true);
    expect(isToday(new Date("2026-07-24T23:00:00").toISOString(), noon)).toBe(true);
  });

  it("is false for yesterday even when less than 24h ago", () => {
    expect(isToday(new Date("2026-07-23T23:00:00").toISOString(), noon)).toBe(false);
  });

  it("is false across month and year boundaries", () => {
    expect(isToday(new Date("2026-06-24T12:00:00").toISOString(), noon)).toBe(false);
    expect(isToday(new Date("2025-07-24T12:00:00").toISOString(), noon)).toBe(false);
  });
});

describe("userInitial", () => {
  it("uses the first letter of the name, uppercased", () => {
    expect(userInitial("ganesh", "ganesh@example.com")).toBe("G");
  });

  it("falls back to the email when the name is missing or blank", () => {
    expect(userInitial(null, "ganesh@example.com")).toBe("G");
    expect(userInitial("   ", "alice@example.com")).toBe("A");
  });

  it('renders "?" when neither is present', () => {
    expect(userInitial(null, undefined)).toBe("?");
    expect(userInitial("", "")).toBe("?");
  });
});

describe("normalizeOrigin", () => {
  it("adds https and lowercases a bare domain", () => {
    expect(normalizeOrigin("MyApp.com")).toBe("https://myapp.com");
  });

  it("strips a path down to the origin", () => {
    expect(normalizeOrigin("myapp.com/path")).toBe("https://myapp.com");
  });

  it("keeps an explicit scheme and port", () => {
    expect(normalizeOrigin("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("returns null for empty or whitespace input", () => {
    expect(normalizeOrigin("")).toBeNull();
    expect(normalizeOrigin("   ")).toBeNull();
  });

  it("returns null for unparseable garbage", () => {
    expect(normalizeOrigin("http://")).toBeNull();
  });

  it("normalizes wildcard subdomains and strips paths", () => {
    expect(normalizeOrigin("*.MyApp.com")).toBe("https://*.myapp.com");
    expect(normalizeOrigin("https://*.myapp.com/path")).toBe("https://*.myapp.com");
    expect(normalizeOrigin("http://*.staging.myapp.com:8080/foo")).toBe("http://*.staging.myapp.com:8080");
  });

  it("normalizes localhost port wildcards", () => {
    expect(normalizeOrigin("http://localhost:*")).toBe("http://localhost:*");
    expect(normalizeOrigin("localhost:*")).toBe("http://localhost:*");
    expect(normalizeOrigin("http://127.0.0.1:*")).toBe("http://127.0.0.1:*");
  });

  it("rejects unsafe or malformed wildcards", () => {
    expect(normalizeOrigin("*.com")).toBeNull();
    expect(normalizeOrigin("https://*.com")).toBeNull();
    expect(normalizeOrigin("*")).toBeNull();
    expect(normalizeOrigin("https://*")).toBeNull();
    expect(normalizeOrigin("*.*.myapp.com")).toBeNull();
    expect(normalizeOrigin("foo.*.myapp.com")).toBeNull();
    expect(normalizeOrigin("https://myapp.com:*")).toBeNull();
    expect(normalizeOrigin("*.co.uk")).toBeNull();
    expect(normalizeOrigin("*.0.0.1")).toBeNull();
    expect(normalizeOrigin("*.myapp.co.uk")).toBe("https://*.myapp.co.uk");
  });
});

describe("timeAgo", () => {
  const isoAgo = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

  it('renders "just now" under a minute', () => {
    expect(timeAgo(isoAgo(30))).toBe("just now");
  });

  it("renders minutes ago", () => {
    expect(timeAgo(isoAgo(5 * 60))).toBe("5m ago");
  });

  it("renders hours ago", () => {
    expect(timeAgo(isoAgo(3 * 60 * 60))).toBe("3h ago");
  });

  it("renders days ago", () => {
    expect(timeAgo(isoAgo(2 * 24 * 60 * 60))).toBe("2d ago");
  });

  it('falls back to "Jul 5"-style past a week, adding the year when it differs', () => {
    const iso = isoAgo(10 * 24 * 60 * 60);
    const sameYear = new Date(iso).getFullYear() === new Date().getFullYear();
    expect(timeAgo(iso)).toBe(
      new Date(iso).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        ...(sameYear ? {} : { year: "numeric" }),
      }),
    );
    const old = isoAgo(3 * 365 * 24 * 60 * 60);
    expect(timeAgo(old)).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
  });
});

describe("normalizeAppId", () => {
  it("takes a bundle ID or package name as typed, trimmed", () => {
    expect(normalizeAppId("  com.Acme.App ")).toBe("com.Acme.App");
    expect(normalizeAppId("com.acme.app.debug")).toBe("com.acme.app.debug");
    expect(normalizeAppId("app.acme-staging_2")).toBe("app.acme-staging_2");
  });

  it("refuses what the API would", () => {
    for (const bad of [
      "",
      "acme",
      "com.acme app",
      "https://acme.com",
      ".com.acme",
      "1com.acme",
      `com.${"a".repeat(252)}`,
    ]) {
      expect(normalizeAppId(bad)).toBeNull();
    }
  });
});
