import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Switch } from "./switch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function renderSwitch(props: Parameters<typeof Switch>[0]) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(<Switch {...props} />));
  const button = host.querySelector<HTMLButtonElement>('button[role="switch"]');
  if (!button) throw new Error("no switch button rendered");
  return button;
}

describe("Switch", () => {
  it("renders a switch button with 20x36 visual track and hit-target-y-sm expansion", () => {
    const onCheckedChange = vi.fn();
    const button = renderSwitch({
      checked: false,
      onCheckedChange,
      "aria-label": "Enable notifications",
    });

    expect(button.type).toBe("button");
    expect(button.getAttribute("role")).toBe("switch");
    expect(button.getAttribute("aria-checked")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe("Enable notifications");
    expect(button.className).toContain("h-5");
    expect(button.className).toContain("w-9");
    expect(button.className).toContain("hit-target-y-sm");
    expect(button.className).toContain("focus-ring");

    act(() => button.click());
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("refuses toggling when busy while keeping the button enabled for focus", () => {
    const onCheckedChange = vi.fn();
    const button = renderSwitch({
      checked: true,
      busy: true,
      onCheckedChange,
      "aria-label": "Send receipt email",
    });

    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    act(() => button.click());
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it("supports the square variant for compact popovers", () => {
    const onCheckedChange = vi.fn();
    const button = renderSwitch({
      checked: false,
      variant: "square",
      onCheckedChange,
      "aria-label": "Include reporter details",
    });

    expect(button.className).toContain("rounded-md");
    expect(button.className).toContain("border-default");
    expect(button.className).toContain("hit-target-y");
  });
});
