import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";
import { useTellfixWidget } from "./use-tellfix-widget.ts";
import { Composer } from "./components/Composer.tsx";
import { FeatureComposer } from "./components/FeatureComposer.tsx";
import { Result } from "./components/Result.tsx";
import { VoiceNote } from "./components/VoiceNote.tsx";

vi.mock("../../packages/core/src/audio.ts", () => ({
  startAudioRecording: async () => {
    throw new Error("Permission denied");
  },
}));

const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const findButton = (label: string) =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "").startsWith(label),
  );
const uiReady = () =>
  act(async () => {
    await import("./widget-ui.tsx");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function HostButton() {
  const { open } = useTellfixWidget();
  return <button onClick={open}>Open feedback</button>;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("widget keyboard accessibility and live regions", () => {
  it("moves focus into the Chooser when it opens and restores focus to Launcher on Escape", async () => {
    const transport: Transport = { send: async () => ({ id: "r1" }) };
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    const launcher = findButton("Send feedback")!;
    act(() => {
      launcher.focus();
      launcher.click();
    });
    await uiReady();

    // the panel's first tabbable element (modal-focus.ts)
    expect(shadow()?.activeElement).toBe(findButton("Close"));

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });

    const restoredLauncher = findButton("Send feedback");
    expect(restoredLauncher).toBeTruthy();
    expect(shadow()?.activeElement).toBe(restoredLauncher);
  });

  it("restores focus to the prior host element when dismissed via Escape in manual mode", async () => {
    const transport: Transport = { send: async () => ({ id: "r1" }) };
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <HostButton />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });

    const hostBtn = container.querySelector("button")!;
    act(() => {
      hostBtn.focus();
      hostBtn.click();
    });
    await uiReady();

    expect(findButton("Screenshot")).toBeTruthy();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });

    expect(findButton("Screenshot")).toBeUndefined();
    expect(document.activeElement).toBe(hostBtn);
  });

  it("dismisses FeatureComposer on Escape, ignores Escape during loading Result, and dismisses done Result", async () => {
    let resolveSend!: (value: { id: string }) => void;
    const transport: Transport = {
      send: () =>
        new Promise((resolve) => {
          resolveSend = resolve;
        }),
    };

    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    // Open Chooser -> Suggest a feature -> Escape dismisses FeatureComposer
    act(() => findButton("Send feedback")!.click());
    await uiReady();
    act(() => findButton("Suggest a feature")!.click());
    expect(shadow()?.querySelector("textarea")).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(findButton("Send feedback")).toBeTruthy();

    // Re-open FeatureComposer, submit, verify loading Result ignores Escape
    act(() => findButton("Send feedback")!.click());
    act(() => findButton("Suggest a feature")!.click());
    const textarea = shadow()?.querySelector("textarea") as HTMLTextAreaElement;
    act(() => typeInto(textarea, "Keyboard shortcuts"));
    act(() => findButton("Send idea")!.click());

    const status = shadow()?.querySelector('[role="status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.textContent).toContain("Sending");

    // Escape must NOT close while loading
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(shadow()?.querySelector('[role="status"]')).not.toBeNull();

    // Wait for draft.submit to reach transport.send, then resolve -> done state
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      resolveSend({ id: "feat-1" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const closeBtn = findButton("Close");
    expect(shadow()?.activeElement).toBe(closeBtn);
    expect(shadow()?.querySelector('[role="status"]')?.getAttribute("aria-live")).toBe("polite");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(findButton("Send feedback")).toBeTruthy();
  });

  it("exposes role=alert and aria-live=assertive on error messages across Result, Composer, FeatureComposer, and VoiceNote", async () => {
    act(() => {
      root.render(
        <div>
          <Result kind="error" message="Upload failed" position="bottom-right" onClose={() => {}} />
          <Composer captureFailed position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />
          <FeatureComposer
            captureFailed
            position="bottom-right"
            onScreenshot={() => {}}
            onRemoveScreenshot={() => {}}
            onCancel={() => {}}
            onSubmit={() => {}}
          />
          <VoiceNote onChange={() => {}} />
        </div>,
      );
    });

    const alerts = Array.from(container.querySelectorAll('[role="alert"]'));
    expect(alerts).toHaveLength(3);
    for (const alert of alerts) {
      expect(alert.getAttribute("aria-live")).toBe("assertive");
    }

    // Trigger VoiceNote mic error and verify alert role appears
    const micButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Record a voice note"]'),
    );
    await act(async () => {
      micButtons[micButtons.length - 1]?.click();
      await Promise.resolve();
    });

    const alertsAfterMic = Array.from(container.querySelectorAll('[role="alert"]'));
    expect(alertsAfterMic.length).toBeGreaterThanOrEqual(4);
    expect(alertsAfterMic.some((el) => el.textContent?.includes("Mic blocked"))).toBe(true);
  });
});
