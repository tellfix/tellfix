import type { ErrorLog, Trail } from "@tellfix/core";
import { describe, expect, it, vi } from "vitest";
import type { MountOptions } from "./mount.tsx";
import { optInChoice } from "@tellfix/core";
import type { LoaderHandoff } from "./lib/host-context.ts";
import type { AppBundle } from "./lib/load-app.ts";

// Verifies the thin `widget.js` loader queues API calls across an async
// `widget-app.js` load, hands live error/trail capture into `mount()`, and
// recovers cleanly from a failed load so a retry succeeds.

const state = vi.hoisted(() => ({
  loadCalls: 0,
  resolveLoad: null as ((bundle: AppBundle) => void) | null,
  rejectLoad: null as ((err: Error) => void) | null,
}));

const handle = vi.hoisted(() => ({
  open: vi.fn(),
  start: vi.fn(),
  close: vi.fn(),
  identify: vi.fn(),
  setFields: vi.fn(),
  setSentry: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
  isEnabled: vi.fn(() => false),
  destroy: vi.fn(),
}));

const mount = vi.hoisted(() => vi.fn(() => handle));

vi.mock("./lib/load-app.ts", () => ({
  loadApp: () => {
    state.loadCalls += 1;
    return new Promise<AppBundle>((resolve, reject) => {
      state.resolveLoad = resolve;
      state.rejectLoad = reject;
    });
  },
}));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("widget.js lazy app loading and API queuing", () => {
  it("renders the floating launcher without loading widget-app.js, retries on failure, and replays queued calls", async () => {
    document.body.innerHTML = `<script data-project="pk_lazy" data-endpoint="http://x/ingest"></script>`;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await import("./embed.ts");

    // Background capture is active before widget-app.js ever loads.
    console.error("pre-open crash");

    // Floating launcher is rendered inside the Shadow DOM without loading widget-app.js.
    const host = document.getElementById("tellfix-widget");
    expect(host).not.toBeNull();
    const launcher = host?.shadowRoot?.querySelector<HTMLButtonElement>(
      'button[aria-label="Send feedback"]',
    );
    expect(launcher).not.toBeNull();
    expect(state.loadCalls).toBe(0);
    expect(mount).not.toHaveBeenCalled();

    // Early identify/setFields/setSentry calls do not trigger widget-app.js load.
    window.Tellfix.identify({ id: "u-42", email: "dev@acme.co" });
    window.Tellfix.setFields([{ label: "Tier", value: "Enterprise" }]);
    window.Tellfix.setSentry(false);
    expect(state.loadCalls).toBe(0);

    // First open triggers loadApp(); simulate a network failure.
    launcher?.click();
    expect(state.loadCalls).toBe(1);
    state.rejectLoad?.(new Error("Couldn't load widget-app.js"));
    await flush();

    // Vanilla launcher remains intact and clickable after failure.
    expect(mount).not.toHaveBeenCalled();
    expect(
      host?.shadowRoot?.querySelector('button[aria-label="Send feedback"]'),
    ).not.toBeNull();

    // Retry with start("feature"), then supersede with start("screenshot") while in flight.
    window.Tellfix.start("feature");
    window.Tellfix.start("screenshot");
    expect(state.loadCalls).toBe(2);

    // Complete the load: mount() receives the existing ShadowHost, early identity/fields/sentry,
    // and live consoleErrors + trail, then replays the latest queued action.
    state.resolveLoad?.({ mount });
    await flush();

    expect(mount).toHaveBeenCalledTimes(1);
    const [options, handoff] = mount.mock.calls[0] as unknown as [MountOptions, LoaderHandoff];
    expect(handoff.host.element).toBe(host);
    // widget.js's own opt-in choice and launcher corner go across with it
    expect(handoff.optIn).toBe(optInChoice("pk_lazy"));
    expect(handoff.corner).toBeNull();
    expect(options.identity).toEqual({ id: "u-42", email: "dev@acme.co" });
    expect(options.fields).toEqual([{ label: "Tier", value: "Enterprise" }]);
    expect(options.sentry).toBe(false);
    expect(options.shortcuts).toBe(true);
    expect((options.consoleErrors as ErrorLog).snapshot()).toContain("pre-open crash");
    expect((options.trail as Trail).snapshot().console?.map((m) => m.text)).toContain(
      "pre-open crash",
    );
    expect(handle.start).toHaveBeenCalledWith("screenshot");
    expect(handle.open).not.toHaveBeenCalled();

    errorSpy.mockRestore();
  });
});
