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
  it("announces clipboard copy politely via LiveAnnouncer while keeping a stable aria-label and focus", async () => {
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
    expect(button?.getAttribute("aria-label")).toBe("Copy link");
    expect(button?.textContent).toContain("Copy link");

    await act(async () => {
      button?.focus();
      button?.click();
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith("https://tellfix.app/invite/abc");
    expect(onCopied).toHaveBeenCalledTimes(1);
    expect(button?.getAttribute("aria-label")).toBe("Copy link");
    expect(button?.textContent).toContain("Copied");
    expect(document.activeElement).toBe(button);

    const polite = host.querySelector('[data-live-announcer="polite"]');
    expect(polite?.getAttribute("role")).toBe("status");
    expect(polite?.getAttribute("aria-live")).toBe("polite");
    expect(polite?.textContent?.trim()).toBe("Copied to clipboard");
  });
});
