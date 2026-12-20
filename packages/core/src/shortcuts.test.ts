import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SHORTCUT_MODE_KEY,
  captureShortcut,
  formatAriaKeyShortcuts,
  formatShortcutHint,
  isShortcutMode,
  isTyping,
  loadShortcutMode,
  resetShortcutLayout,
  saveShortcutMode,
  shortcutEventKey,
  shortcutModeKey,
  shortcutModePreference,
} from "./shortcuts.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetShortcutLayout();
  document.body.replaceChildren();
});

describe("shortcut mode persistence", () => {
  it("defaults to single and persists valid modes", () => {
    expect(loadShortcutMode()).toBe("single");
    saveShortcutMode("alt");
    expect(localStorage.getItem(SHORTCUT_MODE_KEY)).toBe("alt");
    expect(loadShortcutMode()).toBe("alt");
    saveShortcutMode("off");
    expect(loadShortcutMode()).toBe("off");
  });

  it("ignores invalid stored values", () => {
    localStorage.setItem(SHORTCUT_MODE_KEY, "ctrl");
    expect(isShortcutMode("ctrl")).toBe(false);
    expect(loadShortcutMode()).toBe("single");
  });

  it("falls back cleanly to in-memory state when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });

    const pref = shortcutModePreference("pk_fallback");
    expect(pref.get()).toBe("single");
    expect(() => pref.set("off")).not.toThrow();
    expect(pref.get()).toBe("off");
    expect(() => pref.set("alt")).not.toThrow();
    expect(pref.get()).toBe("alt");
  });

  it("notifies subscribers on change and cross-tab storage events", () => {
    const key = shortcutModeKey("pk_sync");
    const pref = shortcutModePreference("pk_sync");
    const listener = vi.fn();
    const unsub = pref.subscribe(listener);

    pref.set("alt");
    expect(pref.get()).toBe("alt");
    expect(listener).toHaveBeenCalledTimes(1);

    // Setting the same value is a no-op
    pref.set("alt");
    expect(listener).toHaveBeenCalledTimes(1);

    // Cross-tab update
    localStorage.setItem(key, "off");
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: "off" }));
    expect(pref.get()).toBe("off");
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
    pref.set("single");
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("shortcut mode scope", () => {
  it("keeps one mode per project key, apart from the unscoped one", () => {
    shortcutModePreference("pk_one").set("off");
    shortcutModePreference("pk_two").set("alt");
    expect(localStorage.getItem("tellfix:shortcut-mode:pk_one")).toBe("off");
    expect(localStorage.getItem("tellfix:shortcut-mode:pk_two")).toBe("alt");
    expect(shortcutModePreference("pk_one").get()).toBe("off");
    expect(shortcutModePreference("pk_two").get()).toBe("alt");
    expect(shortcutModePreference()).not.toBe(shortcutModePreference("pk_one"));
    expect(localStorage.getItem(SHORTCUT_MODE_KEY)).toBeNull();
  });

  it("doesn't throw where reading window.localStorage itself throws", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(loadShortcutMode(shortcutModeKey("pk_blocked"))).toBe("single");
    const pref = shortcutModePreference("pk_blocked");
    expect(() => pref.set("off")).not.toThrow();
    expect(pref.get()).toBe("off");
  });
});

/** The key `listener` saw for a press dispatched on `target`, as a listener
 *  on window would: composedPath() only answers during dispatch. */
function pressOn(target: EventTarget, init: KeyboardEventInit, mode: "single" | "alt" = "single") {
  let seen: string | null | undefined;
  const listener = (e: KeyboardEvent) => {
    seen = shortcutEventKey(e, mode);
  };
  window.addEventListener("keydown", listener);
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, composed: true, ...init }));
  window.removeEventListener("keydown", listener);
  return seen;
}

