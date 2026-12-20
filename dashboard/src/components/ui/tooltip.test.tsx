import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Tip, TooltipProvider } from "./tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("TooltipProvider and Tip", () => {
  it("keeps tooltip open when pointer moves onto tooltip content and dismisses on Escape without moving focus", () => {
    vi.useFakeTimers();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <TooltipProvider>
          <Tip label="Copy link" keys="C">
            <button type="button">Copy</button>
          </Tip>
        </TooltipProvider>,
      );
    });

    const trigger = host.querySelector("button");
    expect(trigger).not.toBeNull();

    // Pointer hover opens the tooltip after delayDuration.
    const pointerMove = new MouseEvent("pointermove", { bubbles: true });
    Object.defineProperty(pointerMove, "pointerType", { value: "mouse" });
    act(() => {
      trigger?.dispatchEvent(pointerMove);
      vi.advanceTimersByTime(600);
    });

    const tooltip = document.body.querySelector('[role="tooltip"]');
    expect(tooltip).not.toBeNull();
    expect(tooltip?.textContent).toContain("Copy link");

    // Moving pointer off trigger onto tooltip content keeps it open (hoverable content enabled).
    const contentWrapper = tooltip?.closest("[data-radix-popper-content-wrapper]") ?? tooltip?.parentElement;
    const pointerLeave = new MouseEvent("pointerleave", {
      bubbles: true,
      relatedTarget: contentWrapper,
    });
    Object.defineProperty(pointerLeave, "pointerType", { value: "mouse" });
    act(() => {
      trigger?.dispatchEvent(pointerLeave);
      vi.advanceTimersByTime(500);
    });
    expect(document.body.querySelector('[role="tooltip"]')).not.toBeNull();

    // Focusing trigger and pressing Escape dismisses tooltip while keeping focus on the trigger.
    act(() => {
      trigger?.focus();
    });
    expect(document.activeElement).toBe(trigger);

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
