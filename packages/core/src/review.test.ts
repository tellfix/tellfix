import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetReviewToken, REVIEW_LINK_PARAM, takeReviewToken } from "./review.ts";
import { createTellfix } from "./tellfix.ts";
import { ACCESS_TIMEOUT_MS, SHOW_WIDGET, tellfixTransport, type Report } from "./transport.ts";

// Files share the worker's document: leave no token and no address behind.
const START = window.location.href;
afterEach(() => {
  forgetReviewToken();
  localStorage.clear();
  window.history.replaceState(null, "", START);
  vi.unstubAllGlobals();
});

/** Opens the page as a review link does. */
function arriveWith(token: string, path = "/pricing?plan=pro") {
  const url = new URL(path, START);
  url.searchParams.set(REVIEW_LINK_PARAM, token);
  url.hash = "faq";
  window.history.replaceState(null, "", url.href);
}

const report: Report = {
  text: "broken",
  metadata: {
    url: "u",
    title: "t",
    viewport: { width: 1, height: 1 },
    devicePixelRatio: 1,
    userAgent: "x",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
  },
};

/** Stub fetch: `/access` answers `access` (or fails), `/ingest` an id. Hands
 *  back every request it saw. */
function stubBackend(access: object | number | Error) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/access")) {
        if (access instanceof Error) throw access;
        if (typeof access === "number") return new Response("{}", { status: access });
        return new Response(JSON.stringify(access), { status: 200 });
      }
      return new Response(JSON.stringify({ id: "r1" }), { status: 201 });
    }),
  );
  return calls;
}

function sentJson(call: { init: RequestInit } | undefined) {
  if (!call) throw new Error("nothing was sent");
  return JSON.parse(String((call.init.body as FormData).get("json"))) as Record<string, unknown>;
}

describe("takeReviewToken", () => {
  it("takes the token off the address, leaving the rest of it, and keeps it for the tab's session", () => {
    arriveWith("tfr_abc-DEF_123");
    expect(takeReviewToken()).toBe("tfr_abc-DEF_123");
    expect(window.location.search).toBe("?plan=pro");
    expect(window.location.hash).toBe("#faq");
    expect(window.location.pathname).toBe("/pricing");
    // Another page of the same session, with nothing in its address.
    window.history.replaceState(null, "", "/checkout");
    expect(takeReviewToken()).toBe("tfr_abc-DEF_123");
    expect(sessionStorage.getItem("tellfix:review")).toBe("tfr_abc-DEF_123");
  });

  it("has none without a link", () => {
    expect(takeReviewToken()).toBeNull();
  });

  it("takes an odd token off the address but keeps nothing of it", () => {
    arriveWith("tfr_x; path=/evil");
    expect(takeReviewToken()).toBeNull();
    expect(window.location.search).toBe("?plan=pro");
    expect(sessionStorage.getItem("tellfix:review")).toBeNull();
  });

  it("still serves this page view when the browser won't keep the token", () => {
    arriveWith("tfr_abc");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(takeReviewToken()).toBe("tfr_abc");
    expect(window.location.search).toBe("?plan=pro");
    vi.restoreAllMocks();
  });

  it("forgets the token", () => {
    arriveWith("tfr_abc");
    takeReviewToken();
    forgetReviewToken();
    expect(takeReviewToken()).toBeNull();
  });
});

