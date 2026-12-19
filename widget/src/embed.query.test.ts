import { describe, expect, it, vi } from "vitest";

// embed.ts runs on import. Here the tag is the one a loader that can only set
// a URL adds, as Google Tag Manager's injectScript does: no data-* attributes,
// every setting in the query string of its src.

const mount = vi.hoisted(() => vi.fn(() => ({ identify: vi.fn(), setFields: vi.fn() })));
vi.mock("./mount.tsx", () => ({ mount }));

describe("widget.js configured by its URL", () => {
  it("mounts with the URL's settings, and loads widget-capture.js from beside it", async () => {
    const tag = document.createElement("script");
    const ingest = encodeURIComponent("https://app.tellfix.app/ingest");
    tag.src = `https://app.tellfix.app/widget.js?project=pk_gtm&endpoint=${ingest}&position=bottom-left&theme=system&feature-requests=off`;
    document.head.appendChild(tag);

    await import("./embed.ts");
    window.Tellfix.identify({ id: "u-1", email: "ana@example.com" });

    expect(mount).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: "floating",
        position: "bottom-left",
        theme: "system",
        featureRequests: false,
      }),
    );

    // The capture libraries come from the same folder, the query string dropped.
    const { loadCapture } = await import("./lib/load-capture.ts");
    const loading = loadCapture();
    const capture = Array.from(document.head.querySelectorAll("script")).find((s) =>
      s.src.includes("widget-capture"),
    );
    expect(capture?.src).toBe("https://app.tellfix.app/widget-capture.js");
    capture?.dispatchEvent(new Event("error"));
    await expect(loading).rejects.toThrow("Couldn't load widget-capture.js");
  });
});
