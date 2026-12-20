import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SHORTCUT_MODE_KEY,
  getShortcutMode,
  menuDigit,
  notForShortcuts,
  setShortcutMode,
  shortcutKey,
  useShortcut,
} from "./keys";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  setShortcutMode("single");
  localStorage.clear();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function press(target: HTMLElement, init: KeyboardEventInit = {}): KeyboardEvent {
  if (!target.isConnected) document.body.append(target);
  const e = new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
}

const el = (html: string) => {
  const box = document.createElement("div");
  box.innerHTML = html;
  document.body.append(box);
  return box;
};

describe("notForShortcuts", () => {
  it("lets a key on the page through", () => {
    expect(notForShortcuts(press(document.createElement("a")))).toBe(false);
  });

  it("leaves typing alone", () => {
    for (const html of [
      '<input type="text">',
      "<textarea></textarea>",
      "<select></select>",
      '<div contenteditable="true"></div>',
    ]) {
      const box = el(html);
      const target = box.firstElementChild as HTMLElement;
      if (target.isContentEditable === undefined) Object.defineProperty(target, "isContentEditable", { value: true });
      expect(notForShortcuts(press(target)), html).toBe(true);
    }
  });

  it("counts a focused tick box as the page, not as typing", () => {
    const box = el('<input type="checkbox">');
    expect(notForShortcuts(press(box.firstElementChild as HTMLElement))).toBe(false);
  });

  it("leaves an open menu's own keys to it", () => {
    const box = el('<div role="menu"><div role="menuitem" tabindex="-1">Resolved</div></div>');
    expect(notForShortcuts(press(box.querySelector('[role="menuitem"]') as HTMLElement))).toBe(true);
  });

  it("leaves a shortcut with a modifier alone", () => {
    expect(notForShortcuts(press(document.createElement("a"), { metaKey: true }))).toBe(true);
  });

  it("blocks background shortcuts while an aria-modal dialog is open", () => {
    el('<div role="dialog" aria-modal="true" aria-label="Full size image"></div>');
    const bgLink = document.createElement("a");
    for (const key of ["a", "e", "j", "k"]) {
      expect(notForShortcuts(press(bgLink, { key })), key).toBe(true);
      expect(notForShortcuts(press(document.body, { key })), `body:${key}`).toBe(true);
    }
  });
});

describe("shortcutKey", () => {
  it("is the same with Caps Lock or Shift", () => {
    expect(shortcutKey(new KeyboardEvent("keydown", { key: "J" }))).toBe("j");
  });
});

describe("menuDigit", () => {
  it("picks the item a number key names, from 1", () => {
    expect(menuDigit("1", 5)).toBe(0);
    expect(menuDigit("5", 5)).toBe(4);
  });

  it("is null past the end, for 0, and for anything that isn't a digit", () => {
    for (const key of ["6", "0", "a", "Enter", "12"]) expect(menuDigit(key, 5)).toBeNull();
  });
});

describe("shortcut modes", () => {
  it("blocks all character shortcuts when mode is off", () => {
    setShortcutMode("off");
    const link = document.createElement("a");
    for (const key of ["/", "j", "k", "x", "a", "e", "s", "p"]) {
      expect(notForShortcuts(press(link, { key })), key).toBe(true);
      expect(notForShortcuts(press(link, { key, altKey: true })), `alt+${key}`).toBe(true);
    }
  });

  it("requires Alt in alt mode and supports macOS Option dead keys and special characters", () => {
    setShortcutMode("alt");
    const link = document.createElement("a");

    expect(notForShortcuts(press(link, { key: "a" }))).toBe(true);
    expect(notForShortcuts(press(link, { key: "a", altKey: true }))).toBe(false);
    expect(shortcutKey(new KeyboardEvent("keydown", { key: "a", altKey: true }))).toBe("a");
    expect(shortcutKey(new KeyboardEvent("keydown", { key: "Dead", code: "KeyE", altKey: true }))).toBe("e");
    expect(shortcutKey(new KeyboardEvent("keydown", { key: "å", code: "KeyA", altKey: true }))).toBe("a");
    expect(shortcutKey(new KeyboardEvent("keydown", { key: "÷", code: "Slash", altKey: true }))).toBe("/");
  });

  it("persists shortcut mode and degrades cleanly to in-memory state when localStorage throws", () => {
    setShortcutMode("alt");
    expect(localStorage.getItem(SHORTCUT_MODE_KEY)).toBe("alt");
    expect(getShortcutMode()).toBe("alt");

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });

    expect(() => setShortcutMode("off")).not.toThrow();
    expect(getShortcutMode()).toBe("off");
  });

  it("gates useShortcut across single, alt, and off modes", () => {
    const onTrigger = vi.fn();
    function Harness() {
      useShortcut("s", onTrigger);
      return null;
    }

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(createElement(Harness));
    });

    // single mode
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true }));
    });
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // off mode
    act(() => setShortcutMode("off"));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", altKey: true, bubbles: true, cancelable: true }));
    });
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // alt mode
    act(() => setShortcutMode("alt"));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true }));
    });
    expect(onTrigger).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", altKey: true, bubbles: true, cancelable: true }));
    });
    expect(onTrigger).toHaveBeenCalledTimes(2);
  });
});
