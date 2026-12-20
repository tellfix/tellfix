import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Lightbox } from "./Lightbox";
import { TooltipProvider } from "./ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function mount() {
  const onClose = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() =>
    root.render(createElement(TooltipProvider, null, createElement(Lightbox, { src: "/shot.png", onClose }))),
  );
  const dialog = host.querySelector('[role="dialog"]');
  if (!(dialog instanceof HTMLElement)) throw new Error("Lightbox rendered no dialog");
  return { dialog, onClose };
}

describe("Lightbox", () => {
  it("says it is a modal dialog, with a name", () => {
    const { dialog } = mount();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-label")).toBe("Full size image");
  });

  it("stays open on a click on the image", () => {
    const { dialog, onClose } = mount();
    act(() => dialog.querySelector("img")?.click());
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ["the backdrop", (dialog: HTMLElement) => dialog.click()],
    ["the close button", (dialog: HTMLElement) => dialog.querySelector("button")?.click()],
    ["Escape", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
  ])("closes from %s", (_, close) => {
    const { dialog, onClose } = mount();
    act(() => {
      close(dialog);
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("moves focus to the close button on mount and restores focus on unmount", () => {
    const trigger = document.body.appendChild(document.createElement("button"));
    trigger.textContent = "Open screenshot";
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    const { dialog } = mount();
    const closeBtn = dialog.querySelector("button");
    expect(document.activeElement).toBe(closeBtn);

    act(() => roots.splice(0).forEach((r) => r.unmount()));
    expect(document.activeElement).toBe(trigger);
  });

  it("traps Tab and Shift+Tab inside the dialog", () => {
    const { dialog } = mount();
    const closeBtn = dialog.querySelector("button");
    expect(document.activeElement).toBe(closeBtn);

    const forward = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    act(() => {
      window.dispatchEvent(forward);
    });
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeBtn);

    const backward = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true });
    act(() => {
      window.dispatchEvent(backward);
    });
    expect(backward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeBtn);
  });
});
