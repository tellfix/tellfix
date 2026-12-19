import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureUrl,
  loadRecordCapture,
  loadScreenshotCapture,
  RECORD_FILE,
  RECORD_GLOBAL,
  SCREENSHOT_FILE,
  SCREENSHOT_GLOBAL,
  siblingScriptLoader,
} from "./load-capture.ts";

const injected = () => Array.from(document.head.querySelectorAll("script"));
const published = window as unknown as Record<string, unknown>;

afterEach(() => {
  document.head.innerHTML = "";
  delete published[SCREENSHOT_GLOBAL];
  delete published[RECORD_GLOBAL];
});

describe("captureUrl", () => {
  it("sits beside the widget.js that loaded us, query and all dropped", () => {
    expect(captureUrl(SCREENSHOT_FILE, "https://app.tellfix.app/widget.js?v=3")).toBe(
      "https://app.tellfix.app/widget-capture-screenshot.js",
    );
    expect(captureUrl(RECORD_FILE, "https://cdn.test/tellfix/1.2/widget.js")).toBe(
      "https://cdn.test/tellfix/1.2/widget-capture-record.js",
    );
  });
});

describe("loadScreenshotCapture", () => {
  it("injects widget-capture-screenshot.js once and resolves with what it publishes", async () => {
    const first = loadScreenshotCapture("https://cdn.test/widget.js");
    const second = loadScreenshotCapture("https://cdn.test/widget.js");
    expect(injected()).toHaveLength(1);
    expect(injected()[0]?.src).toBe("https://cdn.test/widget-capture-screenshot.js");

    const lib = { domToCanvas: () => undefined };
    published[SCREENSHOT_GLOBAL] = lib;
    injected()[0]?.dispatchEvent(new Event("load"));

    await expect(first).resolves.toBe(lib);
    await expect(second).resolves.toBe(lib);
  });

  it("forgets a failed load so the next screenshot tries again", async () => {
    vi.resetModules();
    const { loadScreenshotCapture: load } = await import("./load-capture.ts");
    const failed = load("https://cdn.test/widget.js");
    injected()[0]?.dispatchEvent(new Event("error"));
    await expect(failed).rejects.toThrow(/widget-capture-screenshot\.js/);

    expect(injected()).toHaveLength(0);
    void load("https://cdn.test/widget.js").catch(() => {});
    expect(injected()).toHaveLength(1);
  });

  it("gives up on a load that hangs, so the next screenshot can try again", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    try {
      const { loadScreenshotCapture: load } = await import("./load-capture.ts");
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

  it("takes out a tag that loaded but published nothing", async () => {
    vi.resetModules();
    const { loadScreenshotCapture: load } = await import("./load-capture.ts");
    const empty = load("https://cdn.test/widget.js");
    injected()[0]?.dispatchEvent(new Event("load"));
    await expect(empty).rejects.toThrow("published nothing");
    expect(injected()).toHaveLength(0);
  });
});

describe("loadRecordCapture", () => {
  it("injects widget-capture-record.js independently from screenshot", async () => {
    const first = loadRecordCapture("https://cdn.test/widget.js");
    const second = loadRecordCapture("https://cdn.test/widget.js");
    expect(injected()).toHaveLength(1);
    expect(injected()[0]?.src).toBe("https://cdn.test/widget-capture-record.js");

    const lib = { record: () => undefined };
    published[RECORD_GLOBAL] = lib;
    injected()[0]?.dispatchEvent(new Event("load"));

    await expect(first).resolves.toBe(lib);
    await expect(second).resolves.toBe(lib);
  });
});

describe("siblingScriptLoader", () => {
  it("loads screenshot and record bundles independently from beside widget.js", async () => {
    const tag = document.createElement("script");
    tag.dataset.project = "pk_test";
    tag.dataset.endpoint = "https://api.test/ingest";
    tag.src = "https://cdn.test/widget.js";
    document.body.appendChild(tag);
    vi.resetModules();
    const { siblingScriptLoader: loader } = await import("./load-capture.ts");
    tag.remove();

    // Selecting screenshot injects ONLY widget-capture-screenshot.js
    const rasteriser = loader.rasteriser();
    expect(injected().map((s) => s.src)).toEqual(["https://cdn.test/widget-capture-screenshot.js"]);
    const screenshotLib = { domToCanvas: () => undefined };
    published[SCREENSHOT_GLOBAL] = screenshotLib;
    injected()[0]?.dispatchEvent(new Event("load"));
    expect((await rasteriser).domToCanvas).toBe(screenshotLib.domToCanvas);

    // Selecting record injects ONLY widget-capture-record.js
    const recorder = loader.recorder();
    expect(injected().map((s) => s.src)).toEqual([
      "https://cdn.test/widget-capture-screenshot.js",
      "https://cdn.test/widget-capture-record.js",
    ]);
    const recordLib = { record: () => undefined };
    published[RECORD_GLOBAL] = recordLib;
    injected()[1]?.dispatchEvent(new Event("load"));
    expect((await recorder).record).toBe(recordLib.record);
  });

  it("is a CaptureLoader", () => {
    expect(siblingScriptLoader).toEqual({
      recorder: expect.any(Function),
      rasteriser: expect.any(Function),
    });
  });
});