describe("typing never fires a shortcut", () => {
  it("ignores keys typed into fields on the page", () => {
    for (const html of ["<input>", '<input type="search">', "<textarea></textarea>", "<select></select>"]) {
      document.body.innerHTML = html;
      expect(pressOn(document.body.firstElementChild!, { key: "j" })).toBeNull();
      expect(pressOn(document.body.firstElementChild!, { key: "å", code: "KeyA", altKey: true }, "alt")).toBeNull();
    }
    document.body.innerHTML = '<div contenteditable="true"><p>text</p></div>';
    expect(pressOn(document.querySelector("p")!, { key: "j" })).toBeNull();
  });

  it("ignores keys typed into a field inside a shadow root", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const input = document.createElement("input");
    host.attachShadow({ mode: "open" }).appendChild(input);
    let target: EventTarget | null = null;
    window.addEventListener("keydown", (e) => (target = e.target), { once: true });
    expect(pressOn(input, { key: "j" })).toBeNull();
    // what a listener on window sees as the target: the host, not the input
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true, composed: true }));
    expect(target).toBe(host);
  });

  it("still takes keys on a focused tick box or button", () => {
    document.body.innerHTML = '<input type="checkbox"><button>Go</button>';
    expect(pressOn(document.querySelector("input")!, { key: "x" })).toBe("x");
    expect(pressOn(document.querySelector("button")!, { key: "j" })).toBe("j");
  });

  it("ignores keys an IME is composing", () => {
    expect(isTyping(new KeyboardEvent("keydown", { key: "k", isComposing: true }))).toBe(true);
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "k", isComposing: true }), "single")).toBeNull();
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "Process", keyCode: 229 }), "single")).toBeNull();
    expect(
      shortcutEventKey(
        new KeyboardEvent("keydown", { key: "å", code: "KeyA", altKey: true, isComposing: true }),
        "alt",
      ),
    ).toBeNull();
  });
});

describe("shortcutEventKey", () => {
  it("never takes AltGr: Ctrl+Alt on Windows, AltGraph on Linux", () => {
    // AltGr+Q on a German Windows keyboard types @
    const windowsAltGr = { key: "@", code: "KeyQ", ctrlKey: true, altKey: true };
    expect(shortcutEventKey(new KeyboardEvent("keydown", windowsAltGr), "alt")).toBeNull();
    expect(shortcutEventKey(new KeyboardEvent("keydown", windowsAltGr), "single")).toBeNull();
    // AltGr+E on a Polish keyboard types ę, Linux reports AltGraph without Alt
    const linuxAltGr = { key: "e", code: "KeyE", modifierAltGraph: true } as KeyboardEventInit;
    expect(shortcutEventKey(new KeyboardEvent("keydown", linuxAltGr), "single")).toBeNull();
    expect(shortcutEventKey(new KeyboardEvent("keydown", linuxAltGr), "alt")).toBeNull();
  });

  it("matches Option+letter by e.code on macOS, where e.key is another character", () => {
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "∫", code: "KeyB", altKey: true }), "alt")).toBe("b");
  });

  it("names the key as this keyboard layout does where the browser can say", async () => {
    // French AZERTY: the key in the US Q position prints "a", the one in the A position "q"
    const azerty = new Map([
      ["KeyQ", "a"],
      ["KeyA", "q"],
      ["KeyM", ","],
    ]);
    vi.stubGlobal("navigator", { ...navigator, keyboard: { getLayoutMap: () => Promise.resolve(azerty) } });
    // the first press asks, and goes by the US positions until the answer comes
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "æ", code: "KeyQ", altKey: true }), "alt")).toBe("q");
    await Promise.resolve();
    await Promise.resolve();
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "æ", code: "KeyQ", altKey: true }), "alt")).toBe("a");
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "‡", code: "KeyA", altKey: true }), "alt")).toBe("q");
    // a key that prints no shortcut character on this layout has no shortcut
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "∞", code: "KeyM", altKey: true }), "alt")).toBeNull();
    // Windows and Linux give the layout's own letter in e.key: that wins
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "a", code: "KeyQ", altKey: true }), "alt")).toBe("a");
  });

  it("goes by the US key positions where the layout map is refused", async () => {
    vi.stubGlobal("navigator", {
      ...navigator,
      keyboard: { getLayoutMap: () => Promise.reject(new DOMException("blocked", "SecurityError")) },
    });
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "∫", code: "KeyB", altKey: true }), "alt")).toBe("b");
    await Promise.resolve();
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "∫", code: "KeyB", altKey: true }), "alt")).toBe("b");
  });

  it("matches unmodified keys in single mode and ignores modifiers", () => {
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "a" }), "single")).toBe("a");
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "J" }), "single")).toBe("j");
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "/" }), "single")).toBe("/");
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "a", altKey: true }), "single")).toBeNull();
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "a", metaKey: true }), "single")).toBeNull();
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "a", ctrlKey: true }), "single")).toBeNull();
  });

  it("requires Alt in alt mode and supports macOS Option dead keys and special characters", () => {
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "a" }), "alt")).toBeNull();
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "a", altKey: true }), "alt")).toBe("a");
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "E", altKey: true }), "alt")).toBe("e");
    // macOS Option+E dead key
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "Dead", code: "KeyE", altKey: true }), "alt")).toBe(
      "e",
    );
    // macOS Option+A -> å
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "å", code: "KeyA", altKey: true }), "alt")).toBe("a");
    // macOS Option+/ -> ÷
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "÷", code: "Slash", altKey: true }), "alt")).toBe("/");
    // Meta/Ctrl still ignored
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "a", altKey: true, metaKey: true }), "alt")).toBeNull();
  });

  it("blocks all keys in off mode", () => {
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "a" }), "off")).toBeNull();
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "a", altKey: true }), "off")).toBeNull();
  });
});

