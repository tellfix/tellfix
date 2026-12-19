import { describe, expect, it, vi } from "vitest";

// embed.ts runs on import. Here the tag is the one a loader that can only set
// a URL adds, as Google Tag Manager's injectScript does: no data-* attributes,
// every setting in the query string of its src.

const handle = vi.hoisted(() => ({
  open: vi.fn(),
  start: vi.fn(),
  close: vi.fn(),
  identify: vi.fn(),
  setFields: vi.fn(),
  setSentry: vi.fn(),
}));
const mount = vi.hoisted(() => vi.fn(() => handle));
vi.mock("./mount.tsx", () => ({ mount }));

describe("widget.js configured by its URL", () => {
  it("mounts with the URL's settings on first open, and loads sibling capture bundles from beside it", async () => {
    const tag = document.createElement("script");
    const ingest = encodeURIComponent("https://app.tellfix.app/ingest");
    tag.src = `https://app.tellfix.app/widget.js?project=pk_gtm&endpoint=${ingest}&position=bottom-left&theme=system&feature-requests=off`;
    document.head.appendChild(tag);

    await import("./embed.ts");
    window.Tellfix.identify({ id: "u-1", email: "ana@example.com" });
    expect(mount).not.toHaveBeenCalled();

    window.Tellfix.open();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mount).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: "floating",
        position: "bottom-left",
        theme: "system",
        featureRequests: false,
      }),
      expect.objectContaining({
        host: expect.objectContaining({ element: document.getElementById("tellfix-widget") }),
      }),
    );

    // Each capture library comes from the same folder, the query string dropped.
    const { loadScreenshotCapture, loadRecordCapture } = await import("./lib/load-capture.ts");
    const loadingShot = loadScreenshotCapture();
    const shot = Array.from(document.head.querySelectorAll("script")).find((s) =>
      s.src.includes("widget-capture-screenshot"),
    );
    expect(shot?.src).toBe("https://app.tellfix.app/widget-capture-screenshot.js");
    shot?.dispatchEvent(new Event("error"));
    await expect(loadingShot).rejects.toThrow("Couldn't load widget-capture-screenshot.js");

    const loadingRec = loadRecordCapture();
    const rec = Array.from(document.head.querySelectorAll("script")).find((s) =>
      s.src.includes("widget-capture-record"),
    );
    expect(rec?.src).toBe("https://app.tellfix.app/widget-capture-record.js");
    rec?.dispatchEvent(new Event("error"));
    await expect(loadingRec).rejects.toThrow("Couldn't load widget-capture-record.js");
  });
});
