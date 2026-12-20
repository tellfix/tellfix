import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureMetadata } from "./metadata.ts";
import { captureTrail, cut, PAYLOAD_BUDGET_BYTES, TRAIL_MAX, untracked, type Trail } from "./trail.ts";

const live: Trail[] = [];
const start = (...args: Parameters<typeof captureTrail>) => {
  const trail = captureTrail(...args);
  live.push(trail);
  return trail;
};
afterEach(() => {
  for (const trail of live.splice(0)) trail.stop();
  vi.restoreAllMocks();
});

const logged = (trail: Trail, until?: number) => trail.snapshot(until).console ?? [];
const made = (trail: Trail) => trail.snapshot().requests ?? [];

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("console", () => {
  // The host's own lines still reach the real console; keep test output quiet.
  beforeEach(() => {
    for (const level of ["error", "warn", "info", "log", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });

  it("keeps errors and warnings with their times, and not console.log, by default", () => {
    const trail = start({ network: false });
    const before = Date.now();
    console.warn("deprecated prop", { a: 1 });
    console.error("boom");
    console.log("user", { email: "a@b.test" });
    console.info("hi");
    const kept = logged(trail);
    expect(kept.map(({ level, text }) => ({ level, text }))).toEqual([
      { level: "warn", text: 'deprecated prop {"a":1}' },
      { level: "error", text: "boom" },
    ]);
    expect(kept[0]?.at).toBeGreaterThanOrEqual(before);
  });

  it("keeps every level when asked", () => {
    const trail = start({ network: false, console: "all" });
    console.log("one");
    console.info("two");
    console.debug("three");
    expect(logged(trail).map((m) => m.level)).toEqual(["log", "info", "debug"]);
  });

  it("keeps none when told not to, and leaves the console alone", () => {
    const warn = console.warn;
    const trail = start({ network: false, console: false, actions: false });
    expect(console.warn).toBe(warn);
    console.warn("x");
    // left out, not empty: "none kept" mustn't read as "none logged"
    expect(trail.snapshot()).toEqual({});
  });

  it("counts a line logged again rather than keeping copies", () => {
    const trail = start({ network: false });
    for (let i = 0; i < 5; i++) console.warn("retrying");
    console.error("retrying");
    expect(logged(trail).map(({ level, repeats }) => ({ level, repeats }))).toEqual([
      { level: "warn", repeats: 5 },
      { level: "error", repeats: undefined },
    ]);
  });

  it("keeps a line logged again after a second as its own, with its own time", () => {
    const trail = start({ network: false });
    const now = vi.spyOn(Date, "now");
    // a burst within a second: one line
    for (const at of [1_000, 1_400, 1_900]) {
      now.mockReturnValue(at);
      console.error("Payment failed");
    }
    // the same error again, eight seconds on: news, not a repeat
    now.mockReturnValue(10_000);
    console.error("Payment failed");
    expect(logged(trail).map(({ at, repeats }) => ({ at, repeats }))).toEqual([
      { at: 1_000, repeats: 3 },
      { at: 10_000, repeats: undefined },
    ]);
  });

  it("gives a loop that runs on a line a second, so the timeline shows it running", () => {
    const trail = start({ network: false });
    const now = vi.spyOn(Date, "now");
    for (let at = 0; at < 3_000; at += 250) {
      now.mockReturnValue(at);
      console.warn("retrying");
    }
    expect(logged(trail).map(({ at, repeats }) => ({ at, repeats }))).toEqual([
      { at: 0, repeats: 5 },
      { at: 1_250, repeats: 5 },
      { at: 2_500, repeats: 2 },
    ]);
  });

  it("when full, lets go of a line that keeps coming back before one logged once", () => {
    const trail = start({ network: false });
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    console.error("TypeError: token is undefined");
    // a poll that fails every two seconds, long enough to fill the buffer
    for (let i = 1; i <= TRAIL_MAX + 20; i++) {
      now.mockReturnValue(i * 2_000);
      console.error("Failed to fetch status");
    }
    const kept = logged(trail);
    expect(kept).toHaveLength(TRAIL_MAX);
    expect(kept[0]?.text).toBe("TypeError: token is undefined");
    // the latest of the repeated line stay, up to the report
    expect(kept.at(-1)?.at).toBe((TRAIL_MAX + 20) * 2_000);
  });

  it("keeps the last 50 and cuts very long lines", () => {
    const trail = start({ network: false });
    for (let i = 0; i < TRAIL_MAX + 5; i++) console.error(`e-${i}`);
    console.error("x".repeat(10_000));
    const kept = logged(trail);
    expect(kept).toHaveLength(TRAIL_MAX);
    expect(kept[0]?.text).toBe("e-6");
    expect(kept.at(-1)?.text).toHaveLength(2_000);
  });

  it("hears uncaught errors", () => {
    const trail = start({ network: false });
    window.dispatchEvent(new ErrorEvent("error", { message: "cart is undefined" }));
    expect(logged(trail)).toMatchObject([{ level: "error", text: "cart is undefined" }]);
  });

  it("puts the console back once the last trail stops", () => {
    const { warn, log } = console;
    const a = captureTrail({ network: false, console: "all" });
    const b = captureTrail({ network: false });
    expect(console.warn).not.toBe(warn);
    a.stop();
    expect(console.log).toBe(log);
    expect(console.warn).not.toBe(warn);
    b.stop();
    expect(console.warn).toBe(warn);
  });
});

describe("requests", () => {
  /** A fetch that answers each address from a table, or never for "/hang". */
  function stubFetch(answers: Record<string, number | Error> = {}) {
    const fake = vi.fn((input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, location.href).pathname;
      if (path === "/hang") return new Promise<Response>(() => {});
      const answer = answers[path] ?? 200;
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(new Response(null, { status: answer }));
    });
    vi.stubGlobal("fetch", fake);
    return fake;
  }
  afterEach(() => vi.unstubAllGlobals());

  it("keeps each request's method, address, status and time, and hands back what fetch gave", async () => {
    const fake = stubFetch({ "/api/pay": 500 });
    const trail = start({ console: false });
    const res = await fetch("/api/pay?token=abc&step=2", { method: "post", body: "secret body" });
    expect(res.status).toBe(500);
    expect(fake).toHaveBeenCalledWith("/api/pay?token=abc&step=2", { method: "post", body: "secret body" });
    await settle();
    const [entry] = made(trail);
    expect(entry).toMatchObject({
      method: "POST",
      url: `${location.origin}/api/pay?token=redacted&step=2`,
      status: 500,
    });
    expect(entry?.ms).toBeGreaterThanOrEqual(0);
    // nothing of the body or headers is kept
    expect(JSON.stringify(entry)).not.toContain("secret");
  });

  it("reads a Request, and says how a request failed or that it's still running", async () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    stubFetch({ "/down": new TypeError("Failed to fetch"), "/gone": abort });
    const trail = start({ console: false });
    await fetch(new Request("https://api.test/items", { method: "PUT" }));
    await expect(fetch("/down")).rejects.toThrow("Failed to fetch");
    await expect(fetch("/gone")).rejects.toBe(abort);
    void fetch("/hang");
    await settle();
    expect(made(trail).map(({ method, url, status, failed }) => ({ method, url, status, failed }))).toEqual([
      { method: "PUT", url: "https://api.test/items", status: 200, failed: undefined },
      { method: "GET", url: `${location.origin}/down`, status: undefined, failed: "network" },
      { method: "GET", url: `${location.origin}/gone`, status: undefined, failed: "aborted" },
      { method: "GET", url: `${location.origin}/hang`, status: undefined, failed: undefined },
    ]);
  });

  it("leaves out its own upload, the addresses it's told to, and what isn't the network", async () => {
    stubFetch();
    const trail = start({ console: false, ignore: ["/health", /analytics\.test/] });
    await untracked(() => fetch("/api/ingest"));
    await fetch("/health");
    await fetch("https://analytics.test/collect");
    await fetch("data:text/plain,hi");
    await fetch("/api/cart");
    await settle();
    expect(made(trail).map((r) => r.url)).toEqual([`${location.origin}/api/cart`]);
  });

  it("when full, lets go of a request that went fine before a failure", async () => {
    stubFetch({ "/broken": 500 });
    const trail = start({ console: false });
    await fetch("/broken");
    for (let i = 0; i < TRAIL_MAX; i++) await fetch(`/ok-${i}`);
    await settle();
    const kept = made(trail);
    expect(kept).toHaveLength(TRAIL_MAX);
    expect(kept[0]?.url).toBe(`${location.origin}/broken`);
    expect(kept[1]?.url).toBe(`${location.origin}/ok-1`);
  });

  it("keeps a request going when its address can't be read", async () => {
    const fake = vi.fn(() => Promise.resolve(new Response(null)));
    vi.stubGlobal("fetch", fake);
    start({ console: false });
    // a URL() that throws: the wrapper's problem, never the request's
    vi.spyOn(globalThis, "URL").mockImplementation(() => {
      throw new TypeError("Invalid URL");
    });
    await expect(fetch("/fine")).resolves.toBeInstanceOf(Response);
    expect(fake).toHaveBeenCalledOnce();
  });

  it("hears XMLHttpRequest too", () => {
    const listeners = new Map<string, () => void>();
    class FakeXhr {
      status = 0;
      opened: unknown[] = [];
      open(...args: unknown[]) {
        this.opened = args;
      }
      send() {}
      addEventListener(type: string, fn: () => void) {
        listeners.set(type, fn);
      }
    }
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const trail = start({ console: false });
    const ok = new FakeXhr();
    ok.open("get", "/api/me?session=s3cret");
    ok.send();
    // the page's own call reached the real open
    expect(ok.opened).toEqual(["get", "/api/me?session=s3cret"]);
    ok.status = 401;
    listeners.get("loadend")?.();
    const timedOut = new FakeXhr();
    timedOut.open("post", "/api/slow");
    timedOut.send();
    listeners.get("timeout")?.();
    listeners.get("loadend")?.();
    expect(made(trail).map(({ method, url, status, failed }) => ({ method, url, status, failed }))).toEqual([
      { method: "GET", url: `${location.origin}/api/me?session=redacted`, status: 401, failed: undefined },
      { method: "POST", url: `${location.origin}/api/slow`, status: undefined, failed: "timeout" },
    ]);
  });

  it("puts fetch and XMLHttpRequest back once the last trail stops", () => {
    const fake = stubFetch();
    const { open, send } = XMLHttpRequest.prototype;
    const a = captureTrail({ console: false });
    const b = captureTrail({ console: false });
    expect(window.fetch).not.toBe(fake);
    a.stop();
    expect(window.fetch).not.toBe(fake);
    b.stop();
    expect(window.fetch).toBe(fake);
    expect(XMLHttpRequest.prototype.open).toBe(open);
    expect(XMLHttpRequest.prototype.send).toBe(send);
  });

  it("resolves an address as fetch does, against the page's <base href>", async () => {
    stubFetch();
    const base = document.head.appendChild(document.createElement("base"));
    base.href = "https://api.example.test/v1/";
    try {
      const trail = start({ console: false });
      await fetch("users");
      expect(made(trail)[0]?.url).toBe("https://api.example.test/v1/users");
    } finally {
      base.remove();
    }
  });

  it("ignores every match of a /g pattern, not every other one", async () => {
    stubFetch();
    const trail = start({ console: false, ignore: [/analytics/g] });
    for (let i = 0; i < 4; i++) await fetch("/analytics/hit");
    await fetch("/api/cart");
    expect(made(trail).map((r) => new URL(r.url).pathname)).toEqual(["/api/cart"]);
  });

  it("never gives a negative time when the clock is set back mid-request", async () => {
    stubFetch();
    const trail = start({ console: false });
    const now = vi.spyOn(Date, "now").mockReturnValue(5_000);
    const pending = fetch("/api/cart");
    now.mockReturnValue(3_000);
    await pending;
    expect(trail.snapshot(10_000).requests).toMatchObject([{ at: 5_000, ms: 0 }]);
  });

  it("leaves requests out, rather than empty, when they're turned off", () => {
    const trail = start({ console: "warn", network: false, actions: false });
    expect(trail.snapshot()).toEqual({ console: [] });
  });

  it("holds what came before `until`, so later requests can't push it out", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let finish: (status: number) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) =>
        String(input) === "/api/slow"
          ? new Promise<Response>((resolve) => (finish = (status) => resolve(new Response(null, { status }))))
          : Promise.resolve(new Response(null, { status: 200 })),
      ),
    );
    const trail = start();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    await fetch("/api/pay");
    const slow = fetch("/api/slow");
    console.warn("stock low");
    const read = trail.hold(1_000);
    // the user writes the report: the app polls, and logs the same warning again
    // well inside the second in which it counts as a repeat
    now.mockReturnValue(1_500);
    console.warn("stock low");
    now.mockReturnValue(2_000);
    for (let i = 0; i < TRAIL_MAX + 10; i++) await fetch("/api/poll");
    expect(made(trail).some((r) => r.url.endsWith("/api/pay"))).toBe(false);
    finish(504);
    await slow;
    const held = read();
    expect(held.requests?.map((r) => [new URL(r.url).pathname, r.status])).toEqual([
      ["/api/pay", 200],
      // still running when held, its status filled in once it ended
      ["/api/slow", 504],
    ]);
    expect(held.console).toMatchObject([{ text: "stock low" }]);
    expect(held.console?.[0]).not.toHaveProperty("repeats");
  });
});

