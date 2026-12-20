import { describe, expect, it, vi } from "vitest";
import type { LoaderHandoff } from "./lib/host-context.ts";
import type { AppBundle } from "./lib/load-app.ts";

// widget.js asks which of the bug reports this browser sent are fixed once
// the access check says to show, and loads the UI only when there is a
// "Fixed since you reported it" notice to draw, handing over what it heard.

const handle = vi.hoisted(() => ({
  open: vi.fn(),
  start: vi.fn(),
  close: vi.fn(),
  identify: vi.fn(),
  setFields: vi.fn(),
  setSentry: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
  isEnabled: vi.fn(() => true),
  destroy: vi.fn(),
}));
const mount = vi.hoisted(() => vi.fn<(...args: unknown[]) => typeof handle>(() => handle));

vi.mock("./lib/load-app.ts", () => ({
  loadApp: () => Promise.resolve({ mount } as unknown as AppBundle),
}));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("widget.js and the fixed notice", () => {
  it("asks after the reports this browser sent, and loads the UI with what it found", async () => {
    localStorage.setItem("tellfix:reports:pk_fixed", JSON.stringify(["r1", "r2"]));
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        asked.push(url);
        if (url.endsWith("/fixed")) {
          expect(JSON.parse(String(init.body))).toEqual({ projectKey: "pk_fixed", ids: ["r1", "r2"] });
          return Response.json({ fixed: ["r1"], forget: [], message: "Shipped." });
        }
        return Response.json({ show: true, review: "none" });
      }),
    );
    document.body.innerHTML = `<script data-project="pk_fixed" data-endpoint="http://x/ingest"></script>`;

    await import("./embed.ts");
    await vi.waitFor(() => expect(mount).toHaveBeenCalledTimes(1));
    expect(asked).toEqual(["http://x/ingest/access", "http://x/ingest/fixed"]);
    const handoff = mount.mock.calls[0]?.[1] as LoaderHandoff;
    expect(handoff.fixed).toMatchObject({ count: 1, message: "Shipped." });
    // loaded to draw the notice, not opened
    expect(handle.open).not.toHaveBeenCalled();
    await flush();
    vi.unstubAllGlobals();
  });
});
