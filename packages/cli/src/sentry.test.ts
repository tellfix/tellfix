import { describe, expect, it } from "vitest";
import { isSentryOrgSlug, issueSentry, sentryEventLines, sentryLinks, sentryRows } from "./sentry.ts";

const EVENT = "a".repeat(32);
const REPLAY = "b".repeat(32);
const TRACE = "c".repeat(32);

describe("sentryLinks", () => {
  it("links every id once the organization's slug is known", () => {
    expect(
      sentryLinks({
        eventId: EVENT,
        replayId: REPLAY,
        traceId: TRACE,
        projectId: "7",
        host: "o1.ingest.us.sentry.io",
        org: "acme",
      }),
    ).toEqual({
      event: `https://acme.sentry.io/issues/?query=${EVENT}&project=7`,
      replay: `https://acme.sentry.io/replays/${REPLAY}/`,
      trace: `https://acme.sentry.io/performance/trace/${TRACE}/`,
    });
  });

  it("links nothing without a slug, or for a Sentry on the customer's own servers", () => {
    expect(sentryLinks({ eventId: EVENT })).toEqual({});
    expect(sentryLinks({ eventId: EVENT, org: "acme", host: "sentry.acme.internal" })).toEqual({});
    expect(sentryLinks({ eventId: EVENT, org: "Not A Slug" })).toEqual({});
  });

  it("prefers the Sentry issue the connection found, when it is on sentry.io", () => {
    const event = { title: "TypeError", frames: [], issueUrl: "https://acme.sentry.io/issues/99/" };
    expect(sentryLinks({ eventId: EVENT, org: "acme", event }).event).toBe("https://acme.sentry.io/issues/99/");
    const evil = { ...event, issueUrl: "javascript:alert(1)" };
    expect(sentryLinks({ eventId: EVENT, org: "acme", event: evil }).event).toBe(
      `https://acme.sentry.io/issues/?query=${EVENT}`,
    );
  });
});

describe("sentryRows", () => {
  it("lists the ids there are, linked where it can", () => {
    expect(sentryRows({ eventId: EVENT, traceId: TRACE })).toEqual([
      { label: "Sentry event", id: EVENT, url: undefined },
      { label: "Sentry trace", id: TRACE, url: undefined },
    ]);
  });
});

describe("sentryEventLines", () => {
  it("says what threw, where, and the app's frames", () => {
    expect(
      sentryEventLines({
        title: "TypeError: x is undefined",
        culprit: "loadCart",
        release: "web@1.2.3",
        environment: "production",
        frames: [{ file: "src/cart.ts", line: 42, column: 7, function: "loadCart" }, { file: "src/app.ts" }],
      }),
    ).toEqual([
      "TypeError: x is undefined",
      "at loadCart",
      "release web@1.2.3, environment production",
      "  src/cart.ts:42:7 in loadCart",
      "  src/app.ts",
    ]);
  });
});

describe("issueSentry and isSentryOrgSlug", () => {
  it("adds the slug and event to the ids, and is nothing without ids", () => {
    expect(issueSentry({}, "acme")).toBeUndefined();
    expect(issueSentry({ sentry: { eventId: EVENT } }, "acme")).toEqual({ eventId: EVENT, org: "acme" });
  });

  it("knows a slug", () => {
    expect(isSentryOrgSlug("acme-inc")).toBe(true);
    expect(isSentryOrgSlug("-acme")).toBe(false);
    expect(isSentryOrgSlug("acme.io")).toBe(false);
  });
});
