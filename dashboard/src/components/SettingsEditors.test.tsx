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
import { LiveAnnouncerProvider } from "./ui/live-announcer";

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
  it("says Saving… then Saved on its button, shows what the server kept, and goes back to Save", async () => {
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

    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.textContent).toBe("Save");

    setInputValue(input, "https://Beta-Org.sentry.io");
    expect(button.getAttribute("aria-disabled")).toBe("false");

    act(() => {
      input.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.textContent).toBe("Saving…");

    await act(async () => {
      resolveSave?.({ sentryOrg: "beta-org" });
    });

    expect(button.textContent).toBe("Saved");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(input.value).toBe("beta-org");

    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(button.textContent).toBe("Save");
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
    const button = host.querySelector('button[type="submit"]');
    expect(button?.textContent).toBe("Saved");

    setInputValue(input, "gamma");
    expect(button?.textContent).toBe("Save");

    await act(async () => {
      input.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(input.value).toBe("gamma");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Save failed");
  });
});

describe("AiKeyEditor", () => {
  it("announces a saved and a removed key, and moves the focus to what replaces the form", async () => {
    let resolveSave: ((value: Partial<Project>) => void) | undefined;
    updateProjectMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );

    function Harness() {
      const [hasKey, setHasKey] = useState(false);
      return (
        <LiveAnnouncerProvider>
          <AiKeyEditor projectId="p1" hasKey={hasKey} onChange={setHasKey} />
        </LiveAnnouncerProvider>
      );
    }

    const host = mount(<Harness />);
    const input = host.querySelector<HTMLInputElement>('input[aria-label="OpenAI API key"]');
    const saveBtn = host.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!input || !saveBtn) throw new Error("AiKeyEditor save controls missing");

    input.focus();
    setInputValue(input, "sk-test-123");
    act(() => {
      input.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(saveBtn.getAttribute("aria-disabled")).toBe("true");
    expect(input.readOnly).toBe(true);
    expect(saveBtn.textContent).toBe("Saving…");

    await act(async () => {
      resolveSave?.({ aiKey: true });
    });

    const announced = () => host.querySelector('[data-live-announcer="polite"]')?.textContent?.trim();
    expect(announced()).toBe("Key saved");

    const removeBtn = host.querySelector<HTMLButtonElement>('button[type="button"]');
    if (!removeBtn) throw new Error("Remove button missing");
    expect(removeBtn.textContent).toBe("Remove");
    expect(document.activeElement).toBe(removeBtn);

    act(() => {
      removeBtn.click();
    });
    const confirmBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Remove key");
    if (!confirmBtn) throw new Error("Confirm remove button missing");
    act(() => {
      confirmBtn.click();
    });
    expect(removeBtn.getAttribute("aria-disabled")).toBe("true");
    expect(removeBtn.textContent).toBe("Removing…");
    expect(confirmBtn.disabled).toBe(true);
    expect(confirmBtn.textContent).toBe("Removing…");

    await act(async () => {
      resolveSave?.({ aiKey: false });
    });

    expect(announced()).toBe("Key removed");
    const back = host.querySelector<HTMLInputElement>('input[aria-label="OpenAI API key"]');
    expect(back?.value).toBe("");
    expect(document.activeElement).toBe(back);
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
