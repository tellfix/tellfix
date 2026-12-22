import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useConfirm, type ConfirmOptions } from "./confirm-context";
import { ConfirmProvider } from "./ConfirmProvider";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  document.body.style.overflow = "";
});

function TriggerHarness({ options, onResult }: { options: ConfirmOptions; onResult?: (confirmed: boolean) => void }) {
  const confirm = useConfirm();
  return (
    <button
      type="button"
      onClick={() => {
        void confirm(options).then((ok) => onResult?.(ok));
      }}
    >
      Open confirm
    </button>
  );
}

function mountHarness(options: ConfirmOptions, onResult?: (confirmed: boolean) => void) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      <ConfirmProvider>
        <TriggerHarness options={options} onResult={onResult} />
      </ConfirmProvider>,
    );
  });
  const trigger = host.querySelector("button")!;
  return { host, trigger };
}

describe("ConfirmDialog and ConfirmProvider", () => {
  it("defaults focus to Cancel, traps Tab focus, and restores focus to trigger on Escape", async () => {
    const onConfirm = vi.fn();
    const onResult = vi.fn();
    const { host, trigger } = mountHarness(
      {
        title: "Delete tag Checkout?",
        description: "This removes Checkout from every report in this project immediately.",
        confirmLabel: "Delete tag",
        tone: "destructive",
        onConfirm,
      },
      onResult,
    );

    trigger.focus();
    act(() => trigger.click());

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(dialog?.textContent).toContain("Delete tag Checkout?");

    const buttons = Array.from(dialog!.querySelectorAll<HTMLButtonElement>("button"));
    const cancelBtn = buttons.find((b) => b.textContent === "Cancel")!;
    const confirmBtn = buttons.find((b) => b.textContent === "Delete tag")!;
    expect(document.activeElement).toBe(cancelBtn);
    expect(confirmBtn.className).toContain("bg-error");

    // Shift+Tab from first focusable wraps to last
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(document.activeElement).toBe(confirmBtn);

    // Tab from last focusable wraps back to first
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(cancelBtn);

    // Escape closes dialog and restores focus to trigger
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onResult).toHaveBeenCalledWith(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("locks Escape and backdrop while busy, then closes and restores focus on success", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const onConfirm = vi.fn(() => pending);
    const onResult = vi.fn();
    const { host, trigger } = mountHarness(
      {
        title: "Allow http://localhost:3000?",
        description: "Only add a site you run.",
        confirmLabel: "Add origin",
        busyLabel: "Adding…",
        tone: "neutral",
        onConfirm,
      },
      onResult,
    );

    trigger.focus();
    act(() => trigger.click());

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    const confirmBtn = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Add origin",
    )!;
    expect(confirmBtn.className).toContain("bg-brand");

    act(() => confirmBtn.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(confirmBtn.textContent).toBe("Adding…");
    expect(confirmBtn.disabled).toBe(true);

    // Escape and backdrop click are blocked while busy
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      host.querySelector<HTMLElement>('[data-confirm-dialog="true"]')?.click();
    });
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();

    await act(async () => {
      finish();
      await pending;
      await Promise.resolve();
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(onResult).toHaveBeenCalledWith(true);
    expect(document.activeElement).toBe(trigger);
  });

  it("shows async errors inline inside the dialog and allows retrying", async () => {
    const onConfirm = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("Network offline"))
      .mockResolvedValueOnce(undefined);
    const onResult = vi.fn();
    const { host, trigger } = mountHarness(
      {
        title: "Revoke token?",
        description: "Anything using it stops working immediately.",
        confirmLabel: "Revoke token",
        busyLabel: "Revoking…",
        onConfirm,
      },
      onResult,
    );

    act(() => trigger.click());
    const confirmBtn = () =>
      Array.from(host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(
        (b) => b.textContent === "Revoke token",
      )!;

    await act(async () => {
      confirmBtn().click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const alert = host.querySelector('[role="dialog"] [role="alert"]');
    expect(alert?.textContent).toBe("Network offline");
    expect(onResult).not.toHaveBeenCalled();

    // Retry succeeds and closes dialog
    await act(async () => {
      confirmBtn().click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(onResult).toHaveBeenCalledWith(true);
  });
});
