import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  ACTION_LIMITS,
  APP_LIMITS,
  COMPONENT_LIMITS,
  feedbackSchema,
  METADATA_LIMITS,
  REPORT_FIELD_LIMITS,
  SLOW_INTERACTION_LIMITS,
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
    expect(feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, fields: blankLabel } }).success).toBe(
      false,
    );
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

  it("accepts the page's console messages and requests, with or without opt-in payloads", () => {
    const console = [{ at: 1, level: "warn", text: "deprecated", repeats: 3 }];
    const requests = [
      {
        at: 2,
        method: "POST",
        url: "https://shop.test/api/pay",
        status: 500,
        ms: 120,
        requestHeaders: { "content-type": "application/json", authorization: "redacted" },
        responseHeaders: { "content-type": "application/json" },
        requestBody: '{"promoCode":"SAVE20"}',
        responseBody: '{"error":"Promo validation failed","token":"redacted"}',
      },
      { at: 3, method: "GET", url: "https://shop.test/api/cart", ms: 30, failed: "aborted" },
      { at: 4, method: "GET", url: "https://shop.test/api/slow" },
    ];
    const parsed = feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, console, requests } });
    expect(parsed.success && parsed.data.metadata).toMatchObject({ console, requests });
  });

  it("caps the trail so one report cannot carry unbounded data", () => {
    const entry = { at: 1, method: "GET", url: "https://shop.test/" };
    const tooManyHeaders = Object.fromEntries(
      Array.from({ length: TRAIL_LIMITS.headers + 1 }, (_, i) => [`x-h-${i}`, "v"]),
    );
    const bad = [
      { requests: Array.from({ length: TRAIL_LIMITS.entries + 1 }, () => entry) },
      { requests: [{ ...entry, url: `https://x.test/${"a".repeat(TRAIL_LIMITS.url)}` }] },
      { requests: [{ ...entry, failed: "dns" }] },
      { requests: [{ ...entry, requestBody: "a".repeat(TRAIL_LIMITS.body + 1) }] },
      { requests: [{ ...entry, responseBody: "a".repeat(TRAIL_LIMITS.body + 1) }] },
      { requests: [{ ...entry, requestHeaders: tooManyHeaders }] },
      { requests: [{ ...entry, responseHeaders: { ["a".repeat(TRAIL_LIMITS.headerName + 1)]: "v" } }] },
      { requests: [{ ...entry, requestHeaders: { "x-big": "v".repeat(TRAIL_LIMITS.headerValue + 1) } }] },
      { requests: [{ ...entry, requestHeaders: { "": "v" } }] },
      { requests: [{ ...entry, requestHeaders: { _csrf: "v" } }] },
      { requests: [{ ...entry, responseHeaders: { $where: "v" } }] },
      { requests: [{ ...entry, responseHeaders: { "x-caf\u00e9": "v" } }] },
      { console: [{ at: 1, level: "trace", text: "x" }] },
      { console: [{ at: 1, level: "log", text: "a".repeat(TRAIL_LIMITS.text + 1) }] },
    ];
    for (const more of bad) {
      expect(feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, ...more } }).success).toBe(false);
    }
  });

  it("accepts the slow interactions the widget sends, and caps them", () => {
    const slowInteractions = [
      { at: 1, type: "click", target: "button#save", ms: 480 },
      { at: 2, type: "keypress", ms: 216 },
    ];
    const parsed = feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, slowInteractions } });
    expect(parsed.success && parsed.data.metadata.slowInteractions).toEqual(slowInteractions);

    // too many, or a path too long, is cut to fit rather than refused
    const many = Array.from({ length: SLOW_INTERACTION_LIMITS.entries + 5 }, (_, at) => ({
      at,
      type: "click",
      ms: 300,
    }));
    const long = [{ at: 1, type: "click", ms: 300, target: "a".repeat(SLOW_INTERACTION_LIMITS.target + 1) }];
    const cut = (slow: unknown) => {
      const parsed = feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, slowInteractions: slow } });
      return parsed.success ? parsed.data.metadata.slowInteractions : undefined;
    };
    expect(cut(many)?.map((e) => e.at)).toEqual(many.slice(-SLOW_INTERACTION_LIMITS.entries).map((e) => e.at));
    expect(cut(long)?.[0]?.target).toHaveLength(SLOW_INTERACTION_LIMITS.target);

    const entry = { at: 1, type: "click", ms: 300 };
    const bad = [[{ ...entry, type: "scroll" }], [{ ...entry, ms: -1 }]];
    for (const slow of bad) {
      const metadata = { ...valid.metadata, slowInteractions: slow };
      expect(feedbackSchema.safeParse({ ...valid, metadata }).success).toBe(false);
    }
  });

  it("accepts user action breadcrumbs, clips long fields, and keeps the newest entries", () => {
    const actions = [
      { at: 1, type: "click", target: "button#pay", label: "Pay now" },
      { at: 2, type: "input", target: "input#email", repeats: 3 },
      { at: 3, type: "navigate", url: "https://shop.test/checkout?token=redacted" },
    ];
    const parsed = feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, actions } });
    expect(parsed.success && parsed.data.metadata.actions).toEqual(actions);

    const many = Array.from({ length: ACTION_LIMITS.entries + 10 }, (_, at) => ({
      at,
      type: "click",
      target: `button#b-${at}`,
    }));
    const long = [
      {
        at: 1,
        type: "click",
        target: "a".repeat(ACTION_LIMITS.target + 50),
        label: "b".repeat(ACTION_LIMITS.label + 50),
        url: "c".repeat(ACTION_LIMITS.url + 50),
      },
    ];
    const parseActions = (input: unknown) => {
      const res = feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, actions: input } });
      return res.success ? res.data.metadata.actions : undefined;
    };
    expect(parseActions(many)?.map((e) => e.at)).toEqual(many.slice(-ACTION_LIMITS.entries).map((e) => e.at));
    expect(parseActions(long)?.[0]).toMatchObject({
      target: "a".repeat(ACTION_LIMITS.target),
      label: "b".repeat(ACTION_LIMITS.label),
      url: "c".repeat(ACTION_LIMITS.url),
    });

    const bad = [
      [{ at: 1, type: "hover" }],
      [{ at: 1, type: "input", repeats: 0 }],
      [{ at: 1, type: "input", repeats: -2 }],
    ];
    for (const invalid of bad) {
      expect(feedbackSchema.safeParse({ ...valid, metadata: { ...valid.metadata, actions: invalid } }).success).toBe(
        false,
      );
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
    const parsed = feedbackSchema.parse({
      ...valid,
      reviewToken: "tfr_abc",
      metadata: { ...valid.metadata, reviewLink },
    });
    expect(parsed.reviewToken).toBe("tfr_abc");
    expect(parsed.metadata).not.toHaveProperty("reviewLink");
  });

  it("refuses a review token too long to be one", () => {
    expect(feedbackSchema.safeParse({ ...valid, reviewToken: "a".repeat(201) }).success).toBe(false);
  });

  it("refuses a project key too long to be one", () => {
    expect(
      feedbackSchema.safeParse({ ...valid, projectKey: `pk_${"k".repeat(METADATA_LIMITS.projectKey - 3)}` }).success,
    ).toBe(true);
    expect(
      feedbackSchema.safeParse({ ...valid, projectKey: `pk_${"k".repeat(METADATA_LIMITS.projectKey - 2)}` }).success,
    ).toBe(false);
  });

  it("cuts long page and host metadata to its caps instead of refusing the report", () => {
    const parsed = feedbackSchema.parse({
      ...valid,
      region: { ...valid.region, selector: "r".repeat(METADATA_LIMITS.selector + 50) },
      metadata: {
        ...valid.metadata,
        // An SPA that keeps its state in the query string.
        url: `https://grafana.test/d/x?${"q".repeat(10_000)}`,
        title: "t".repeat(METADATA_LIMITS.title + 1),
        userAgent: "a".repeat(METADATA_LIMITS.userAgent + 1),
        language: "l".repeat(METADATA_LIMITS.language + 1),
        timezone: "z".repeat(METADATA_LIMITS.timezone + 1),
        selector: "s".repeat(METADATA_LIMITS.selector + 1),
        // A React error with its component stack, from a widget that sends it whole.
        consoleErrors: ["first", ...Array.from({ length: 150 }, (_, i) => `${i}:${"e".repeat(20_000)}`)],
        identity: {
          id: ` ${"i".repeat(METADATA_LIMITS.identityId + 1)} `,
          email: "e".repeat(METADATA_LIMITS.identityEmail + 1),
          name: "n".repeat(METADATA_LIMITS.identityName + 1),
          phone: "9".repeat(METADATA_LIMITS.identityPhone + 1),
        },
      },
    });
    const m = parsed.metadata;
    expect(parsed.region?.selector).toBe("r".repeat(METADATA_LIMITS.selector));
    expect(m.url).toHaveLength(METADATA_LIMITS.url);
    expect(m.url.startsWith("https://grafana.test/d/x?")).toBe(true);
    expect(m.title).toHaveLength(METADATA_LIMITS.title);
    expect(m.userAgent).toHaveLength(METADATA_LIMITS.userAgent);
    expect(m.language).toHaveLength(METADATA_LIMITS.language);
    expect(m.timezone).toHaveLength(METADATA_LIMITS.timezone);
    expect(m.selector).toHaveLength(METADATA_LIMITS.selector);
    // The newest are kept, each cut.
    expect(m.consoleErrors).toHaveLength(TRAIL_LIMITS.entries);
    expect(m.consoleErrors[0]?.startsWith("50:")).toBe(true);
    expect(m.consoleErrors.at(-1)?.startsWith("149:")).toBe(true);
    expect(m.consoleErrors.every((e) => e.length === TRAIL_LIMITS.text)).toBe(true);
    expect(m.identity).toEqual({
      id: "i".repeat(METADATA_LIMITS.identityId),
      email: "e".repeat(METADATA_LIMITS.identityEmail),
      name: "n".repeat(METADATA_LIMITS.identityName),
      phone: "9".repeat(METADATA_LIMITS.identityPhone),
    });
  });

  it("never cuts an emoji in half", () => {
    const title = `${"t".repeat(METADATA_LIMITS.title - 1)}😀`;
    const parsed = feedbackSchema.parse({ ...valid, metadata: { ...valid.metadata, title } });
    expect(parsed.metadata.title).toBe("t".repeat(METADATA_LIMITS.title - 1));
  });

  it("leaves metadata within its caps as sent", () => {
    const metadata = {
      ...valid.metadata,
      url: "u".repeat(METADATA_LIMITS.url),
      consoleErrors: Array.from({ length: TRAIL_LIMITS.entries }, () => "e".repeat(TRAIL_LIMITS.text)),
    };
    expect(feedbackSchema.parse({ ...valid, metadata }).metadata).toMatchObject(metadata);
  });
});

describe("a report from a native app", () => {
  const app = { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" };
  const device = { model: "Pixel 8", manufacturer: "Google", osName: "Android", osVersion: "15" };
  const mobile = {
    ...valid,
    metadata: {
      ...valid.metadata,
      url: "",
      platform: "android",
      app,
      device,
      sdk: { name: "tellfix-android", version: "0.1.0" },
    },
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
