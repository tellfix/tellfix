import { describe, expect, it, vi } from "vitest";
import type { AppBundle } from "./lib/load-app.ts";

// A page view the access check hides the widget from (a project for review
// links only) gets nothing to open from widget.js, so it fetches nothing.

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
const mount = vi.hoisted(() => vi.fn<(...args: unknown[]) => typeof handle>());
const loads = vi.hoisted(() => ({ count: 0 }));

vi.mock("./lib/load-app.ts", () => ({
  loadApp: () => {
    loads.count += 1;
    return Promise.resolve({ mount } as unknown as AppBundle);
  },
}));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const launcher = () =>
  document
    .getElementById("tellfix-widget")
    ?.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Send feedback"]') ?? null;

describe("widget.js on a page view the access check hides it from", () => {
  it("takes its launcher down and fetches no widget-app.js on open()", async () => {
    let answer!: (show: boolean) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            answer = (show) => resolve(new Response(JSON.stringify({ show, review: "none" })));
          }),
      ),
    );
    document.body.innerHTML = `<script data-project="pk_hidden" data-endpoint="http://x/ingest"></script>`;

    await import("./embed.ts");
    // shown until the check answers, as before review links
    expect(launcher()).not.toBeNull();

    // The access check says this page view doesn't get the widget: open()
    // fetches nothing, and the launcher goes.
    answer(false);
    await flush();
    expect(launcher()).toBeNull();
    window.Tellfix.open();
    await flush();
    expect(loads.count).toBe(0);
    expect(mount).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
