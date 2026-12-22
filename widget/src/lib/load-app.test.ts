import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_GLOBAL, appUrl, loadAppScript } from "./load-app.ts";
import { SIBLING_LOAD_TIMEOUT_MS, siblingUrl } from "./sibling-script.ts";

const injected = () => Array.from(document.head.querySelectorAll("script"));
const published = window as unknown as Record<string, unknown>;

afterEach(() => {
  document.head.innerHTML = "";
  delete published[APP_GLOBAL];
});

describe("appUrl", () => {
  it("resolves widget-app.js beside widget.js and drops any query string", () => {
    expect(appUrl("https://app.tellfix.app/widget.js?v=3")).toBe("https://app.tellfix.app/widget-app.js");
    expect(appUrl("https://cdn.test/tellfix/1.2/widget.js")).toBe("https://cdn.test/tellfix/1.2/widget-app.js");
  });
});

describe("siblingUrl", () => {
  it("asks for a sibling by its content hash, so a release busts caches but keeps the file's name", () => {
    expect(siblingUrl("widget-app.js", "https://app.tellfix.app/widget.js?project=pk_1", "1a2b3c4d5e")).toBe(
      "https://app.tellfix.app/widget-app.js?v=1a2b3c4d5e",
    );
  });
});

describe("loadAppScript", () => {
  it("passes widget.js's nonce on, for a page whose CSP allows scripts by nonce", async () => {
    vi.resetModules();
    const { loadAppScript: load } = await import("./load-app.ts");
    void load("https://cdn.test/widget.js", 1_000, "n0nce").catch(() => {});
    expect(injected()[0]?.nonce).toBe("n0nce");
    injected()[0]?.dispatchEvent(new Event("error"));
  });

  it("injects widget-app.js once and resolves with what it publishes", async () => {
    const first = loadAppScript("https://cdn.test/widget.js");
    const second = loadAppScript("https://cdn.test/widget.js");
    expect(injected()).toHaveLength(1);
    expect(injected()[0]?.src).toBe("https://cdn.test/widget-app.js");

    const bundle = { mount: () => undefined };
    published[APP_GLOBAL] = bundle;
    injected()[0]?.dispatchEvent(new Event("load"));

    await expect(first).resolves.toBe(bundle);
    await expect(second).resolves.toBe(bundle);
  });

  it("uses a script that arrived after its attempt timed out, without asking again", async () => {
    vi.resetModules();
    const { loadAppScript: load } = await import("./load-app.ts");
    await expect(load("https://cdn.test/widget.js", 1)).rejects.toThrow("Timed out");
    const bundle = { mount: () => undefined };
    published[APP_GLOBAL] = bundle;
    await expect(load("https://cdn.test/widget.js")).resolves.toBe(bundle);
    expect(injected()).toHaveLength(0);
  });

  it("forgets a failed load so the next open retries cleanly", async () => {
    vi.resetModules();
    const { loadAppScript: load } = await import("./load-app.ts");
    const failed = load("https://cdn.test/widget.js");
    injected()[0]?.dispatchEvent(new Event("error"));
    await expect(failed).rejects.toThrow(/widget-app\.js/);

    expect(injected()).toHaveLength(0);
    const retry = load("https://cdn.test/widget.js");
    expect(injected()).toHaveLength(1);

    const bundle = { mount: () => undefined };
    published[APP_GLOBAL] = bundle;
    injected()[0]?.dispatchEvent(new Event("load"));
    await expect(retry).resolves.toBe(bundle);
  });

  it("gives up on a hanging load so a retry can succeed", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    try {
      const { loadAppScript: load } = await import("./load-app.ts");
      const hung = load("https://cdn.test/widget.js", 1_000);
      const settled = expect(hung).rejects.toThrow("Timed out");
      expect(injected()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_000);
      await settled;
      expect(injected()).toHaveLength(0);

      void load("https://cdn.test/widget.js", 1_000).catch(() => {});
      expect(injected()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects and cleans up if widget-app.js loaded without publishing", async () => {
    vi.resetModules();
    const { loadAppScript: load } = await import("./load-app.ts");
    const empty = load("https://cdn.test/widget.js");
    injected()[0]?.dispatchEvent(new Event("load"));
    await expect(empty).rejects.toThrow("published nothing");
    expect(injected()).toHaveLength(0);
  });

  it("times out after 10 seconds by default and removes the hanging script tag", async () => {
    expect(SIBLING_LOAD_TIMEOUT_MS).toBe(10_000);
    vi.resetModules();
    vi.useFakeTimers();
    try {
      const { loadAppScript: load } = await import("./load-app.ts");
      const hung = load("https://cdn.test/widget.js");
      const settled = expect(hung).rejects.toThrow("Timed out");
      expect(injected()).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(9_999);
      expect(injected()).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      await settled;
      expect(injected()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
