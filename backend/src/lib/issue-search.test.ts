import { describe, expect, it } from "vitest";

import type { IssueRecord } from "../store/types.ts";
import { issueFilter, issueMatches, searchTerms, searchWords } from "./issue-search.ts";

function row(over: Partial<IssueRecord>): IssueRecord {
  return {
    text: null,
    audioTranscript: null,
    videoTranscript: null,
    metadata: {
      url: "https://shop.test/cart",
      title: "Cart",
      viewport: { width: 1, height: 1 },
      devicePixelRatio: 1,
      userAgent: "x",
      language: "en",
      timezone: "UTC",
      consoleErrors: ["TypeError: total is NaN"],
      identity: { email: "ada@acme.test", name: "Ada" },
    },
    ...over,
  } as IssueRecord;
}

describe("issueMatches", () => {
  it("finds words a user spoke, even when they also typed something", () => {
    expect(issueMatches(row({ text: "broken", audioTranscript: "The Checkout button" }), searchWords("checkout"))).toBe(
      true,
    );
    expect(issueMatches(row({ videoTranscript: "checkout" }), searchWords("CHECKOUT"))).toBe(true);
  });

  it("reads the page, its console errors and who sent it", () => {
    expect(issueMatches(row({}), searchWords("cart nan ada@acme.test"))).toBe(true);
  });

  it("reads the reporter phone and custom metadata field values", () => {
    const withFields = row({});
    withFields.metadata = {
      ...withFields.metadata,
      identity: { ...withFields.metadata.identity, phone: "+1 555 201 8842" },
      fields: [{ label: "Clinic", value: "Acme Vet" }],
    };
    expect(issueMatches(withFields, searchWords("201 8842"))).toBe(true);
    expect(issueMatches(withFields, searchWords("acme vet"))).toBe(true);
    expect(issueMatches(withFields, searchWords("clinic"))).toBe(false);
  });

  it("reads a crash's headline and the app's name, which title a report with no note", () => {
    const crashed = row({
      crash: {
        kind: "crash",
        at: 1000,
        reason: "REASON_CRASH",
        exception: "java.lang.IllegalStateException",
        signal: "SIGABRT",
        appVersion: "2.3.0",
        build: "45",
        stackHead: "at Main",
        stackLines: 1,
      },
    });
    crashed.metadata = {
      ...crashed.metadata,
      app: { id: "com.acme.shop", name: "Acme Shop", version: "2.3.0", build: "45" },
    };
    expect(issueMatches(crashed, searchWords("illegalstateexception sigabrt"))).toBe(true);
    expect(issueMatches(crashed, searchWords("reason_crash"))).toBe(true);
    expect(issueMatches(crashed, searchWords("acme shop"))).toBe(true);
    expect(issueMatches(row({}), searchWords("sigabrt"))).toBe(false);
  });

  it("reads the app version and build and the device a report from an app came from", () => {
    const fromApp = row({});
    fromApp.metadata = {
      ...fromApp.metadata,
      platform: "android",
      app: { id: "com.acme.app", version: "2.3.0", build: "45" },
      device: { model: "Pixel 8", manufacturer: "Google", osName: "Android", osVersion: "15" },
    };
    expect(issueMatches(fromApp, searchWords("2.3.0 pixel 8 google"))).toBe(true);
    expect(issueMatches(fromApp, searchWords("com.acme.app 45"))).toBe(true);
    expect(issueMatches(fromApp, searchWords("2.4.0"))).toBe(false);
  });

  it("needs every word", () => {
    expect(issueMatches(row({ text: "checkout broken" }), searchWords("checkout login"))).toBe(false);
  });
});

describe("searchWords", () => {
  it("has no words for a blank query", () => {
    expect(searchWords("  \n ")).toEqual([]);
  });
});

describe("searchTerms", () => {
  it("splits on whitespace and keeps each word as typed", () => {
    expect(searchTerms("  İstanbul \n ÉCRAN ")).toEqual(["İstanbul", "ÉCRAN"]);
    expect(searchTerms("   ")).toEqual([]);
  });
});

describe("issueFilter", () => {
  it("needs every part given, and takes anything without one", () => {
    const bug = row({ status: "new", kind: "bug", text: "checkout broken" });
    expect(issueFilter()(bug)).toBe(true);
    expect(issueFilter({ status: [], q: " " })(bug)).toBe(true);
    expect(issueFilter({ status: ["new", "open"], kind: "bug", q: "Checkout" })(bug)).toBe(true);
    expect(issueFilter({ status: ["open"] })(bug)).toBe(false);
    expect(issueFilter({ kind: "feature" })(bug)).toBe(false);
    expect(issueFilter({ q: "checkout login" })(bug)).toBe(false);
  });

  it("with forAgent, takes only the reports sent to an agent", () => {
    const plain = row({ status: "new", kind: "bug" });
    const sent = row({ status: "new", kind: "bug", metadata: { ...plain.metadata, forAgent: true } });
    expect(issueFilter({ forAgent: true })(plain)).toBe(false);
    expect(issueFilter({ forAgent: true })(sent)).toBe(true);
    expect(issueFilter({ forAgent: false })(plain)).toBe(true);
  });

  it("with featureId, takes only requests attached to that feature, or unattached when null", () => {
    const attached = row({ status: "new", kind: "feature", featureId: "feat_1" });
    const other = row({ status: "new", kind: "feature", featureId: "feat_2" });
    const waiting = row({ status: "new", kind: "feature", featureId: null });
    expect(issueFilter({ featureId: "feat_1" })(attached)).toBe(true);
    expect(issueFilter({ featureId: "feat_1" })(other)).toBe(false);
    expect(issueFilter({ featureId: "feat_1" })(waiting)).toBe(false);
    expect(issueFilter({ featureId: null })(waiting)).toBe(true);
    expect(issueFilter({ featureId: null })(attached)).toBe(false);
    expect(issueFilter({ featureId: null })(other)).toBe(false);
  });
});
