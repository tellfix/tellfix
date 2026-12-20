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

    // React synthesizes pointer leave from pointerout. Radix also listens
    // for native pointerleave to start tracking the path to the content.
    const content = tooltip?.parentElement;
    if (!content) throw new Error("Missing tooltip content");
    act(() => {
      for (const type of ["pointerout", "pointerleave"]) {
        const event = new MouseEvent(type, { bubbles: type === "pointerout", relatedTarget: content });
        Object.defineProperty(event, "pointerType", { value: "mouse" });
        trigger?.dispatchEvent(event);
      }
    });
    act(() => {
      content.dispatchEvent(pointerMove);
      vi.advanceTimersByTime(500);
    });
    expect(document.body.querySelector('[role="tooltip"]')).toBe(tooltip);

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

  it("does not activate a parent report link when the tooltip text is clicked", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    const openReport = vi.fn();
    await act(async () => {
      root.render(
        <TooltipProvider>
          <a href="#report" onClick={openReport}>
            <Tip label="Resolved" open>
              <span>Done</span>
            </Tip>
          </a>
        </TooltipProvider>,
      );
    });
    const content = document.body.querySelector('[role="tooltip"]')?.parentElement;
    if (!content) throw new Error("Missing tooltip content");
    act(() => content.click());
    expect(openReport).not.toHaveBeenCalled();
    act(() => host.querySelector("span")?.click());
    expect(openReport).toHaveBeenCalledTimes(1);
  });

  it("switches immediately when moving from one trigger to an adjacent trigger", async () => {
    vi.useFakeTimers();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <TooltipProvider>
          <Tip label="Previous report" keys="K">
            <button type="button">Previous</button>
          </Tip>
          <Tip label="Next report" keys="J">
            <button type="button">Next</button>
          </Tip>
        </TooltipProvider>,
      );
    });

    const buttons = host.querySelectorAll("button");
    const prevTrigger = buttons[0];
    const nextTrigger = buttons[1];
    expect(prevTrigger).toBeDefined();
    expect(nextTrigger).toBeDefined();

    // Hover "Next" and wait for its tooltip to open.
    const moveNext = new MouseEvent("pointermove", { bubbles: true });
    Object.defineProperty(moveNext, "pointerType", { value: "mouse" });
    act(() => {
      nextTrigger?.dispatchEvent(moveNext);
      vi.advanceTimersByTime(600);
    });
    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain("Next report");

    // Leave "Next" (which starts Radix's hoverable grace area) and move directly onto "Previous".
    const leaveNext = new MouseEvent("pointerleave", { bubbles: false, clientX: 10, clientY: 10 });
    Object.defineProperty(leaveNext, "pointerType", { value: "mouse" });
    const movePrev = new MouseEvent("pointermove", { bubbles: true, clientX: 5, clientY: 10 });
    Object.defineProperty(movePrev, "pointerType", { value: "mouse" });
    act(() => {
      nextTrigger?.dispatchEvent(leaveNext);
    });
    await act(async () => {
      prevTrigger?.dispatchEvent(movePrev);
    });

    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain("Previous report");
    expect(prevTrigger?.getAttribute("data-state")).toBe("instant-open");
  });
});
