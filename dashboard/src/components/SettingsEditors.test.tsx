import { act, useState } from "react";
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
import { SentryOrgEditor } from "./SentryOrgEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function mount(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.useRealTimers();
  updateProjectMock.mockReset();
});

describe("SentryOrgEditor", () => {
  it("shows Saving… while saving, renders polite Saved confirmation, and auto-clears", async () => {
    vi.useFakeTimers();
    let resolveSave: ((value: Partial<Project>) => void) | undefined;
    updateProjectMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );

    function Harness() {
      const [sentryOrg, setSentryOrg] = useState<string | undefined>("acme");
      return <SentryOrgEditor projectId="p1" sentryOrg={sentryOrg} onChange={setSentryOrg} />;
    }

    const host = mount(<Harness />);
    const input = host.querySelector<HTMLInputElement>('input[placeholder="acme"]');
    const button = host.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!input || !button) throw new Error("SentryOrgEditor controls missing");

    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("Save");

    setInputValue(input, "beta-org");
    expect(button.disabled).toBe(false);

    act(() => {
      input.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("Saving…");

    await act(async () => {
      resolveSave?.({ sentryOrg: "beta-org" });
    });

    expect(button.textContent).toBe("Save");
    expect(button.disabled).toBe(true);
    const status = host.querySelector('[role="status"]');
    expect(status?.textContent).toBe("Saved");
    expect(status?.getAttribute("aria-live")).toBe("polite");

    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it("clears Saved confirmation on edit and preserves input when save fails", async () => {
    updateProjectMock.mockResolvedValueOnce({ sentryOrg: "beta" }).mockRejectedValueOnce(new Error("Save failed"));

    function Harness() {
      const [sentryOrg, setSentryOrg] = useState<string | undefined>(undefined);
      return <SentryOrgEditor projectId="p1" sentryOrg={sentryOrg} onChange={setSentryOrg} />;
    }

    const host = mount(<Harness />);
    const input = host.querySelector<HTMLInputElement>('input[placeholder="acme"]');
    if (!input) throw new Error("Sentry input missing");

    setInputValue(input, "beta");
    await act(async () => {
      input.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Saved");

    setInputValue(input, "gamma");
    expect(host.querySelector('[role="status"]')).toBeNull();

    await act(async () => {
      input.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(input.value).toBe("gamma");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Save failed");
  });
});

describe("AiKeyEditor", () => {
  it("shows Saving… / Key saved on save and Removing… / Key removed on remove, then auto-clears", async () => {
    vi.useFakeTimers();
    let resolveSave: ((value: Partial<Project>) => void) | undefined;
    updateProjectMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );

    function Harness() {
      const [hasKey, setHasKey] = useState(false);
      return <AiKeyEditor projectId="p1" hasKey={hasKey} onChange={setHasKey} />;
    }

    const host = mount(<Harness />);
    const input = host.querySelector<HTMLInputElement>('input[aria-label="OpenAI API key"]');
    const saveBtn = host.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!input || !saveBtn) throw new Error("AiKeyEditor save controls missing");

    setInputValue(input, "sk-test-123");
    act(() => {
      input.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(saveBtn.disabled).toBe(true);
    expect(saveBtn.textContent).toBe("Saving…");

    await act(async () => {
      resolveSave?.({ aiKey: true });
    });

    const savedBanner = host.querySelector('[role="status"]');
    expect(savedBanner?.textContent).toBe("Key saved");
    expect(savedBanner?.getAttribute("aria-live")).toBe("polite");

    const removeBtn = host.querySelector<HTMLButtonElement>('button[type="button"]');
    if (!removeBtn) throw new Error("Remove button missing");
    expect(removeBtn.textContent).toBe("Remove");

    act(() => {
      removeBtn.click();
    });
    expect(removeBtn.disabled).toBe(true);
    expect(removeBtn.textContent).toBe("Removing…");

    await act(async () => {
      resolveSave?.({ aiKey: false });
    });

    const removedBanner = host.querySelector('[role="status"]');
    expect(removedBanner?.textContent).toBe("Key removed");

    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it("keeps typed key intact when save fails and clears error on edit", async () => {
    updateProjectMock.mockRejectedValueOnce(new Error("Invalid key"));
    const host = mount(<AiKeyEditor projectId="p1" hasKey={false} onChange={vi.fn()} />);

    const input = host.querySelector<HTMLInputElement>('input[aria-label="OpenAI API key"]');
    if (!input) throw new Error("OpenAI key input missing");

    setInputValue(input, "sk-bad-key");
    await act(async () => {
      input.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(input.value).toBe("sk-bad-key");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Invalid key");

    setInputValue(input, "sk-good-key");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});
