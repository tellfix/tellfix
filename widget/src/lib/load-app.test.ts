import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_GLOBAL, appUrl, loadAppScript } from "./load-app.ts";

const injected = () => Array.from(document.head.querySelectorAll("script"));
const published = window as unknown as Record<string, unknown>;

afterEach(() => {
  document.head.innerHTML = "";
  delete published[APP_GLOBAL];
});

describe("appUrl", () => {
  it("resolves widget-app.js beside widget.js and drops any query string", () => {
    expect(appUrl("https://app.tellfix.app/widget.js?v=3")).toBe(
      "https://app.tellfix.app/widget-app.js",
    );
    expect(appUrl("https://cdn.test/tellfix/1.2/widget.js")).toBe(
      "https://cdn.test/tellfix/1.2/widget-app.js",
    );
  });
});

describe("loadAppScript", () => {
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
});