describe("snapshot", () => {
  it("stops at `until`, and hands out copies", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const trail = start({ network: false });
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000);
    console.error("before");
    now.mockReturnValue(2_000);
    console.error("after");
    const kept = logged(trail, 1_500);
    expect(kept.map((m) => m.text)).toEqual(["before"]);
    kept[0]!.text = "changed";
    expect(logged(trail)[0]?.text).toBe("before");
  });

  it("cuts a long line without splitting an emoji", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(cut("ab😀", 3)).toBe("ab");
    expect(cut("ab😀", 4)).toBe("ab😀");
    expect(cut("abc", 2)).toBe("ab");
    const trail = start({ network: false });
    console.error(`${"x".repeat(1_999)}😀 and more`);
    const [entry] = logged(trail);
    expect(entry?.text).toBe("x".repeat(1_999));
    // no half of a pair left at the end: what Postgres' JSON takes
    expect(entry?.text).not.toMatch(/[\uD800-\uDBFF]$/);
  });
});

describe("capturePayloads", () => {
  afterEach(() => vi.unstubAllGlobals());

  it('records redacted headers and bodies on 400+ and network failures when capturePayloads is "errors", omitting 2xx', async () => {
    const fake = vi.fn((input: RequestInfo | URL) => {
      const path = new URL(String(input), location.href).pathname;
      if (path === "/api/ok") {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (path === "/api/down") {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: "Promo validation failed", code: "PROMO_EXPIRED", token: "secret_tok" }), {
          status: 500,
          headers: { "content-type": "application/json", "set-cookie": "sid=abc", "x-request-id": "req_1" },
        }),
      );
    });
    vi.stubGlobal("fetch", fake);

    const trail = start({ console: false, capturePayloads: "errors", redactHeaders: ["x-custom-secret"] });
    await fetch("/api/ok", {
      method: "POST",
      headers: { Authorization: "Bearer secret", "Content-Type": "application/json" },
      body: JSON.stringify({ cartId: "c1" }),
    });
    await fetch("/api/checkout", {
      method: "POST",
      headers: {
        Authorization: "Bearer secret",
        Cookie: "sid=123",
        "X-Custom-Secret": "shh",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ promoCode: "SAVE20", password: "pw" }),
    });
    await expect(
      fetch("/api/down", {
        method: "POST",
        headers: { Authorization: "Bearer secret", "Content-Type": "application/json" },
        body: JSON.stringify({ token: "t1", step: 2 }),
      }),
    ).rejects.toThrow("Failed to fetch");
    await settle();

    const [ok, failed, down] = made(trail);
    expect(ok?.requestHeaders).toBeUndefined();
    expect(ok?.responseHeaders).toBeUndefined();
    expect(ok?.requestBody).toBeUndefined();
    expect(ok?.responseBody).toBeUndefined();

    expect(failed?.requestHeaders).toEqual({
      authorization: "redacted",
      cookie: "redacted",
      "x-custom-secret": "redacted",
      "content-type": "application/json",
    });
    expect(failed?.responseHeaders).toEqual({
      "content-type": "application/json",
      "set-cookie": "redacted",
      "x-request-id": "req_1",
    });
    expect(JSON.parse(failed?.requestBody ?? "{}")).toEqual({ promoCode: "SAVE20", password: "redacted" });
    expect(JSON.parse(failed?.responseBody ?? "{}")).toEqual({
      error: "Promo validation failed",
      code: "PROMO_EXPIRED",
      token: "redacted",
    });

    expect(down?.failed).toBe("network");
    expect(down?.requestHeaders).toEqual({ authorization: "redacted", "content-type": "application/json" });
    expect(JSON.parse(down?.requestBody ?? "{}")).toEqual({ token: "redacted", step: 2 });
  });

  it('captures 2xx payloads when capturePayloads is "all", skips binary responses, and truncates to maxBodyBytes', async () => {
    const fake = vi.fn((input: RequestInfo | URL) => {
      const path = new URL(String(input), location.href).pathname;
      if (path === "/api/img") {
        return Promise.resolve(new Response("binary-bytes", { status: 500, headers: { "content-type": "image/png" } }));
      }
      return Promise.resolve(new Response("a".repeat(200), { status: 200, headers: { "content-type": "text/plain" } }));
    });
    vi.stubGlobal("fetch", fake);

    const trail = start({ console: false, capturePayloads: "all", maxBodyBytes: 50 });
    await fetch("/api/text");
    await fetch("/api/img");
    await settle();

    const [text, img] = made(trail);
    expect(text?.responseBody).toBe("a".repeat(50));
    expect(img?.responseBody).toBeUndefined();
    expect(img?.responseHeaders).toEqual({ "content-type": "image/png" });
  });

  it("swallows clone/read errors so host fetch requests never fail", async () => {
    const brokenResponse = {
      status: 500,
      headers: new Headers({ "content-type": "application/json" }),
      clone() {
        throw new Error("Body already disturbed");
      },
    } as unknown as Response;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(brokenResponse)),
    );

    const trail = start({ console: false, capturePayloads: "errors" });
    const res = await fetch("/api/broken");
    expect(res).toBe(brokenResponse);
    await settle();

    const [entry] = made(trail);
    expect(entry?.status).toBe(500);
    expect(entry?.responseBody).toBeUndefined();
  });

  it("captures redacted XMLHttpRequest payloads when enabled and restores setRequestHeader on stop", () => {
    const listeners = new Map<string, () => void>();
    class FakeXhr {
      status = 0;
      responseType = "";
      responseText = "";
      responseHeaders = "";
      open() {}
      setRequestHeader() {}
      send() {}
      getAllResponseHeaders() {
        return this.responseHeaders;
      }
      addEventListener(type: string, fn: () => void) {
        listeners.set(type, fn);
      }
    }
    const origSetHeader = FakeXhr.prototype.setRequestHeader;
    vi.stubGlobal("XMLHttpRequest", FakeXhr);

    const trail = start({ console: false, capturePayloads: "errors" });
    const xhr = new FakeXhr();
    xhr.open();
    // open with method/url via prototype
    (xhr.open as unknown as (m: string, u: string) => void)("POST", "/api/xhr");
    (xhr.setRequestHeader as unknown as (k: string, v: string) => void)("Authorization", "Bearer topsecret");
    (xhr.setRequestHeader as unknown as (k: string, v: string) => void)("Content-Type", "application/json");
    (xhr.send as unknown as (b: string) => void)(JSON.stringify({ password: "secret", item: "kbd" }));
    xhr.status = 500;
    xhr.responseHeaders = "Content-Type: application/json\r\nSet-Cookie: sid=xyz\r\n";
    xhr.responseText = JSON.stringify({ error: "fail", token: "abc" });
    listeners.get("loadend")?.();

    const [entry] = made(trail);
    expect(entry?.status).toBe(500);
    expect(entry?.requestHeaders).toEqual({ authorization: "redacted", "content-type": "application/json" });
    expect(entry?.responseHeaders).toEqual({ "content-type": "application/json", "set-cookie": "redacted" });
    expect(JSON.parse(entry?.requestBody ?? "{}")).toEqual({ password: "redacted", item: "kbd" });
    expect(JSON.parse(entry?.responseBody ?? "{}")).toEqual({ error: "fail", token: "redacted" });

    trail.stop();
    expect(FakeXhr.prototype.setRequestHeader).toBe(origSetHeader);
  });

  it("redacts a URLSearchParams body as a form when the page sets no type", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("no", { status: 401 }))),
    );
    const trail = start({ console: false, capturePayloads: "errors" });
    await fetch("/login", { method: "POST", body: new URLSearchParams({ user: "maya", password: "hunter2" }) });
    await settle();
    expect(made(trail)[0]?.requestBody).toBe("user=maya&password=redacted");
  });

  it("reads a response only as far as it captures, and skips event streams", async () => {
    let pulled = 0;
    const endless = () =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          controller.enqueue(new TextEncoder().encode("x".repeat(16_384)));
        },
      });
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          String(input).includes("events")
            ? new Response(endless(), { status: 200, headers: { "content-type": "text/event-stream" } })
            : new Response(endless(), { status: 200, headers: { "content-type": "text/csv" } }),
        ),
      ),
    );
    const trail = start({ console: false, capturePayloads: "all", maxBodyBytes: 100 });
    await fetch("/export.csv");
    for (let i = 0; i < 20; i++) await settle();
    const [csv] = made(trail);
    expect(csv?.responseBody).toBe("x".repeat(100));
    // a bounded read, not the whole endless body
    expect(pulled).toBeLessThan(40);

    await fetch("/events");
    await settle();
    expect(made(trail)[1]?.responseBody).toBeUndefined();
  });

  it("drops the oldest fine payloads first so a report stays under ingest's JSON cap", async () => {
    const big = "\u4e2d".repeat(8_192); // 3 UTF-8 bytes a character
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          new Response(big, {
            status: String(input).includes("fail") ? 500 : 200,
            headers: { "content-type": "text/plain" },
          }),
        ),
      ),
    );
    const trail = start({ console: false, capturePayloads: "all", maxBodyBytes: 8_192 });
    await fetch("/fail-first", { method: "POST", body: big });
    for (let i = 0; i < 40; i++) await fetch(`/ok-${i}`, { method: "POST", body: big });
    for (let i = 0; i < 20; i++) await settle();

    const requests = made(trail);
    expect(requests).toHaveLength(41);
    const bytes = new TextEncoder().encode(
      JSON.stringify(requests.map((r) => [r.requestHeaders, r.responseHeaders, r.requestBody, r.responseBody])),
    ).length;
    expect(bytes).toBeLessThanOrEqual(PAYLOAD_BUDGET_BYTES + 4_096);
    // the failure keeps its payload; the oldest fine ones lost theirs, the newest kept them
    expect(requests[0]?.responseBody).toBe(big);
    expect(requests[1]?.responseBody).toBeUndefined();
    expect(requests.at(-1)?.responseBody).toBe(big);
    // every request is still listed
    expect(requests.every((r) => r.status !== undefined)).toBe(true);
  });
});

