import { describe, expect, it, vi } from "vitest";
import { shortcutModePreference } from "@tellfix/core";
import type { MountOptions } from "./mount.tsx";
import type { LoaderHandoff } from "./lib/host-context.ts";
import type { AppBundle } from "./lib/load-app.ts";

// embed.ts runs on import, so this file is one scenario: the thin loader
// hearing Alt+Shift+S before widget-app.js has loaded, in the user's
// remembered shortcut mode for the project.

const state = vi.hoisted(() => ({
  loadCalls: 0,
  resolveLoad: null as ((bundle: AppBundle) => void) | null,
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
  isEnabled: vi.fn(() => true),
  destroy: vi.fn(),
}));
const mount = vi.hoisted(() => vi.fn(() => handle));

vi.mock("./lib/load-app.ts", () => ({
  loadApp: () => {
    state.loadCalls += 1;
    return new Promise<AppBundle>((resolve) => {
      state.resolveLoad = resolve;
    });
  },
}));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const altShiftS = () =>
  new KeyboardEvent("keydown", {
    key: "Í",
    code: "KeyS",
    altKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });

describe("widget.js page-wide shortcuts before the UI loads", () => {
  it("follow the user's mode: nothing in off, and the first press loads the UI once it's back on", async () => {
    localStorage.setItem("tellfix:shortcut-mode:pk_keys", "off");
    document.body.innerHTML = `<input id="field"><script data-project="pk_keys" data-endpoint="http://x/ingest"></script>`;
    await import("./embed.ts");

    // the user turned shortcuts off: the key is the page's
    const off = altShiftS();
    window.dispatchEvent(off);
    expect(off.defaultPrevented).toBe(false);
    expect(state.loadCalls).toBe(0);

    shortcutModePreference("pk_keys").set("alt");
    // typing in the page's own field is never a shortcut
    const typed = altShiftS();
    document.getElementById("field")?.dispatchEvent(typed);
    expect(typed.defaultPrevented).toBe(false);
    expect(state.loadCalls).toBe(0);

    const pressed = altShiftS();
    window.dispatchEvent(pressed);
    expect(pressed.defaultPrevented).toBe(true);
    expect(state.loadCalls).toBe(1);

    state.resolveLoad?.({ mount });
    await flush();
    expect(handle.start).toHaveBeenCalledWith("screenshot");
    const [, handoff] = mount.mock.calls[0] as unknown as [MountOptions, LoaderHandoff];
    // the UI gets the same store, so the user's choice carries across
    expect(handoff.shortcuts).toBe(shortcutModePreference("pk_keys"));

    // the UI listens for itself from here
    handle.start.mockClear();
    window.dispatchEvent(altShiftS());
    expect(handle.start).not.toHaveBeenCalled();
  });
});
