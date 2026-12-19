import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SHORTCUT_MODE_KEY,
  formatAriaKeyShortcuts,
  formatShortcutHint,
  isShortcutMode,
  loadShortcutMode,
  saveShortcutMode,
  shortcutEventKey,
  shortcutModePreference,
} from "./shortcuts.ts";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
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

    const pref = shortcutModePreference("tellfix:test-fallback");
    expect(pref.get()).toBe("single");
    expect(() => pref.set("off")).not.toThrow();
    expect(pref.get()).toBe("off");
    expect(() => pref.set("alt")).not.toThrow();
    expect(pref.get()).toBe("alt");
  });

  it("notifies subscribers on change and cross-tab storage events", () => {
    const key = "tellfix:test-sync";
    const pref = shortcutModePreference(key);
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

describe("shortcutEventKey", () => {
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
    expect(shortcutEventKey(new KeyboardEvent("keydown", { key: "Dead", code: "KeyE", altKey: true }), "alt")).toBe("e");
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
