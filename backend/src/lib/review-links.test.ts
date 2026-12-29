import { describe, expect, it } from "vitest";

import { createMemoryStore } from "../store/memory.ts";
import type { ProjectRecord, ReviewLinkStore, Store } from "../store/types.ts";
import { checkReview, stripReviewToken } from "./review-links.ts";

describe("stripReviewToken", () => {
  it("takes the review link's parameter out of the query string and the fragment", () => {
    const cases: Array<[string, string]> = [
      ["https://a.test/p?tellfix_review=tfr_x", "https://a.test/p"],
      ["https://a.test/p?a=1&tellfix_review=tfr_x&b=2#top", "https://a.test/p?a=1&b=2#top"],
      ["https://a.test/p?tellfix%5Freview=tfr_x&b=2", "https://a.test/p?b=2"],
      ["https://a.test/#/settings?tab=2&tellfix_review=tfr_x", "https://a.test/#/settings?tab=2"],
      ["https://a.test/#/settings?tellfix_review=tfr_x", "https://a.test/#/settings"],
      ["https://a.test/#tellfix_review=tfr_x", "https://a.test/"],
      ["https://a.test/#a=1&tellfix_review=tfr_x", "https://a.test/#a=1"],
    ];
    for (const [url, want] of cases) expect(stripReviewToken(url), url).toBe(want);
  });

  it("leaves every other address as written", () => {
    for (const url of [
      "https://a.test/p?a=1&b=%20#top",
      "https://a.test/tellfix_review/page",
      "https://a.test/p?tellfix_reviewer=Dana",
      "not a url",
    ]) {
      expect(stripReviewToken(url)).toBe(url);
    }
  });
});

describe("checkReview", () => {
  const project: ProjectRecord = {
    id: "p1",
    teamId: "t1",
    name: "Site",
    key: "pk_site",
    allowedOrigins: [],
    allowedApps: [],
    aiKey: null,
    sentryOrg: null,
    emailCapture: "off",
    nameCapture: false,
    sendReceiptEmail: false,
    sendResolutionEmail: false,
    replyToEmail: null,
    showFixedNotice: false,
    resolutionMessage: null,
    teamAlertEmails: [],
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    portalAllowSubmissions: false,
    portalAllowComments: false,
    createdAt: new Date(),
  };

  /** A store whose review links say `required` when asked, and count it. */
  function storeWith(required: boolean) {
    const asked = { count: 0 };
    const reviewLinks = {
      required: async () => {
        asked.count++;
        return required;
      },
      find: async () => null,
    } as unknown as ReviewLinkStore;
    return { store: { ...createMemoryStore(), reviewLinks } as Store, asked };
  }

  it("takes whether a link is required from the project when the store loaded it there", async () => {
    const { store, asked } = storeWith(false);
    expect((await checkReview(store, { ...project, reviewLinksOnly: true }, undefined, new Date())).required).toBe(
      true,
    );
    expect(asked.count).toBe(0);
  });

  it("asks the store when the project came without it", async () => {
    const { store, asked } = storeWith(true);
    expect((await checkReview(store, project, undefined, new Date())).required).toBe(true);
    expect(asked.count).toBe(1);
  });
});
