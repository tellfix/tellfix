import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  APP_LIMITS,
  COMPONENT_LIMITS,
  feedbackSchema,
  METADATA_LIMITS,
  REPORT_FIELD_LIMITS,
  TRAIL_LIMITS,
} from "./schema.ts";

/** The report every mobile SDK's own tests encode and compare with, so an SDK
 *  and this schema can't drift apart. */
const mobileFixture: unknown = JSON.parse(
  readFileSync(new URL("../fixtures/mobile-report.json", import.meta.url), "utf8"),
);

const valid = {
  projectKey: "pk_abc",
  region: { x: 0, y: 0, width: 1, height: 1 },
  metadata: {
    url: "http://host/app",
    title: "App",
    viewport: { width: 1, height: 1 },
    devicePixelRatio: 1,
    userAgent: "x",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
  },
};

describe("feedbackSchema", () => {
  it("accepts a valid payload", () => {
    expect(feedbackSchema.safeParse(valid).success).toBe(true);
  });

  it("accepts the marked element's React component, within its caps", () => {
    const component = { stack: ["App", "SaveButton"], source: { file: "src/Save.tsx", line: 42, column: 7 } };
    const withComponent = (c: unknown) => ({
      ...valid,
      region: { ...valid.region, component: c },
      metadata: { ...valid.metadata, component: c },
    });
    const parsed = feedbackSchema.safeParse(withComponent(component));
    expect(parsed.success).toBe(true);
    expect(parsed.data?.metadata.component).toEqual(component);
    expect(feedbackSchema.safeParse(withComponent({ stack: ["App"] })).success).toBe(true);
    expect(feedbackSchema.safeParse(withComponent({ stack: "App" })).success).toBe(false);
    expect(feedbackSchema.safeParse(withComponent({ stack: [], source: { file: "x", line: -1 } })).success).toBe(false);
    const tooMany = Array.from({ length: COMPONENT_LIMITS.names + 1 }, () => "A");
    expect(feedbackSchema.safeParse(withComponent({ stack: tooMany })).success).toBe(false);
  });

  it("accepts a feature request's kind and importance, and nothing else for them", () => {
    expect(feedbackSchema.safeParse({ ...valid, kind: "feature", importance: "critical" }).success).toBe(true);
    expect(feedbackSchema.safeParse({ ...valid, kind: "idea" }).success).toBe(false);
    expect(feedbackSchema.safeParse({ ...valid, importance: "urgent" }).success).toBe(false);
  });

  it("keeps a page comment and the agent flag, and caps the comment", () => {
    const metadata = { ...valid.metadata, comment: { quote: "Buy nwo", element: 'button "Buy nwo"' }, forAgent: true };
    const parsed = feedbackSchema.safeParse({ ...valid, metadata });
    expect(parsed.success && parsed.data.metadata).toMatchObject({ comment: metadata.comment, forAgent: true });
    const long = { ...metadata, comment: { quote: "x".repeat(2_001) } };
    expect(feedbackSchema.safeParse({ ...valid, metadata: long }).success).toBe(false);
    expect(feedbackSchema.safeParse({ ...valid, metadata: { ...metadata, forAgent: "yes" } }).success).toBe(false);
  });

  it("rejects a projectKey without the pk_ prefix", () => {
    expect(feedbackSchema.safeParse({ ...valid, projectKey: "nope" }).success).toBe(false);
  });

  it("rejects text longer than 10000 chars", () => {
    expect(feedbackSchema.safeParse({ ...valid, text: "a".repeat(10_001) }).success).toBe(false);
  });

  it("rejects metadata missing a required field", () => {
    const metadata = {
      title: "App",
      viewport: { width: 1, height: 1 },
      devicePixelRatio: 1,
      userAgent: "x",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    };
    expect(feedbackSchema.safeParse({ ...valid, metadata }).success).toBe(false);
  });

  it("accepts the host app's own fields and a named reporter", () => {
    const metadata = {
      ...valid.metadata,
      identity: { id: "u1", email: "a@b.co", name: "Ana", phone: "+1 555 0100" },
      fields: [
        { label: "Clinic", value: "Acme Vet" },
        { label: "Tenant ID", value: "t-1", type: "id" },
      ],
    };
    expect(feedbackSchema.safeParse({ ...valid, metadata }).success).toBe(true);
  });

  it("accepts Sentry ids, and only ids", () => {
    const withSentry = (sentry: unknown) =>
      feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, sentry } }).success;
    expect(
      withSentry({
        eventId: "a".repeat(32),
        replayId: "b".repeat(32),
        traceId: "c".repeat(32),
        orgId: "4501",
        projectId: "4507",
        host: "o4501.ingest.us.sentry.io",
      }),
    ).toBe(true);
    expect(withSentry({})).toBe(true);
    expect(withSentry({ eventId: "not-an-id" })).toBe(false);
    expect(withSentry({ eventId: "A".repeat(32) })).toBe(false);
    expect(withSentry({ orgId: "acme" })).toBe(false);
    expect(withSentry({ host: "evil.example/<script>" })).toBe(false);
  });

  it("trims the reporter and the fields, so blank values are stored empty", () => {
    const metadata = {
      ...valid.metadata,
      identity: { name: "   ", phone: " +1 555 0100 " },
      fields: [{ label: " Clinic ", value: "   " }],
    };
    const parsed = feedbackSchema.parse({ ...valid, metadata });
    expect(parsed.metadata.identity).toEqual({ name: "", phone: "+1 555 0100" });
    expect(parsed.metadata.fields).toEqual([{ label: "Clinic", value: "" }]);
    const blankLabel = [{ label: "   ", value: "x" }];
    expect(feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, fields: blankLabel } }).success).toBe(false);
  });

  it("caps the host app's fields so one report cannot carry unbounded data", () => {
    const field = { label: "Clinic", value: "Acme Vet" };
    const tooMany = Array.from({ length: REPORT_FIELD_LIMITS.count + 1 }, () => field);
    const tooLong = [{ label: "Clinic", value: "a".repeat(REPORT_FIELD_LIMITS.value + 1) }];
    const unknownType = [{ ...field, type: "password" }];
    for (const fields of [tooMany, tooLong, unknownType]) {
      expect(feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, fields } }).success).toBe(false);
    }
  });

  it("accepts the page's console messages and requests, as the widget sends them", () => {
    const console = [{ at: 1, level: "warn", text: "deprecated", repeats: 3 }];
    const requests = [
      { at: 2, method: "POST", url: "https://shop.test/api/pay", status: 500, ms: 120 },
      { at: 3, method: "GET", url: "https://shop.test/api/cart", ms: 30, failed: "aborted" },
      { at: 4, method: "GET", url: "https://shop.test/api/slow" },
    ];
    const parsed = feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, console, requests } });
    expect(parsed.success && parsed.data.metadata).toMatchObject({ console, requests });
  });

  it("caps the trail so one report cannot carry unbounded data", () => {
    const entry = { at: 1, method: "GET", url: "https://shop.test/" };
    const bad = [
      { requests: Array.from({ length: TRAIL_LIMITS.entries + 1 }, () => entry) },
      { requests: [{ ...entry, url: `https://x.test/${"a".repeat(TRAIL_LIMITS.url)}` }] },
      { requests: [{ ...entry, failed: "dns" }] },
      { console: [{ at: 1, level: "trace", text: "x" }] },
      { console: [{ at: 1, level: "log", text: "a".repeat(TRAIL_LIMITS.text + 1) }] },
    ];
    for (const more of bad) {
      expect(feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, ...more } }).success).toBe(false);
    }
  });

  it("rejects a malformed region", () => {
    expect(feedbackSchema.safeParse({ ...valid, region: { x: 0 } }).success).toBe(false);
  });

  it("accepts a payload with no region (screen recording)", () => {
    expect(feedbackSchema.safeParse({ ...valid, region: undefined }).success).toBe(true);
  });

  it("carries a review link's secret, and drops a review link the widget claims for itself", () => {
    const reviewLink = { id: "link-1", name: "Forged" };
    const parsed = feedbackSchema.parse({ ...valid, reviewToken: "tfr_abc", metadata: { ...valid.metadata, reviewLink } });
    expect(parsed.reviewToken).toBe("tfr_abc");
    expect(parsed.metadata).not.toHaveProperty("reviewLink");
  });

  it("refuses a review token too long to be one", () => {
    expect(feedbackSchema.safeParse({ ...valid, reviewToken: "a".repeat(201) }).success).toBe(false);
  });

  it("caps projectKey, region.selector, consoleErrors and all metadata strings", () => {
    const withMeta = (over: Record<string, unknown>) =>
      feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, ...over } }).success;

    // At-limit values are accepted.
    expect(feedbackSchema.safeParse({ ...valid, projectKey: `pk_${"k".repeat(METADATA_LIMITS.projectKey - 3)}` }).success).toBe(true);
    expect(feedbackSchema.safeParse({ ...valid, region: { ...valid.region, selector: "a".repeat(METADATA_LIMITS.selector) } }).success).toBe(true);
    expect(
      withMeta({
        url: "u".repeat(METADATA_LIMITS.url),
        title: "t".repeat(METADATA_LIMITS.title),
        userAgent: "a".repeat(METADATA_LIMITS.userAgent),
        language: "l".repeat(METADATA_LIMITS.language),
        timezone: "z".repeat(METADATA_LIMITS.timezone),
        selector: "s".repeat(METADATA_LIMITS.selector),
        consoleErrors: Array.from({ length: TRAIL_LIMITS.entries }, () => "e".repeat(TRAIL_LIMITS.text)),
        identity: {
          id: "i".repeat(METADATA_LIMITS.identityId),
          email: "e".repeat(METADATA_LIMITS.identityEmail),
        },
      }),
    ).toBe(true);

    // Over-limit values are rejected.
    expect(feedbackSchema.safeParse({ ...valid, projectKey: `pk_${"k".repeat(METADATA_LIMITS.projectKey - 2)}` }).success).toBe(false);
    expect(feedbackSchema.safeParse({ ...valid, region: { ...valid.region, selector: "a".repeat(METADATA_LIMITS.selector + 1) } }).success).toBe(false);

    const over: Record<string, unknown>[] = [
      { url: "u".repeat(METADATA_LIMITS.url + 1) },
      { title: "t".repeat(METADATA_LIMITS.title + 1) },
      { userAgent: "a".repeat(METADATA_LIMITS.userAgent + 1) },
      { language: "l".repeat(METADATA_LIMITS.language + 1) },
      { timezone: "z".repeat(METADATA_LIMITS.timezone + 1) },
      { selector: "s".repeat(METADATA_LIMITS.selector + 1) },
      { consoleErrors: Array.from({ length: TRAIL_LIMITS.entries + 1 }, () => "err") },
      { consoleErrors: ["e".repeat(TRAIL_LIMITS.text + 1)] },
      { identity: { id: "i".repeat(METADATA_LIMITS.identityId + 1) } },
      { identity: { email: "e".repeat(METADATA_LIMITS.identityEmail + 1) } },
    ];
    for (const bad of over) {
      expect(withMeta(bad)).toBe(false);
    }
  });
});

