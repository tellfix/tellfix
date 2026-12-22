import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

const updateProjectMock = vi.fn();

vi.mock("../lib/api", () => ({
  api: {
    updateProject: (...args: unknown[]) => updateProjectMock(...args),
  },
  isAuthRedirect: () => false,
}));

import { AiKeyEditor } from "./AiKeyEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function mount(node: ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

function findButton(host: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
}

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  updateProjectMock.mockReset();
});

describe("AiKeyEditor", () => {
  it("opens ConfirmDeleteDialog on Remove, focuses Cancel, and cancels on Cancel or Escape without calling updateProject", async () => {
    const onChange = vi.fn();
    const host = mount(<AiKeyEditor projectId="proj_1" hasKey onChange={onChange} />);

    const removeBtn = findButton(host, "Remove");
    expect(removeBtn).toBeDefined();
    removeBtn?.focus();

    await act(async () => removeBtn?.click());
    expect(updateProjectMock).not.toHaveBeenCalled();

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Remove OpenAI key?");
    expect(dialog?.textContent).toContain("write-only");

    const cancelBtn = findButton(host, "Cancel");
    expect(document.activeElement).toBe(cancelBtn);

    // Cancel closes dialog and restores focus
    await act(async () => cancelBtn?.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(removeBtn);

    // Escape closes dialog and restores focus
    await act(async () => removeBtn?.click());
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(removeBtn);
  });

  it("disables controls while removing, shows error on failure, and removes key on retry", async () => {
    const onChange = vi.fn();
    let rejectFirst: ((err: Error) => void) | null = null;
    updateProjectMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );

    const host = mount(<AiKeyEditor projectId="proj_1" hasKey onChange={onChange} />);
    await act(async () => findButton(host, "Remove")?.click());

    const confirmBtn = findButton(host, "Remove key");
    const cancelBtn = findButton(host, "Cancel");
    expect(confirmBtn).toBeDefined();

    await act(async () => confirmBtn?.click());
    expect(confirmBtn?.textContent?.trim()).toBe("Removing…");
    expect(confirmBtn?.disabled).toBe(true);
    expect(cancelBtn?.disabled).toBe(true);

    // Escape ignored while busy
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();

    // Failure keeps dialog open with error and re-enabled controls
    await act(async () => {
      rejectFirst?.(new Error("Failed to remove key"));
    });
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Failed to remove key");
    expect(confirmBtn?.disabled).toBe(false);
    expect(cancelBtn?.disabled).toBe(false);

    // Retry succeeds
    updateProjectMock.mockResolvedValueOnce({ aiKey: false } as Partial<Project>);
    await act(async () => confirmBtn?.click());
    expect(updateProjectMock).toHaveBeenLastCalledWith("proj_1", { aiKey: null });
    expect(onChange).toHaveBeenCalledWith(false);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });
});
