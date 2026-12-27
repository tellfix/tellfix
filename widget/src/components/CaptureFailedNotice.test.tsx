import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptureFailedNotice } from "./CaptureFailedNotice.tsx";
import { Composer } from "./Composer.tsx";
import { FeatureComposer } from "./FeatureComposer.tsx";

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

const findButton = (label: string) =>
  Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);

describe("CaptureFailedNotice", () => {
  it("renders alert role, aria-live=assertive, icon, message, and only the provided actions", () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();

    act(() => {
      root.render(
        <CaptureFailedNotice message="Screenshot failed." onRetry={onRetry} onDismiss={onDismiss} className="mb-3" />,
      );
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toContain("Screenshot failed.");
    expect(alert?.querySelector("svg")).not.toBeNull();

    const retryBtn = findButton("Retry capture");
    const removeBtn = findButton("Remove");
    expect(retryBtn).toBeDefined();
    expect(removeBtn).toBeDefined();
    expect(retryBtn?.className).toContain("focus-ring");
    expect(removeBtn?.className).toContain("focus-ring");

    act(() => {
      retryBtn?.focus();
    });
    expect(document.activeElement).toBe(retryBtn);

    act(() => retryBtn?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);

    act(() => removeBtn?.click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("omits Retry capture and Remove buttons when callbacks are not provided", () => {
    act(() => {
      root.render(<CaptureFailedNotice message="Screenshot failed." />);
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Screenshot failed.");
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });
});

describe("Composer capture failure recovery", () => {
  it("renders CaptureFailedNotice with a focusable Retry capture button when onRetryCapture is provided", () => {
    const onRetryCapture = vi.fn();
    act(() => {
      root.render(
        <Composer
          captureFailed
          onRetryCapture={onRetryCapture}
          position="bottom-right"
          onCancel={() => {}}
          onSubmit={() => {}}
        />,
      );
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toContain("Couldn't grab the screenshot - your note still gets through.");

    const retryBtn = findButton("Retry capture");
    expect(retryBtn).toBeDefined();
    expect(findButton("Remove")).toBeUndefined();

    act(() => {
      retryBtn?.focus();
    });
    expect(document.activeElement).toBe(retryBtn);

    act(() => retryBtn?.click());
    expect(onRetryCapture).toHaveBeenCalledTimes(1);
  });

  it("renders alert text without a Retry capture button when onRetryCapture is omitted", () => {
    act(() => {
      root.render(<Composer captureFailed position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />);
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Couldn't grab the screenshot - your note still gets through.");
    expect(findButton("Retry capture")).toBeUndefined();
  });
});

describe("FeatureComposer capture failure recovery", () => {
  it("renders CaptureFailedNotice with Retry capture and Remove buttons when onRetryCapture is provided", () => {
    const onRetryCapture = vi.fn();
    const onRemoveScreenshot = vi.fn();
    act(() => {
      root.render(
        <FeatureComposer
          captureFailed
          onRetryCapture={onRetryCapture}
          onRemoveScreenshot={onRemoveScreenshot}
          onScreenshot={() => {}}
          position="bottom-right"
          onCancel={() => {}}
          onSubmit={() => {}}
        />,
      );
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toContain("Couldn't grab the screenshot - your idea still gets through.");

    const retryBtn = findButton("Retry capture");
    const removeBtn = findButton("Remove");
    expect(retryBtn).toBeDefined();
    expect(removeBtn).toBeDefined();

    act(() => retryBtn?.click());
    expect(onRetryCapture).toHaveBeenCalledTimes(1);

    act(() => removeBtn?.click());
    expect(onRemoveScreenshot).toHaveBeenCalledTimes(1);
  });

  it("omits Retry capture when onRetryCapture is omitted while keeping Remove", () => {
    const onRemoveScreenshot = vi.fn();
    act(() => {
      root.render(
        <FeatureComposer
          captureFailed
          onRemoveScreenshot={onRemoveScreenshot}
          onScreenshot={() => {}}
          position="bottom-right"
          onCancel={() => {}}
          onSubmit={() => {}}
        />,
      );
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Couldn't grab the screenshot - your idea still gets through.");
    expect(findButton("Retry capture")).toBeUndefined();
    const removeBtn = findButton("Remove");
    expect(removeBtn).toBeDefined();
    act(() => removeBtn?.click());
    expect(onRemoveScreenshot).toHaveBeenCalledTimes(1);
  });
});