describe("a report from a native app", () => {
  const app = { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" };
  const device = { model: "Pixel 8", manufacturer: "Google", osName: "Android", osVersion: "15" };
  const mobile = {
    ...valid,
    metadata: { ...valid.metadata, url: "", platform: "android", app, device, sdk: { name: "tellfix-android", version: "0.1.0" } },
  };

  it("parses the contract fixture, keeping every key it sends", () => {
    const parsed = feedbackSchema.safeParse(mobileFixture);
    expect(parsed.success).toBe(true);
    // Nothing dropped: zod strips keys it doesn't know, which would lose them silently.
    expect(parsed.data).toEqual(mobileFixture);
  });

  it("accepts an empty url, and the app, device and sdk", () => {
    const parsed = feedbackSchema.safeParse(mobile);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.metadata).toMatchObject({ url: "", platform: "android", app, device });
  });

  it("keeps a web report without the new keys as it was", () => {
    const parsed = feedbackSchema.parse(valid);
    expect(parsed.metadata).toEqual(valid.metadata);
    expect(parsed.metadata.platform).toBeUndefined();
  });

  it("rejects an unknown platform, orientation or network", () => {
    const meta = (over: object) => ({ ...mobile, metadata: { ...mobile.metadata, ...over } });
    expect(feedbackSchema.safeParse(meta({ platform: "windows" })).success).toBe(false);
    expect(feedbackSchema.safeParse(meta({ device: { ...device, orientation: "upside-down" } })).success).toBe(false);
    expect(feedbackSchema.safeParse(meta({ device: { ...device, network: "5g" } })).success).toBe(false);
  });

  it("rejects an app or device missing what identifies it, or blank", () => {
    const meta = (over: object) => ({ ...mobile, metadata: { ...mobile.metadata, ...over } });
    const { build: _build, ...noBuild } = app;
    expect(feedbackSchema.safeParse(meta({ app: noBuild })).success).toBe(false);
    expect(feedbackSchema.safeParse(meta({ app: { ...app, id: "   " } })).success).toBe(false);
    const { osVersion: _os, ...noOs } = device;
    expect(feedbackSchema.safeParse(meta({ device: noOs })).success).toBe(false);
  });

  it("caps the length of what an SDK says", () => {
    const meta = (over: object) => ({ ...mobile, metadata: { ...mobile.metadata, ...over } });
    expect(feedbackSchema.safeParse(meta({ app: { ...app, id: "a".repeat(APP_LIMITS.id) } })).success).toBe(true);
    expect(feedbackSchema.safeParse(meta({ app: { ...app, id: "a".repeat(APP_LIMITS.id + 1) } })).success).toBe(false);
    expect(feedbackSchema.safeParse(meta({ app: { ...app, version: "1".repeat(51) } })).success).toBe(false);
    expect(feedbackSchema.safeParse(meta({ device: { ...device, model: "m".repeat(101) } })).success).toBe(false);
  });
});
