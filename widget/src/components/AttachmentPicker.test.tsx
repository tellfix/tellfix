import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_ATTACHMENT_BYTES } from "../lib/attachments.ts";
import { Composer } from "./Composer.tsx";
import { FeatureComposer } from "./FeatureComposer.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function selectFiles(input: HTMLInputElement, files: File[]) {
  Object.defineProperty(input, "files", { value: files, configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function sizedFile(name: string, size: number, type = "text/plain"): File {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

describe("Widget attachment picker in Composer and FeatureComposer", () => {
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

  it("attaches valid files, shows removable chips, reports accessible errors, and submits attachments in Composer", () => {
    const onSubmit = vi.fn();
    act(() => {
      root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} />);
    });

    // Switch from voice-first to typing so textarea is visible
    const preferType = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Prefer to type?"),
    );
    act(() => preferType?.click());

    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();

    const logFile = sizedFile("network-trace.har", 142 * 1024, "application/json");
    const imgFile = sizedFile("error-log.png", 1.2 * 1024 * 1024, "image/png");
    act(() => {
      selectFiles(input!, [logFile, imgFile]);
    });

    const items = Array.from(container.querySelectorAll('ul[aria-label="Attached files"] li'));
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("network-trace.har");
    expect(items[0]?.textContent).toContain("142 KB");
    expect(items[1]?.textContent).toContain("error-log.png");
    expect(items[1]?.textContent).toContain("1.2 MB");

    // Attempt to attach a disallowed file and an oversized file: error shows, valid files stay
    const badFile = sizedFile("evil.svg", 512, "image/svg+xml");
    const bigFile = sizedFile("huge.zip", MAX_ATTACHMENT_BYTES + 1, "application/zip");
    act(() => {
      selectFiles(input!, [badFile, bigFile]);
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toContain("evil.svg");
    expect(container.querySelectorAll('ul[aria-label="Attached files"] li')).toHaveLength(2);

    // Remove one chip
    const removeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Remove error-log.png"]');
    act(() => removeBtn?.click());
    expect(container.querySelectorAll('ul[aria-label="Attached files"] li')).toHaveLength(1);
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // Type message and submit
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "Attached the HAR trace");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const sendBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Send");
    act(() => sendBtn?.click());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("Attached the HAR trace", null, undefined, undefined, [logFile]);
  });

  it("attaches and submits files in FeatureComposer", () => {
    const onSubmit = vi.fn();
    act(() => {
      root.render(
        <FeatureComposer
          position="bottom-right"
          onScreenshot={() => {}}
          onRemoveScreenshot={() => {}}
          onCancel={() => {}}
          onSubmit={onSubmit}
        />,
      );
    });

    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const specFile = sizedFile("mockup.pdf", 320 * 1024, "application/pdf");
    act(() => {
      selectFiles(input, [specFile]);
    });

    expect(container.querySelectorAll('ul[aria-label="Attached files"] li')).toHaveLength(1);

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "Please support CSV export");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const sendBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.trim().startsWith("Send"),
    );
    act(() => sendBtn?.click());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("Please support CSV export", null, undefined, undefined, undefined, [
      specFile,
    ]);
  });
});