describe("actions", () => {
  const acted = (trail: Trail, until?: number) => trail.snapshot(until).actions ?? [];

  afterEach(() => {
    document.body.innerHTML = "";
    history.replaceState(null, "", "/");
  });

  it("captures clicks with CSS selector and safe non-PII label on interactive elements", () => {
    const trail = start({ console: false, network: false });
    const btn = document.createElement("button");
    btn.id = "checkout-btn";
    btn.innerHTML = "<span>Place Order</span>";
    const maskedBtn = document.createElement("button");
    maskedBtn.id = "secret-btn";
    maskedBtn.className = "rr-mask";
    maskedBtn.textContent = "Card 4242";
    const card = document.createElement("div");
    card.id = "promo-card";
    card.textContent = "Private user note";
    document.body.append(btn, maskedBtn, card);

    btn.querySelector("span")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    maskedBtn.click();
    card.click();

    expect(acted(trail).map(({ type, target, label }) => ({ type, target, label }))).toEqual([
      { type: "click", target: "button#checkout-btn", label: "Place Order" },
      { type: "click", target: "button#secret-btn", label: undefined },
      { type: "click", target: "div#promo-card", label: undefined },
    ]);
    expect(JSON.stringify(acted(trail))).not.toContain("Card 4242");
    expect(JSON.stringify(acted(trail))).not.toContain("Private user note");
  });

  it("captures form input and change events without ever recording typed values, and coalesces rapid repeats", () => {
    const trail = start({ console: false, network: false });
    const now = vi.spyOn(Date, "now");

    const email = document.createElement("input");
    email.id = "email";
    email.type = "email";
    email.value = "alice@example.com";

    const password = document.createElement("input");
    password.id = "pwd";
    password.type = "password";
    password.value = "hunter2-secret";

    const notes = document.createElement("textarea");
    notes.id = "notes";
    notes.value = "Confidential medical details";

    document.body.append(email, password, notes);

    // Rapid typing + blur change on the same input within 1s collapses into one entry
    for (const at of [1_000, 1_200, 1_500]) {
      now.mockReturnValue(at);
      email.dispatchEvent(new Event("input", { bubbles: true }));
    }
    now.mockReturnValue(1_700);
    email.dispatchEvent(new Event("change", { bubbles: true }));

    // Typing again after > 1s creates a new entry
    now.mockReturnValue(3_500);
    email.dispatchEvent(new Event("input", { bubbles: true }));

    now.mockReturnValue(4_000);
    password.dispatchEvent(new Event("input", { bubbles: true }));

    now.mockReturnValue(5_000);
    notes.dispatchEvent(new Event("input", { bubbles: true }));

    expect(acted(trail)).toEqual([
      { at: 1_000, type: "input", target: "input#email", repeats: 4 },
      { at: 3_500, type: "input", target: "input#email" },
      { at: 4_000, type: "input", target: "input#pwd" },
      { at: 5_000, type: "input", target: "textarea#notes" },
    ]);
    const serialized = JSON.stringify(acted(trail));
    expect(serialized).not.toContain("alice@example.com");
    expect(serialized).not.toContain("hunter2-secret");
    expect(serialized).not.toContain("Confidential");
  });

  it("captures SPA navigations via pushState, replaceState, popstate, and hashchange with redacted URLs", () => {
    const trail = start({ console: false, network: false });
    const now = vi.spyOn(Date, "now");

    now.mockReturnValue(1_000);
    history.pushState({ step: 1 }, "", "/checkout?token=secret123&step=1");

    // State-only replaceState (no URL) is not a navigation
    now.mockReturnValue(1_500);
    history.replaceState({ step: 1, dirty: true }, "");

    now.mockReturnValue(2_000);
    history.replaceState({ step: 2 }, "", "/checkout?api_key=abc&step=2");

    now.mockReturnValue(3_000);
    window.dispatchEvent(new PopStateEvent("popstate"));

    // Hash click firing both popstate and hashchange within 100ms deduplicates
    now.mockReturnValue(4_000);
    history.pushState(null, "", "/checkout#summary");
    now.mockReturnValue(4_010);
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    expect(acted(trail)).toEqual([
      { at: 1_000, type: "navigate", url: `${location.origin}/checkout?token=redacted&step=1` },
      { at: 2_000, type: "navigate", url: `${location.origin}/checkout?api_key=redacted&step=2` },
      { at: 3_000, type: "navigate", url: `${location.origin}/checkout?api_key=redacted&step=2` },
      { at: 4_000, type: "navigate", url: `${location.origin}/checkout#summary` },
    ]);
    expect(JSON.stringify(acted(trail))).not.toContain("secret123");
    expect(JSON.stringify(acted(trail))).not.toContain("abc");
  });

  it("excludes clicks and inputs inside Tellfix shadow DOM and own UI controls", () => {
    const trail = start({ console: false, network: false });

    const host = document.createElement("div");
    host.setAttribute("data-tellfix-host", "");
    const shadow = host.attachShadow({ mode: "open" });
    const shadowBtn = document.createElement("button");
    shadowBtn.textContent = "Submit feedback";
    const shadowInput = document.createElement("input");
    shadow.append(shadowBtn, shadowInput);

    const trigger = document.createElement("button");
    trigger.setAttribute("data-tellfix", "");
    trigger.textContent = "Report bug";

    const pageBtn = document.createElement("button");
    pageBtn.id = "real-btn";
    pageBtn.textContent = "Save";

    document.body.append(host, trigger, pageBtn);

    shadowBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    shadowInput.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    trigger.click();
    pageBtn.click();

    expect(acted(trail).map(({ type, target, label }) => ({ type, target, label }))).toEqual([
      { type: "click", target: "button#real-btn", label: "Save" },
    ]);
  });

  it("caps the action ring buffer at TRAIL_MAX and supports hold(until)", () => {
    const trail = start({ console: false, network: false });
    const now = vi.spyOn(Date, "now");
    const btn = document.createElement("button");
    btn.id = "step";
    document.body.append(btn);

    for (let i = 0; i < TRAIL_MAX + 5; i++) {
      now.mockReturnValue((i + 1) * 1_000);
      btn.id = `step-${i}`;
      btn.click();
    }

    const kept = acted(trail);
    expect(kept).toHaveLength(TRAIL_MAX);
    expect(kept[0]?.target).toBe("button#step-5");
    expect(kept.at(-1)?.target).toBe(`button#step-${TRAIL_MAX + 4}`);

    const held = trail.hold(10_000);
    now.mockReturnValue(999_000);
    btn.id = "after-hold";
    btn.click();
    expect(held().actions?.every((a) => a.at <= 10_000)).toBe(true);
    expect(held().actions?.some((a) => a.target === "button#after-hold")).toBe(false);
  });

  it("attaches no DOM or history listeners and omits actions when actions: false", () => {
    const origPush = history.pushState;
    const origReplace = history.replaceState;
    const docListen = vi.spyOn(document, "addEventListener");
    const winListen = vi.spyOn(window, "addEventListener");

    const trail = start({ console: false, network: false, actions: false });
    expect(history.pushState).toBe(origPush);
    expect(history.replaceState).toBe(origReplace);
    expect(docListen).not.toHaveBeenCalled();
    expect(winListen).not.toHaveBeenCalled();

    const btn = document.createElement("button");
    btn.id = "ignored";
    document.body.append(btn);
    btn.click();
    history.pushState({}, "", "/ignored");

    expect(trail.snapshot()).toEqual({});
    expect(captureMetadata({ trail: trail.snapshot() })).not.toHaveProperty("actions");
  });

  it("restores history methods once the last trail stops and forwards actions in captureMetadata", () => {
    const origPush = history.pushState;
    const origReplace = history.replaceState;
    const a = captureTrail({ console: false, network: false });
    const b = captureTrail({ console: false, network: false });

    expect(history.pushState).not.toBe(origPush);
    history.pushState({}, "", "/cart");

    const meta = captureMetadata({ trail: a.snapshot() });
    expect(meta.actions).toMatchObject([{ type: "navigate", url: `${location.origin}/cart` }]);

    a.stop();
    expect(history.pushState).not.toBe(origPush);
    b.stop();
    expect(history.pushState).toBe(origPush);
    expect(history.replaceState).toBe(origReplace);
  });
});
