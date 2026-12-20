import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDsn, readSentry, sendSentryFeedback, sentryId, type SentrySdk } from "./sentry.ts";

const EVENT = "a".repeat(32);
const REPLAY = "b".repeat(32);
const TRACE = "c".repeat(32);
const DSN = "https://public@o4501.ingest.us.sentry.io/4507";

/** A Sentry SDK as the page holds it, with every part Tellfix reads. */
function fakeSdk(overrides: Partial<SentrySdk> = {}): SentrySdk {
  return {
    lastEventId: () => EVENT,
    getReplay: () => ({ getReplayId: () => REPLAY }),
    getTraceData: () => ({ "sentry-trace": `${TRACE}-1234567890abcdef-1`, baggage: "x" }),
    getClient: () => ({ getDsn: () => ({ host: "o4501.ingest.us.sentry.io", projectId: "4507" }) }),
    ...overrides,
  };
}

afterEach(() => {
  Reflect.deleteProperty(window, "Sentry");
});

describe("readSentry", () => {
  it("reads the event, replay and trace ids and where they live from the SDK", () => {
    expect(readSentry(fakeSdk())).toEqual({
      eventId: EVENT,
      replayId: REPLAY,
      traceId: TRACE,
      orgId: "4501",
      projectId: "4507",
      host: "o4501.ingest.us.sentry.io",
    });
  });

  it("leaves out an event that was dropped or sampled out", () => {
    expect(readSentry(fakeSdk({ lastEventId: () => undefined }))).not.toHaveProperty("eventId");
  });

  it("leaves out the replay when Replay is off", () => {
    expect(readSentry(fakeSdk({ getReplay: () => undefined }))).not.toHaveProperty("replayId");
  });

  it("reads the DSN from the options when the client has no getDsn", () => {
    const sdk = fakeSdk({ getClient: () => ({ getOptions: () => ({ dsn: DSN }) }) });
    expect(readSentry(sdk)).toMatchObject({ orgId: "4501", projectId: "4507" });
  });

  it("is nothing when the SDK has no ids yet", () => {
    const sdk = fakeSdk({ lastEventId: () => undefined, getReplay: () => undefined, getTraceData: () => ({}) });
    expect(readSentry(sdk)).toBeUndefined();
  });

  it("survives an SDK that throws", () => {
    const sdk = fakeSdk({
      lastEventId: () => {
        throw new Error("boom");
      },
      getClient: () => {
        throw new Error("boom");
      },
    });
    expect(readSentry(sdk)).toEqual({ replayId: REPLAY, traceId: TRACE });
  });

  it("drops ids that aren't Sentry ids", () => {
    expect(readSentry(fakeSdk({ lastEventId: () => "<script>" }))).not.toHaveProperty("eventId");
  });

  it("reads window.Sentry for true, and only then", () => {
    expect(readSentry(true)).toBeUndefined();
    Reflect.set(window, "Sentry", fakeSdk());
    expect(readSentry(true)?.eventId).toBe(EVENT);
    expect(readSentry(false)).toBeUndefined();
  });

  it("ignores a window.Sentry that isn't an SDK", () => {
    Reflect.set(window, "Sentry", { eventId: EVENT });
    expect(readSentry(true)).toBeUndefined();
  });

  it("takes ids passed by hand, in UUID form too", () => {
    const uuid = "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA";
    expect(readSentry({ eventId: uuid, replayId: REPLAY, dsn: DSN })).toEqual({
      eventId: EVENT,
      replayId: REPLAY,
      orgId: "4501",
      projectId: "4507",
      host: "o4501.ingest.us.sentry.io",
    });
  });
});

describe("sentryId and parseDsn", () => {
  it("normalises ids", () => {
    expect(sentryId(EVENT.toUpperCase())).toBe(EVENT);
    expect(sentryId("abc")).toBeUndefined();
    expect(sentryId(42)).toBeUndefined();
  });

  it("parses a DSN, and nothing from garbage", () => {
    expect(parseDsn(DSN)).toEqual({ orgId: "4501", projectId: "4507", host: "o4501.ingest.us.sentry.io" });
    expect(parseDsn("https://key@sentry.example.com/12")).toEqual({ host: "sentry.example.com", projectId: "12" });
    expect(parseDsn("not a dsn")).toEqual({});
  });
});

describe("sendSentryFeedback", () => {
  const report = {
    text: "  The cart is empty  ",
    metadata: {
      url: "https://app.example/cart",
      identity: { name: "Ana", email: "ana@x.co" },
      sentry: { eventId: EVENT },
    },
  };

  it("files the words beside the event", () => {
    const captureFeedback = vi.fn();
    sendSentryFeedback(fakeSdk({ captureFeedback }), report, "issue-1");
    expect(captureFeedback).toHaveBeenCalledWith({
      message: "The cart is empty",
      url: "https://app.example/cart",
      source: "tellfix",
      name: "Ana",
      email: "ana@x.co",
      associatedEventId: EVENT,
      tags: { tellfix_report: "issue-1" },
    });
  });

  it("sends nothing without words, or without captureFeedback", () => {
    const captureFeedback = vi.fn();
    sendSentryFeedback(fakeSdk({ captureFeedback }), { ...report, text: " " }, "issue-1");
    sendSentryFeedback({ eventId: EVENT }, report, "issue-1");
    expect(captureFeedback).not.toHaveBeenCalled();
  });
});