describe("formatShortcutHint and formatAriaKeyShortcuts", () => {
  it("formats hints per mode", () => {
    expect(formatShortcutHint("J", "single")).toBe("J");
    expect(formatShortcutHint("r", "single")).toBe("r");
    expect(formatShortcutHint("/", "single")).toBe("/");

    expect(formatShortcutHint("J", "alt")).toBe("Alt+J");
    expect(formatShortcutHint("r", "alt")).toBe("Alt+R");
    expect(formatShortcutHint("/", "alt")).toBe("Alt+/");

    expect(formatShortcutHint("J", "off")).toBeUndefined();
    expect(formatAriaKeyShortcuts("J", "off")).toBeUndefined();
    expect(formatAriaKeyShortcuts("J", "alt")).toBe("Alt+J");
    expect(formatAriaKeyShortcuts("/", "single")).toBe("/");
  });
});

describe("captureShortcut", () => {
  const down = (init: KeyboardEventInit) => new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });

  it("takes Alt+Shift+F, S and R in single and alt mode, and nothing in off mode", () => {
    for (const mode of ["single", "alt"] as const) {
      expect(captureShortcut(down({ key: "F", code: "KeyF", altKey: true, shiftKey: true }), mode)).toBe("open");
      expect(captureShortcut(down({ key: "S", code: "KeyS", altKey: true, shiftKey: true }), mode)).toBe("screenshot");
      expect(captureShortcut(down({ key: "R", code: "KeyR", altKey: true, shiftKey: true }), mode)).toBe("record");
    }
    expect(captureShortcut(down({ key: "S", code: "KeyS", altKey: true, shiftKey: true }), "off")).toBeNull();
  });

  it("needs both Alt and Shift, and no other modifier", () => {
    expect(captureShortcut(down({ key: "s", code: "KeyS", altKey: true }), "single")).toBeNull();
    expect(captureShortcut(down({ key: "S", code: "KeyS", shiftKey: true }), "single")).toBeNull();
    expect(
      captureShortcut(down({ key: "S", code: "KeyS", altKey: true, shiftKey: true, metaKey: true }), "single"),
    ).toBeNull();
    // Ctrl+Alt is Windows' AltGr
    expect(
      captureShortcut(down({ key: "S", code: "KeyS", altKey: true, shiftKey: true, ctrlKey: true }), "single"),
    ).toBeNull();
    expect(captureShortcut(down({ key: "X", code: "KeyX", altKey: true, shiftKey: true }), "single")).toBeNull();
  });

  it("reads Option+Shift's character on a Mac by the key, as this layout names it", async () => {
    expect(captureShortcut(down({ key: "Í", code: "KeyS", altKey: true, shiftKey: true }), "single")).toBe(
      "screenshot",
    );
    // where the browser has the layout map, it names the key: on French AZERTY the
    // key in the US Q position prints "a", which is no capture shortcut
    vi.stubGlobal("navigator", {
      ...navigator,
      keyboard: {
        getLayoutMap: () =>
          Promise.resolve(
            new Map([
              ["KeyQ", "a"],
              ["KeyA", "q"],
              ["KeyS", "s"],
            ]),
          ),
      },
    });
    captureShortcut(down({ key: "Í", code: "KeyS", altKey: true, shiftKey: true }), "single");
    await Promise.resolve();
    await Promise.resolve();
    expect(captureShortcut(down({ key: "Í", code: "KeyS", altKey: true, shiftKey: true }), "single")).toBe(
      "screenshot",
    );
    expect(captureShortcut(down({ key: "Æ", code: "KeyQ", altKey: true, shiftKey: true }), "single")).toBeNull();
  });

  it("never fires while typing, nor once the page has handled the key", () => {
    const input = document.createElement("input");
    document.body.append(input);
    let seen: string | null = "unset";
    input.addEventListener("keydown", (e) => (seen = captureShortcut(e, "single")));
    input.dispatchEvent(down({ key: "Í", code: "KeyS", altKey: true, shiftKey: true }));
    expect(seen).toBeNull();
    expect(
      captureShortcut(down({ key: "S", code: "KeyS", altKey: true, shiftKey: true, isComposing: true }), "single"),
    ).toBeNull();

    const handled = down({ key: "S", code: "KeyS", altKey: true, shiftKey: true });
    handled.preventDefault();
    expect(captureShortcut(handled, "single")).toBeNull();
  });
});
