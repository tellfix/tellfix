import { afterEach, describe, expect, it } from "vitest";

import { menuDigit, notForShortcuts, shortcutKey } from "./keys";

afterEach(() => {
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
