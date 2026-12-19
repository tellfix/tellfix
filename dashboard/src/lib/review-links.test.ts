import { describe, expect, it } from "vitest";

import { defaultReviewPage, reviewLinkDetail, reviewLinkStatus, reviewLinkUrl } from "./review-links.ts";

const now = new Date("2026-06-01T12:00:00Z").getTime();

describe("reviewLinkUrl", () => {
  it("adds the token to the page's address, keeping what it had", () => {
    expect(reviewLinkUrl("https://staging.client.test/pricing?plan=pro#faq", "tfr_abc")).toBe(
      "https://staging.client.test/pricing?plan=pro&tellfix_review=tfr_abc#faq",
    );
    expect(reviewLinkUrl(" http://localhost:3000 ", "tfr_abc")).toBe("http://localhost:3000/?tellfix_review=tfr_abc");
  });

  it("is nothing for a page that isn't a web address or contains a wildcard host", () => {
    expect(reviewLinkUrl("", "tfr_abc")).toBeNull();
    expect(reviewLinkUrl("staging.client.test", "tfr_abc")).toBeNull();
    expect(reviewLinkUrl("javascript:alert(1)", "tfr_abc")).toBeNull();
    expect(reviewLinkUrl("https://*.myapp.com/", "tfr_abc")).toBeNull();
    expect(reviewLinkUrl("http://localhost:*/", "tfr_abc")).toBeNull();
    expect(reviewLinkUrl("https://sub.*.myapp.com/page", "tfr_abc")).toBeNull();
  });

  it("allows asterisks in the path or query when the hostname is concrete", () => {
    expect(reviewLinkUrl("https://app.myapp.com/search?q=*", "tfr_abc")).toBe(
      "https://app.myapp.com/search?q=*&tellfix_review=tfr_abc",
    );
  });
});

describe("defaultReviewPage", () => {
  it("is the project's first concrete site, skipping wildcards, or blank", () => {
    expect(defaultReviewPage(["https://a.test", "https://b.test"])).toBe("https://a.test/");
    expect(defaultReviewPage(["https://*.myapp.com", "https://app.myapp.com"])).toBe("https://app.myapp.com/");
    expect(defaultReviewPage(["http://localhost:*"])).toBe("");
    expect(defaultReviewPage(["https://*.myapp.com", "http://localhost:*"])).toBe("");
    expect(defaultReviewPage([])).toBe("");
  });
});

describe("reviewLinkStatus", () => {
  it("is revoked, expired or active, in that order", () => {
    expect(reviewLinkStatus({}, now)).toBe("active");
    expect(reviewLinkStatus({ expiresAt: "2026-07-01T00:00:00Z" }, now)).toBe("active");
    expect(reviewLinkStatus({ expiresAt: "2026-05-01T00:00:00Z" }, now)).toBe("expired");
    expect(reviewLinkStatus({ expiresAt: "2026-05-01T00:00:00Z", revokedAt: "2026-04-01T00:00:00Z" }, now)).toBe(
      "revoked",
    );
  });
});

describe("reviewLinkDetail", () => {
  const link = { id: "l", name: "Dana", createdAt: new Date(now - 3_600_000).toISOString() };

  it("says who it's for, and when it ends", () => {
    expect(reviewLinkDetail({ ...link, email: "dana@client.test", expiresAt: "2026-07-01T12:00:00Z" }, now)).toMatch(
      /^dana@client\.test · made .+ · never opened · expires Jul 1, 2026$/,
    );
    expect(reviewLinkDetail(link, now)).toMatch(/ · no expiry$/);
    expect(reviewLinkDetail({ ...link, expiresAt: "2026-05-01T12:00:00Z" }, now)).toMatch(/ · expired May 1, 2026$/);
    expect(reviewLinkDetail({ ...link, revokedAt: new Date(now).toISOString() }, now)).toMatch(/ · revoked .+$/);
  });
});
