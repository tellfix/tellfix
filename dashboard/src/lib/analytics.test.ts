import { afterEach, describe, expect, it, vi } from "vitest";

import {
  accountIdFrom,
  analyticsConfig,
  DEFAULT_POSTHOG_HOST,
  identify,
  posthogOptions,
  redactPath,
  redactUrl,
  resetAnalytics,
  scrubEvent,
  setAnalyticsClientForTest,
  track,
} from "./analytics.ts";

function fakeClient(distinctId = "anon") {
  return {
    capture: vi.fn(),
    identify: vi.fn(),
    reset: vi.fn(),
    get_distinct_id: vi.fn(() => distinctId),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => setAnalyticsClientForTest(null));

describe("analyticsConfig", () => {
  it("is off without a key, so dev, tests and self-hosted builds send nothing", () => {
    expect(analyticsConfig({})).toBeNull();
    expect(analyticsConfig({ VITE_POSTHOG_KEY: "  " })).toBeNull();
  });

  it("defaults to the EU cloud and trims the host", () => {
    expect(analyticsConfig({ VITE_POSTHOG_KEY: "phc_x" })).toEqual({ key: "phc_x", host: DEFAULT_POSTHOG_HOST });
    expect(analyticsConfig({ VITE_POSTHOG_KEY: "phc_x", VITE_POSTHOG_HOST: "https://ph.example.com/" })).toEqual({
      key: "phc_x",
      host: "https://ph.example.com",
    });
  });
});

describe("redactPath", () => {
  it("keeps route words and replaces ids", () => {
    expect(redactPath("/projects/p_123/issues/i_9")).toBe("/projects/:id/issues/:id");
    expect(redactPath("/invite/secret-token")).toBe("/invite/:id");
    expect(redactPath("/billing/return")).toBe("/billing/return");
    expect(redactPath("/")).toBe("/");
  });

  it("drops the query string and hash", () => {
    expect(redactPath("/login?email=a@b.com#x")).toBe("/login");
  });
});

describe("redactUrl", () => {
  it("keeps the origin and the redacted route", () => {
    expect(redactUrl("https://app.tellfix.app/projects/p_1/settings?plan=pro")).toBe(
      "https://app.tellfix.app/projects/:id/settings",
    );
  });

  it("is null for anything that isn't a URL", () => {
    expect(redactUrl("not a url")).toBeNull();
  });
});

describe("scrubEvent", () => {
  it("redacts URLs and drops page titles and referrers from analytics", () => {
    const event = {
      event: "$pageview",
      properties: {
        title: "Confidential report from Acme | Tellfix",
        $current_url: "https://app.tellfix.app/invite/tok?x=1",
        $pathname: "/invite/tok",
        $referrer: "https://mail.example.com/?q=secret",
        $referring_domain: "mail.example.com",
        $initial_person_info: { u: "https://app.tellfix.app/invite/tok", r: "x" },
        plan: "pro",
      },
      $set_once: {
        $initial_current_url: "https://app.tellfix.app/projects/p_1",
        $initial_pathname: "/projects/p_1",
        $initial_referrer: "https://evil.example/?token=1",
      },
    };

    expect(scrubEvent(event)).toEqual({
      event: "$pageview",
      properties: {
        $current_url: "https://app.tellfix.app/invite/:id",
        $pathname: "/invite/:id",
        $referring_domain: "mail.example.com",
        plan: "pro",
      },
      $set_once: {
        $initial_current_url: "https://app.tellfix.app/projects/:id",
        $initial_pathname: "/projects/:id",
      },
    });
  });

  it("passes a dropped event through as dropped", () => {
    expect(scrubEvent(null)).toBeNull();
  });
});

describe("posthogOptions", () => {
  it("turns off everything that could see a report on screen", () => {
    const options = posthogOptions(DEFAULT_POSTHOG_HOST);
    expect(options).toMatchObject({
      api_host: DEFAULT_POSTHOG_HOST,
      person_profiles: "identified_only",
      autocapture: false,
      capture_pageview: false,
      capture_heatmaps: false,
      capture_exceptions: false,
      disable_session_recording: true,
      disable_surveys: true,
      advanced_disable_flags: true,
      disable_external_dependency_loading: true,
      save_referrer: false,
    });
    expect(options.before_send).toBeTypeOf("function");
  });
});

describe("accountIdFrom", () => {
  it("reads the token subject from /api/me", () => {
    expect(accountIdFrom({ token: { sub: "acct_1" }, modules: [] })).toBe("acct_1");
  });

  it("is null when there is none", () => {
    expect(accountIdFrom({ modules: [] })).toBeNull();
    expect(accountIdFrom({ token: { sub: "" } })).toBeNull();
    expect(accountIdFrom(null)).toBeNull();
  });
});

describe("the client calls", () => {
  it("do nothing when analytics is off", async () => {
    track("project_created", { first: true });
    identify("acct_1");
    await expect(resetAnalytics()).resolves.toBeUndefined();
  });

  it("capture events, by beacon when the page is leaving", async () => {
    const client = fakeClient();
    setAnalyticsClientForTest(client);

    track("project_created", { first: true });
    track("checkout_started", { plan: "pro" }, { leaving: true });
    await flush();

    expect(client.capture).toHaveBeenNthCalledWith(1, "project_created", { first: true }, undefined);
    expect(client.capture).toHaveBeenNthCalledWith(
      2,
      "checkout_started",
      { plan: "pro" },
      { send_instantly: true, transport: "sendBeacon" },
    );
  });

  it("identify once per Account, and reset on sign-out", async () => {
    const client = fakeClient("acct_1");
    setAnalyticsClientForTest(client);

    identify("acct_1");
    identify("acct_2");
    await flush();
    await resetAnalytics();

    expect(client.identify).toHaveBeenCalledTimes(1);
    expect(client.identify).toHaveBeenCalledWith("acct_2");
    expect(client.reset).toHaveBeenCalled();
  });
});
