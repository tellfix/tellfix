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
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(parentEscape).not.toHaveBeenCalled();

    // When busy, Escape and both buttons do nothing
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
    // Not `disabled`: a browser drops the focus from a disabled button.
    expect(confirmBtn?.disabled).toBe(false);
    expect(confirmBtn?.getAttribute("aria-disabled")).toBe("true");
    expect(cancelBtn?.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      confirmBtn?.click();
      cancelBtn?.click();
    });
    expect(onConfirm).not.toHaveBeenCalled();

    act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(parentEscape).not.toHaveBeenCalled();

    // Unmount restores focus to trigger
    act(() => root.unmount());
    expect(document.activeElement).toBe(trigger);

    document.removeEventListener("keydown", parentEscape);
  });

  it("leaves Escape and the focus alone while someone is in another field", () => {
    const trigger = document.body.appendChild(document.createElement("button"));
    const field = document.body.appendChild(document.createElement("input"));
    trigger.focus();
    const onCancel = vi.fn();
    const { root } = mount(
      <InlineConfirm
        message="Delete item?"
        confirmLabel="Delete item"
        busyLabel="Deleting…"
        busy={false}
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    );
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      field.focus();
      field.dispatchEvent(escape);
    });
    expect(onCancel).not.toHaveBeenCalled();
    expect(escape.defaultPrevented).toBe(false);

    act(() => root.unmount());
    expect(document.activeElement).toBe(field);
  });

  it("can be cancelled but not confirmed, under its own label, while something else saves", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { host } = mount(
      <InlineConfirm
        message="Delete item?"
        confirmLabel="Delete item"
        busyLabel="Deleting…"
        busy={false}
        blocked
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    const [confirmBtn, cancelBtn] = [...host.querySelectorAll("button")];
    expect(confirmBtn?.textContent).toBe("Delete item");
    act(() => {
      confirmBtn?.click();
      cancelBtn?.click();
    });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("restores focus to returnFocusRef on unmount even when document.body was active on mount", () => {
    const trigger = document.body.appendChild(document.createElement("button"));
    trigger.textContent = "Disconnect";
    // Simulate Safari where mouse-clicking a button leaves document.activeElement on document.body
    expect(document.activeElement).toBe(document.body);

    const returnFocusRef = { current: trigger };
    const { host, root } = mount(
      <InlineConfirm
        message="Disconnect?"
        confirmLabel="Disconnect from team"
        busyLabel="Disconnecting…"
        busy={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        returnFocusRef={returnFocusRef}
      />,
    );

    const cancelBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Cancel");
    expect(document.activeElement).toBe(cancelBtn);

    act(() => root.unmount());
    expect(document.activeElement).toBe(trigger);
  });

  it("does not steal focus to returnFocusRef when focus moved elsewhere before unmount", () => {
    const trigger = document.body.appendChild(document.createElement("button"));
    const field = document.body.appendChild(document.createElement("input"));
    const returnFocusRef = { current: trigger };
    const { root } = mount(
      <InlineConfirm
        message="Disconnect?"
        confirmLabel="Disconnect from team"
        busyLabel="Disconnecting…"
        busy={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        returnFocusRef={returnFocusRef}
      />,
    );

    act(() => field.focus());
    act(() => root.unmount());
    expect(document.activeElement).toBe(field);
  });
});
