import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CopyButton } from "./CopyButton";
import { LiveAnnouncerProvider } from "./ui/live-announcer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("CopyButton", () => {
  it("derives its accessible name from visible text, keeps focus, and announces politely via LiveAnnouncer", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const onCopied = vi.fn();

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <LiveAnnouncerProvider>
          <CopyButton text="https://tellfix.app/invite/abc" label="Copy link" onCopied={onCopied} />
        </LiveAnnouncerProvider>,
      );
    });

    const button = host.querySelector("button");
    expect(button?.getAttribute("aria-label")).toBeNull();
    expect(button?.textContent?.trim()).toBe("Copy link");

    await act(async () => {
      button?.focus();
      button?.click();
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith("https://tellfix.app/invite/abc");
    expect(onCopied).toHaveBeenCalledTimes(1);
    expect(button?.getAttribute("aria-label")).toBeNull();
    expect(button?.textContent?.trim()).toBe("Copied");
    expect(document.activeElement).toBe(button);

    const polite = host.querySelector('[data-live-announcer="polite"]');
    expect(polite?.getAttribute("role")).toBe("status");
    expect(polite?.getAttribute("aria-live")).toBe("polite");
    expect(polite?.textContent?.trim()).toBe("Copied to clipboard");
  });

  it("falls back to Copy when label is blank so the button always has an accessible name", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <LiveAnnouncerProvider>
          <CopyButton text="https://tellfix.app/invite/abc" label="   " />
        </LiveAnnouncerProvider>,
      );
    });

    const button = host.querySelector("button");
    expect(button?.getAttribute("aria-label")).toBeNull();
    expect(button?.textContent?.trim()).toBe("Copy");
  });
});
