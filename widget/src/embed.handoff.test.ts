import { describe, expect, it, vi } from "vitest";
import type { LoaderHandoff } from "./lib/host-context.ts";
import type { AppBundle } from "./lib/load-app.ts";

// The thin widget.js hands its page over to widget-app.js's mount(). A mount
// that throws must leave the launcher it drew, for the next click to retry;
// one that works gets the state widget.js holds in memory.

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

describe("widget.js when mount() throws", () => {
  it("keeps its launcher on the page, and the next click mounts with widget.js's own opt-in choice", async () => {
    // Storage blocked, as in a sandboxed frame: the opt-in lives in memory only.
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ show: true, review: "none" }))),
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    document.body.innerHTML = `<script data-project="pk_throws" data-endpoint="http://x/ingest" data-opt-in="on"></script>`;

    await import("./embed.ts");
    window.Tellfix.enable();
    // widget.js's own store for this project, held in memory only, as a
    // shortcut the loader listens for would read it
    const { shortcutModePreference } = await import("@tellfix/core");
    shortcutModePreference("pk_throws").set("off");
    await flush();
    expect(launcher()).not.toBeNull();

    mount.mockImplementationOnce(() => {
      throw new Error("mount blew up");
    });
    launcher()?.click();
    await flush();
    expect(loads.count).toBe(1);
    expect(errors).toHaveBeenCalledWith("[tellfix] couldn't load widget UI", expect.any(Error));
    // still there to click, and still kept on a swapped <body>
    expect(launcher()).not.toBeNull();

    mount.mockImplementationOnce(() => handle);
    launcher()?.click();
    await flush();
    expect(mount).toHaveBeenCalledTimes(2);
    const handoff = mount.mock.calls[1]?.[1] as LoaderHandoff;
    // the choice that holds the in-memory enable(), not a fresh one that
    // would read blocked storage as "off"
    expect(handoff.optIn?.isEnabled()).toBe(true);
    // the same for the shortcut mode, kept per project key
    expect(handoff.shortcuts).toBe(shortcutModePreference("pk_throws"));
    expect(handoff.shortcuts?.get()).toBe("off");
    expect(handle.open).toHaveBeenCalledTimes(1);
    // the UI owns the host from here: our own launcher is gone
    expect(launcher()).toBeNull();

    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
