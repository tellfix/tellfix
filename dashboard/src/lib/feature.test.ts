import { describe, expect, it } from "vitest";
import type { Feature, Issue } from "@tellfix/shared";

import {
  byDemand,
  FEATURE_FILTERS,
  isOpen,
  parseFeatureFilter,
  readFeaturesBack,
  statusLabel,
  syncDraft,
  titleFromRequest,
  updateFeatureFilter,
  waitingRequests,
} from "./feature";

const feature = (over: Partial<Feature> & { id: string }): Feature => ({
  projectId: "p1",
  title: "T",
  status: "under_review",
  isPublic: false,
  requestCount: 0,
  voteCount: 0,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  ...over,
});

const issue = (over: Partial<Issue> & { id: string }): Issue => ({
  projectId: "p1",
  createdAt: "2026-10-01T00:00:00.000Z",
  kind: "feature",
  status: "new",
  priority: "none",
  metadata: {
    url: "https://app.example.com/",
    title: "App",
    viewport: { width: 1, height: 1 },
    devicePixelRatio: 1,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
  },
  ...over,
});

describe("byDemand", () => {
  it("puts the most requested first, and the latest touched between equals", () => {
    const sorted = byDemand([
      feature({ id: "a", requestCount: 1 }),
      feature({ id: "b", requestCount: 5 }),
      feature({ id: "c", requestCount: 1, updatedAt: "2026-10-05T00:00:00.000Z" }),
    ]);
    expect(sorted.map((f) => f.id)).toEqual(["b", "c", "a"]);
  });
});

describe("feature filters", () => {
  it("counts shipped and declined as closed, and the default pill shows the open ones", () => {
    expect(isOpen({ status: "planned" })).toBe(true);
    expect(isOpen({ status: "shipped" })).toBe(false);
    expect(isOpen({ status: "declined" })).toBe(false);
    expect(FEATURE_FILTERS[0].key).toBe("open");
    const shipped = FEATURE_FILTERS.find((f) => f.key === "shipped");
    expect(shipped?.match({ status: "shipped" })).toBe(true);
    expect(statusLabel("in_progress")).toBe("In progress");
  });

  it("parses valid status query params and falls back to open for missing or unknown values", () => {
    expect(parseFeatureFilter(new URLSearchParams())).toBe("open");
    expect(parseFeatureFilter(new URLSearchParams("status="))).toBe("open");
    expect(parseFeatureFilter(new URLSearchParams("status=bogus"))).toBe("open");
    for (const f of FEATURE_FILTERS) {
      expect(parseFeatureFilter(new URLSearchParams(`status=${f.key}`))).toBe(f.key);
    }
  });

  it("updates status query param while omitting the default open value and preserving other params", () => {
    let params = new URLSearchParams("foo=bar");
    params = updateFeatureFilter(params, "shipped");
    expect(params.toString()).toBe("foo=bar&status=shipped");

    params = updateFeatureFilter(params, "all");
    expect(params.toString()).toBe("foo=bar&status=all");

    params = updateFeatureFilter(params, "open");
    expect(params.toString()).toBe("foo=bar");

    expect(updateFeatureFilter(new URLSearchParams("status=planned"), "open").toString()).toBe("");
  });

  it("validates the Features return URL from router state", () => {
    expect(readFeaturesBack(null, "p1")).toBe("/projects/p1/features");
    expect(readFeaturesBack(undefined, "p1")).toBe("/projects/p1/features");
    expect(readFeaturesBack({}, "p1")).toBe("/projects/p1/features");
    expect(readFeaturesBack({ back: 123 }, "p1")).toBe("/projects/p1/features");
    expect(readFeaturesBack({ back: "/projects/p1/features" }, "p1")).toBe("/projects/p1/features");
    expect(readFeaturesBack({ back: "/projects/p1/features?status=shipped" }, "p1")).toBe(
      "/projects/p1/features?status=shipped",
    );
    expect(readFeaturesBack({ back: "/projects/p2/features?status=shipped" }, "p1")).toBe("/projects/p1/features");
    expect(readFeaturesBack({ back: "/projects/p1/features/f2" }, "p1")).toBe("/projects/p1/features");
    expect(readFeaturesBack({ back: "/projects/p1/features-extra?status=shipped" }, "p1")).toBe(
      "/projects/p1/features",
    );
    expect(readFeaturesBack({ back: "https://evil.example/projects/p1/features" }, "p1")).toBe("/projects/p1/features");
  });
});

describe("waitingRequests", () => {
  it("keeps only feature requests no feature has taken, newest first", () => {
    const waiting = waitingRequests([
      issue({ id: "old", createdAt: "2026-10-01T00:00:00.000Z" }),
      issue({ id: "new", createdAt: "2026-10-03T00:00:00.000Z" }),
      issue({ id: "taken", featureId: "f1" }),
      issue({ id: "bug", kind: "bug" }),
    ]);
    expect(waiting.map((i) => i.id)).toEqual(["new", "old"]);
  });
});

describe("titleFromRequest", () => {
  it("takes the first line said, typed first, else transcribed", () => {
    expect(titleFromRequest({ text: "\n  Export   to CSV \nfor my accountant" })).toBe("Export to CSV");
    expect(titleFromRequest({ audio: { key: "k", mime: "audio/webm", transcript: "dark mode please" } })).toBe(
      "dark mode please",
    );
    expect(titleFromRequest({})).toBe("Untitled feature");
  });

  it("cuts a long first line at 80 characters", () => {
    const title = titleFromRequest({ text: "a".repeat(120) });
    expect(title).toHaveLength(80);
    expect(title.endsWith("…")).toBe(true);
  });

  it("never cuts an emoji in half", () => {
    expect(titleFromRequest({ text: `${"a".repeat(78)}🎉🎉🎉` })).toBe(`${"a".repeat(78)}🎉…`);
    expect(titleFromRequest({ text: "🎉".repeat(80) })).toBe("🎉".repeat(80));
  });

  it("reads transcriptTitle from lean summary rows when text is absent", () => {
    expect(titleFromRequest({ audio: true, transcriptTitle: "Voice request title" })).toBe("Voice request title");
    expect(titleFromRequest({ video: {}, transcriptTitle: "Video request title" })).toBe("Video request title");
    expect(titleFromRequest({ text: "Typed title", audio: true, transcriptTitle: "Voice request title" })).toBe(
      "Typed title",
    );
  });
});

describe("syncDraft", () => {
  it("follows the saved value while the draft is untouched", () => {
    expect(syncDraft("Old", "Old", "New")).toBe("New");
    expect(syncDraft("", "", "First load")).toBe("First load");
  });

  it("keeps an edited draft through a reload", () => {
    expect(syncDraft("Half-written", "Old", "Old")).toBe("Half-written");
    expect(syncDraft("Half-written", "Old", "Changed elsewhere")).toBe("Half-written");
  });
});
