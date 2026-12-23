import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PriorityIcon, StatusDot, StatusMenu } from "./TriageControls";
import { TooltipProvider } from "./ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function render(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

describe("TriageControls screen-reader helpers", () => {
  it("keeps StatusDot decorative by default and renders sr-only text when srLabel is enabled", () => {
    const decorative = render(createElement(StatusDot, { status: "new" }));
    expect(decorative.querySelector(".sr-only")).toBeNull();
    expect(decorative.querySelector('[aria-hidden="true"]')).not.toBeNull();

    const labeled = render(createElement(StatusDot, { status: "in_progress", srLabel: true }));
    expect(labeled.querySelector(".sr-only")?.textContent).toBe("Status: In progress");

    const custom = render(createElement(StatusDot, { status: "resolved", srLabel: "Resolved issue" }));
    expect(custom.querySelector(".sr-only")?.textContent).toBe("Resolved issue");
  });

  it("keeps PriorityIcon decorative by default and renders sr-only text when srLabel is enabled", () => {
    const decorative = render(createElement(PriorityIcon, { priority: "urgent" }));
    expect(decorative.querySelector(".sr-only")).toBeNull();
    expect(decorative.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    const labeled = render(createElement(PriorityIcon, { priority: "urgent", srLabel: true }));
    expect(labeled.querySelector(".sr-only")?.textContent).toBe("Urgent priority");

    const custom = render(createElement(PriorityIcon, { priority: "high", srLabel: "Priority: High" }));
    expect(custom.querySelector(".sr-only")?.textContent).toBe("Priority: High");
  });

  it("calls onPickDuplicate when Duplicate is chosen in StatusMenu and onChange for other close reasons", () => {
    const onChange = vi.fn();
    const onPickDuplicate = vi.fn();
    const host = render(
      createElement(TooltipProvider, null, createElement(StatusMenu, { status: "open", onChange, onPickDuplicate })),
    );
    const trigger = host.querySelector("button")!;

    act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const dupItem = [...document.querySelectorAll('[role^="menuitem"]')].find((el) =>
      el.textContent?.includes("Duplicate"),
    );
    expect(dupItem).toBeDefined();
    act(() => {
      dupItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onPickDuplicate).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();

    act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const spamItem = [...document.querySelectorAll('[role^="menuitem"]')].find((el) =>
      el.textContent?.includes("Spam"),
    );
    act(() => {
      spamItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith({ status: "closed", closeReason: "spam" });
  });
});
