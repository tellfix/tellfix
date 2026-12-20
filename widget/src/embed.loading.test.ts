import type { ErrorLog, Trail } from "@tellfix/core";
import { describe, expect, it, vi } from "vitest";
import type { MountOptions } from "./mount.tsx";

// embed.ts runs on import. Here the page is still loading when it does, as for
// a plain <script> in the <head>: calls made before DOMContentLoaded and before
// the first open must not be lost.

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

describe("widget.js before the page has loaded", () => {
  it("keeps who is reporting, the app's fields and its console errors until the widget mounts on first open", async () => {
    document.body.innerHTML = `<script data-project="pk_test" data-endpoint="http://x/ingest"></script>`;
    const readyState = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");

    const hostError = vi.spyOn(console, "error").mockImplementation(() => {});

    await import("./embed.ts");
    // a page's module script, run after the tag but before DOMContentLoaded
    console.error("app failed to start");
    window.Tellfix.identify({ email: "ana@acme.co" });
    window.Tellfix.setFields([{ label: "Plan", value: "Pro" }]);
    expect(mount).not.toHaveBeenCalled();

    readyState.mockRestore();
    document.dispatchEvent(new Event("DOMContentLoaded"));

    // Thin loader: DOMContentLoaded renders the floating launcher without
    // loading widget-app.js or calling mount() yet.
    expect(mount).not.toHaveBeenCalled();
    expect(
      document
        .getElementById("tellfix-widget")
        ?.shadowRoot?.querySelector('button[aria-label="Send feedback"]'),
    ).not.toBeNull();

    // First open loads widget-app.js and passes all early state into mount().
    window.Tellfix.open();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mount).toHaveBeenCalledWith(
      expect.objectContaining({
        identity: { email: "ana@acme.co" },
        fields: [{ label: "Plan", value: "Pro" }],
      }),
      expect.objectContaining({
        host: expect.objectContaining({ element: document.getElementById("tellfix-widget") }),
      }),
    );
    expect(handle.open).toHaveBeenCalledTimes(1);
    // heard from when widget.js ran, not from when it mounted
    const options = (mount.mock.calls[0] as unknown as [MountOptions])[0];
    expect((options.consoleErrors as ErrorLog).snapshot()).toEqual(["app failed to start"]);
    expect((options.trail as Trail).snapshot().console?.map((m) => m.text)).toEqual(["app failed to start"]);
    expect(hostError).toHaveBeenCalledWith("app failed to start");
  });
});
