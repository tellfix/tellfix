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

  it("is nothing for a page that isn't a web address", () => {
    expect(reviewLinkUrl("", "tfr_abc")).toBeNull();
    expect(reviewLinkUrl("staging.client.test", "tfr_abc")).toBeNull();
    expect(reviewLinkUrl("javascript:alert(1)", "tfr_abc")).toBeNull();
  });
});

describe("defaultReviewPage", () => {
  it("is the project's first site, or blank", () => {
    expect(defaultReviewPage(["https://a.test", "https://b.test"])).toBe("https://a.test/");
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
