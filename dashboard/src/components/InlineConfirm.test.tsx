import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InlineConfirm as ReExportedInlineConfirm } from "./DestinationControls";
import { InlineConfirm } from "./InlineConfirm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function mount(node: ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return { host, root };
}

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

describe("InlineConfirm", () => {
  it("is re-exported from DestinationControls", () => {
    expect(ReExportedInlineConfirm).toBe(InlineConfirm);
  });

  it("focuses Cancel on mount, handles Escape without bubbling, ignores Escape while busy, and restores focus on unmount", () => {
    const trigger = document.body.appendChild(document.createElement("button"));
    trigger.textContent = "Trigger";
    trigger.focus();

    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const parentEscape = vi.fn();
    document.addEventListener("keydown", parentEscape);

    const { host, root } = mount(
      <InlineConfirm
        message="Delete item?"
        confirmLabel="Delete item"
        busyLabel="Deleting…"
        busy={false}
        error="Something failed"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    const buttons = [...host.querySelectorAll("button")];
    const confirmBtn = buttons.find((b) => b.textContent?.trim() === "Delete item");
    const cancelBtn = buttons.find((b) => b.textContent?.trim() === "Cancel");

    expect(host.textContent).toContain("Delete item?");
    expect(host.textContent).toContain("Something failed");
    expect(document.activeElement).toBe(cancelBtn);

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(parentEscape).not.toHaveBeenCalled();

    // When busy, Escape is ignored and buttons are disabled
    act(() =>
      root.render(
        <InlineConfirm
          message="Delete item?"
          confirmLabel="Delete item"
          busyLabel="Deleting…"
          busy
          onConfirm={onConfirm}
          onCancel={onCancel}
        />,
      ),
    );
    expect(confirmBtn?.textContent?.trim()).toBe("Deleting…");
    expect(confirmBtn?.disabled).toBe(true);
    expect(cancelBtn?.disabled).toBe(true);

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(parentEscape).not.toHaveBeenCalled();

    // Unmount restores focus to trigger
    act(() => root.unmount());
    expect(document.activeElement).toBe(trigger);

    document.removeEventListener("keydown", parentEscape);
  });
});