describe("tellfixTransport and review links", () => {
  it("sends the review link's token with every report, and asks once whether to show", async () => {
    arriveWith("tfr_abc");
    const calls = stubBackend({ show: true, review: "valid", reviewer: { name: "Dana" } });
    const transport = tellfixTransport({ endpoint: "https://api.test/ingest/", projectKey: "pk_x" });

    expect(await transport.access?.()).toEqual({ show: true, review: "valid", reviewer: { name: "Dana" } });
    await transport.access?.();
    const asked = calls.filter((c) => c.url.endsWith("/access"));
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toBe("https://api.test/ingest/access");
    // Plain text, so the browser sends it without a preflight.
    expect(new Headers(asked[0]?.init.headers).get("content-type")).toMatch(/^text\/plain/);
    expect(JSON.parse(String(asked[0]?.init.body))).toEqual({ projectKey: "pk_x", reviewToken: "tfr_abc" });

    await transport.send(report);
    expect(sentJson(calls.at(-1))).toMatchObject({ projectKey: "pk_x", reviewToken: "tfr_abc" });
  });

  it("forgets a link the backend says no longer works, and reports go without it", async () => {
    arriveWith("tfr_revoked");
    const calls = stubBackend({ show: true, review: "invalid" });
    const transport = tellfixTransport({ endpoint: "https://api.test/ingest", projectKey: "pk_x" });
    expect((await transport.access?.())?.review).toBe("invalid");
    expect(takeReviewToken()).toBeNull();
    await transport.send(report);
    expect(sentJson(calls.at(-1))).not.toHaveProperty("reviewToken");
  });

  it("hides the widget when the backend says so", async () => {
    stubBackend({ show: false, review: "none" });
    const transport = tellfixTransport({ endpoint: "https://api.test/ingest", projectKey: "pk_x" });
    expect(await transport.access?.()).toEqual({ show: false, review: "none" });
  });

  it("holds the launcher back on the next page load only after the project hid the widget", async () => {
    const load = () => tellfixTransport({ endpoint: "https://api.test/ingest", projectKey: "pk_held" });
    stubBackend({ show: true, review: "none" });
    const first = load();
    expect(first.holdForAccess?.()).toBe(false);
    await first.access?.();

    stubBackend({ show: false, review: "none" });
    const second = load();
    expect(second.holdForAccess?.()).toBe(false);
    await second.access?.();
    expect(load().holdForAccess?.()).toBe(true);
    // Another project's widget is not held back.
    expect(tellfixTransport({ endpoint: "https://api.test/ingest", projectKey: "pk_other" }).holdForAccess?.()).toBe(
      false,
    );

    // A failed check changes nothing; a yes from the backend lets it show again.
    stubBackend(500);
    await load().access?.();
    expect(load().holdForAccess?.()).toBe(true);
    stubBackend({ show: true, review: "none" });
    await load().access?.();
    expect(load().holdForAccess?.()).toBe(false);
    // Turned off, nothing is held back.
    stubBackend({ show: false, review: "none" });
    await load().access?.();
    expect(
      tellfixTransport({
        endpoint: "https://api.test/ingest",
        projectKey: "pk_held",
        reviewLinks: false,
      }).holdForAccess?.(),
    ).toBe(false);
  });

  it("holds the launcher back on the next page load of a project with targeting rules", async () => {
    const load = () => tellfixTransport({ endpoint: "https://api.test/ingest", projectKey: "pk_targeted" });
    stubBackend({ show: true, review: "none", targeting: { excludePaths: ["/checkout/**"] } });
    await load().access?.();
    expect(load().holdForAccess?.()).toBe(true);
    // The rules are gone: it shows at once again.
    stubBackend({ show: true, review: "none" });
    await load().access?.();
    expect(load().holdForAccess?.()).toBe(false);
  });

  it("shows the widget when the backend can't be asked, or doesn't know the question", async () => {
    for (const answer of [new TypeError("offline"), 404, 500, { nothing: true }]) {
      stubBackend(answer);
      const transport = tellfixTransport({ endpoint: "https://api.test/ingest", projectKey: "pk_x" });
      expect(await transport.access?.(), String(answer)).toEqual(SHOW_WIDGET);
    }
  });

  it("does none of it when turned off", async () => {
    arriveWith("tfr_abc");
    const calls = stubBackend({ show: false, review: "none" });
    const transport = tellfixTransport({ endpoint: "https://api.test/ingest", projectKey: "pk_x", reviewLinks: false });
    expect(await transport.access?.()).toEqual(SHOW_WIDGET);
    await transport.send(report);
    expect(calls).toHaveLength(1);
    expect(sentJson(calls[0])).not.toHaveProperty("reviewToken");
    // The address is left as the host had it.
    expect(new URL(window.location.href).searchParams.get(REVIEW_LINK_PARAM)).toBe("tfr_abc");
  });
});

describe("the access check's time limit", () => {
  it("shows the widget when the backend doesn't answer in time", async () => {
    vi.useFakeTimers();
    // A request that never ends.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const transport = tellfixTransport({ endpoint: "https://api.test/ingest", projectKey: "pk_x" });
    const answer = transport.access?.();
    vi.advanceTimersByTime(ACCESS_TIMEOUT_MS);
    expect(await answer).toEqual(SHOW_WIDGET);
    vi.useRealTimers();
  });
});

describe("Tellfix.access", () => {
  it("asks the transport, and shows when the transport has no say", async () => {
    stubBackend({ show: false, review: "none" });
    const asking = createTellfix({
      transport: tellfixTransport({ endpoint: "https://api.test/ingest", projectKey: "pk_x" }),
      consoleErrors: false,
      trail: false,
    });
    expect((await asking.access()).show).toBe(false);

    const custom = createTellfix({ transport: { send: async () => ({}) }, consoleErrors: false, trail: false });
    expect(await custom.access()).toEqual(SHOW_WIDGET);
    asking.destroy();
    custom.destroy();
  });

  it("shows when the host's own transport fails to answer", async () => {
    const failing = createTellfix({
      transport: {
        send: async () => ({}),
        access: () => {
          throw new Error("their API is down");
        },
      },
      consoleErrors: false,
      trail: false,
    });
    expect(await failing.access()).toEqual(SHOW_WIDGET);
    const rejecting = createTellfix({
      transport: { send: async () => ({}), access: () => Promise.reject(new Error("down")) },
      consoleErrors: false,
      trail: false,
    });
    expect(await rejecting.access()).toEqual(SHOW_WIDGET);
    failing.destroy();
    rejecting.destroy();
  });

  it("holds the launcher back only when the transport says to", () => {
    const make = (transport: Parameters<typeof createTellfix>[0]["transport"]) =>
      createTellfix({ transport, consoleErrors: false, trail: false });
    const send = async () => ({});
    const holding = make({ send, holdForAccess: () => true });
    expect(holding.holdForAccess()).toBe(true);
    holding.destroy();
    expect(holding.holdForAccess()).toBe(false);
    expect(make({ send }).holdForAccess()).toBe(false);
    const throwing = () => {
      throw new Error("their storage is blocked");
    };
    expect(make({ send, holdForAccess: throwing }).holdForAccess()).toBe(false);
  });
});
