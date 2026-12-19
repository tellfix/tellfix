import type { ErrorLog, Trail } from "@tellfix/core";
import { describe, expect, it, vi } from "vitest";
import type { MountOptions } from "./mount.tsx";

// embed.ts runs on import. Here the page is still loading when it does, as for
// a plain <script> in the <head>: calls made before DOMContentLoaded must not
// be lost.

const mount = vi.hoisted(() => vi.fn(() => ({ identify: vi.fn(), setFields: vi.fn() })));
vi.mock("./mount.tsx", () => ({ mount }));

describe("widget.js before the page has loaded", () => {
  it("keeps who is reporting, the app's fields and its console errors until the widget mounts", async () => {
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

    expect(mount).toHaveBeenCalledWith(
      expect.objectContaining({
        identity: { email: "ana@acme.co" },
        fields: [{ label: "Plan", value: "Pro" }],
      }),
    );
    // heard from when widget.js ran, not from when it mounted
    const options = (mount.mock.calls[0] as unknown as [MountOptions])[0];
    expect((options.consoleErrors as ErrorLog).snapshot()).toEqual(["app failed to start"]);
    expect((options.trail as Trail).snapshot().console?.map((m) => m.text)).toEqual(["app failed to start"]);
    expect(hostError).toHaveBeenCalledWith("app failed to start");
  });
});
