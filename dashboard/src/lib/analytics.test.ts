import { afterEach, describe, expect, it, vi } from "vitest";

import {
  accountIdFrom,
  analyticsConfig,
  DEFAULT_POSTHOG_HOST,
  identify,
  initAnalytics,
  redactPath,
  redactUrl,
  resetAnalytics,
  scrubEvent,
  track,
  trackPageview,
} from "./analytics.ts";

const TEST_CONFIG = { key: "phc_test", host: "https://ph.example.com" };

interface CapturePayload {
  api_key: string;
  event: string;
  distinct_id: string;
  properties: Record<string, unknown>;
  timestamp: string;
}

function parseFetchBody(fetchMock: ReturnType<typeof vi.fn>, callIndex = 0): CapturePayload {
  const init = fetchMock.mock.calls[callIndex]?.[1] as RequestInit | undefined;
  return JSON.parse(String(init?.body)) as CapturePayload;
}

afterEach(() => {
  initAnalytics(null);
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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

describe("HTTP capture client", () => {
  it("does nothing when analytics is off", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);

    track("project_created", { first: true });
    trackPageview();
    identify("acct_1");
    await expect(resetAnalytics()).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts scrubbed /capture/ payloads with $process_person_profile: false for anonymous events", () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);
    window.history.replaceState({}, "", "/projects/p_123/issues/i_9?secret=1");
    vi.spyOn(document, "referrer", "get").mockReturnValue("https://mail.example.com/inbox?token=secret");

    initAnalytics(TEST_CONFIG);
    trackPageview();
    track("project_created", { first: true });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://ph.example.com/capture/",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
      }),
    );

    const pageview = parseFetchBody(fetchMock, 0);
    expect(pageview.api_key).toBe("phc_test");
    expect(pageview.event).toBe("$pageview");
    expect(pageview.distinct_id).toBeTruthy();
    expect(Number.isNaN(Date.parse(pageview.timestamp))).toBe(false);
    expect(pageview.properties).toEqual({
      $current_url: `${window.location.origin}/projects/:id/issues/:id`,
      $pathname: "/projects/:id/issues/:id",
      $host: window.location.host,
      $referring_domain: "mail.example.com",
      $process_person_profile: false,
    });
    expect(pageview.properties).not.toHaveProperty("title");
    expect(pageview.properties).not.toHaveProperty("$referrer");
    expect(pageview.properties).not.toHaveProperty("$initial_person_info");

    const custom = parseFetchBody(fetchMock, 1);
    expect(custom.event).toBe("project_created");
    expect(custom.distinct_id).toBe(pageview.distinct_id);
    expect(custom.properties).toMatchObject({
      first: true,
      $process_person_profile: false,
    });
  });

  it("sends $identify with $anon_distinct_id once per Account and drops $process_person_profile after", () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);

    initAnalytics(TEST_CONFIG);
    trackPageview();
    const anonId = parseFetchBody(fetchMock, 0).distinct_id;

    identify("acct_1");
    identify("acct_1");
    track("install_snippet_copied", { platform: "web" });

    expect(fetchMock).toHaveBeenCalledTimes(3);

    const identifyPayload = parseFetchBody(fetchMock, 1);
    expect(identifyPayload.event).toBe("$identify");
    expect(identifyPayload.distinct_id).toBe("acct_1");
    expect(identifyPayload.properties.$anon_distinct_id).toBe(anonId);
    expect(identifyPayload.properties).not.toHaveProperty("$process_person_profile");

    const postIdentifyEvent = parseFetchBody(fetchMock, 2);
    expect(postIdentifyEvent.event).toBe("install_snippet_copied");
    expect(postIdentifyEvent.distinct_id).toBe("acct_1");
    expect(postIdentifyEvent.properties).not.toHaveProperty("$process_person_profile");

    // Switching accounts without reset does not alias the previous account as anonymous.
    identify("acct_2");
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const secondIdentify = parseFetchBody(fetchMock, 3);
    expect(secondIdentify.event).toBe("$identify");
    expect(secondIdentify.distinct_id).toBe("acct_2");
    expect(secondIdentify.properties).not.toHaveProperty("$anon_distinct_id");
  });

  it("rotates to a fresh anonymous distinct_id on resetAnalytics()", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);

    initAnalytics(TEST_CONFIG);
    trackPageview();
    const firstAnonId = parseFetchBody(fetchMock, 0).distinct_id;

    identify("acct_1");
    await resetAnalytics();
    trackPageview();

    const afterReset = parseFetchBody(fetchMock, 2);
    expect(afterReset.distinct_id).not.toBe("acct_1");
    expect(afterReset.distinct_id).not.toBe(firstAnonId);
    expect(afterReset.properties.$process_person_profile).toBe(false);
  });

  it("uses navigator.sendBeacon with a text/plain Blob on { leaving: true }", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));
    const beaconMock = vi.fn<(url: string, data?: BodyInit | null) => boolean>(() => true);
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(navigator, "sendBeacon", {
      value: beaconMock,
      configurable: true,
      writable: true,
    });

    initAnalytics(TEST_CONFIG);
    track("checkout_started", { plan: "pro" }, { leaving: true });

    expect(beaconMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();

    const [url, body] = beaconMock.mock.calls[0]!;
    expect(url).toBe("https://ph.example.com/capture/");
    expect(body).toBeInstanceOf(Blob);
    const blob = body as Blob;
    expect(blob.type).toBe("text/plain");
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
      reader.readAsText(blob);
    });
    const parsed = JSON.parse(text) as CapturePayload;
    expect(parsed.event).toBe("checkout_started");
    expect(parsed.properties).toMatchObject({ plan: "pro", $process_person_profile: false });
  });

  it("falls back to keepalive fetch when sendBeacon returns false or is unavailable", () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));
    const beaconMock = vi.fn(() => false);
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(navigator, "sendBeacon", {
      value: beaconMock,
      configurable: true,
      writable: true,
    });

    initAnalytics(TEST_CONFIG);
    track("checkout_started", { plan: "pro" }, { leaving: true });

    expect(beaconMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://ph.example.com/capture/",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        keepalive: true,
      }),
    );
  });

  it("swallows network and storage errors silently", async () => {
    const fetchMock = vi.fn(() => Promise.reject(new Error("offline")));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

    expect(() => initAnalytics(TEST_CONFIG)).not.toThrow();
    expect(() => trackPageview()).not.toThrow();
    expect(() => track("project_created", { first: true })).not.toThrow();
    expect(() => identify("acct_1")).not.toThrow();
    await expect(resetAnalytics()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("seeds distinct_id from legacy posthog-js localStorage entry on upgrade", () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);
    localStorage.setItem(
      `ph_${TEST_CONFIG.key}_posthog`,
      JSON.stringify({ distinct_id: "legacy-anon-123", $user_state: "anonymous" }),
    );

    initAnalytics(TEST_CONFIG);
    trackPageview();

    expect(parseFetchBody(fetchMock, 0).distinct_id).toBe("legacy-anon-123");
  });
});
