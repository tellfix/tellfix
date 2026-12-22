import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CapturedMetadata, Issue } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppSteps, CrashBlock } from "./IssueAppEvents";
import { IssueTrail } from "./IssueTrail";
import { ReportTranscript } from "./ReportContent";
import { ScrollRegion } from "./ScrollRegion";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  return { host, root };
}

function setDimensions(
  el: HTMLElement,
  dims: { clientHeight: number; scrollHeight: number; clientWidth?: number; scrollWidth?: number },
) {
  Object.defineProperty(el, "clientHeight", { configurable: true, value: dims.clientHeight });
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: dims.scrollHeight });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: dims.clientWidth ?? 200 });
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: dims.scrollWidth ?? 200 });
}

describe("ScrollRegion", () => {
  it("omits tabIndex, role, and aria-label when content does not overflow", () => {
    const { host, root } = mount();
    act(() => {
      root.render(
        <ScrollRegion label="Transcript" landmark className="max-h-80 overflow-y-auto">
          <p>Short text</p>
        </ScrollRegion>,
      );
    });
    const region = host.firstElementChild as HTMLElement;
    expect(region.tagName).toBe("DIV");
    expect(region.getAttribute("tabindex")).toBeNull();
    expect(region.getAttribute("role")).toBeNull();
    expect(region.getAttribute("aria-label")).toBeNull();
    expect(region.className).toContain("focus-ring");
    expect(region.className).toContain("focus-ring-inset");
  });

  it("toggles tabIndex, aria-label, and role on vertical and horizontal overflow via ResizeObserver", () => {
    let roCallback: ResizeObserverCallback | null = null;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    const { host, root } = mount();
    act(() => {
      root.render(
        <ScrollRegion label="Request headers" className="max-h-52 overflow-auto">
          <p>Content</p>
        </ScrollRegion>,
      );
    });
    const region = host.firstElementChild as HTMLElement;
    expect(region.getAttribute("tabindex")).toBeNull();

    // Vertical overflow -> group role (landmark defaults to false)
    setDimensions(region, { clientHeight: 100, scrollHeight: 300 });
    act(() => {
      roCallback?.([], {} as ResizeObserver);
    });
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(region.getAttribute("role")).toBe("group");
    expect(region.getAttribute("aria-label")).toBe("Request headers");

    // Shrinks back to fit -> removes tabIndex, role, aria-label
    setDimensions(region, { clientHeight: 100, scrollHeight: 100 });
    act(() => {
      roCallback?.([], {} as ResizeObserver);
    });
    expect(region.getAttribute("tabindex")).toBeNull();
    expect(region.getAttribute("role")).toBeNull();
    expect(region.getAttribute("aria-label")).toBeNull();

    // Horizontal overflow -> re-enables keyboard focus
    setDimensions(region, { clientHeight: 100, scrollHeight: 100, clientWidth: 200, scrollWidth: 450 });
    act(() => {
      roCallback?.([], {} as ResizeObserver);
    });
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(region.getAttribute("role")).toBe("group");
    expect(region.getAttribute("aria-label")).toBe("Request headers");
  });

  it("uses role=region when landmark is true and supports as=pre", () => {
    let roCallback: ResizeObserverCallback | null = null;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    const { host, root } = mount();
    act(() => {
      root.render(
        <ScrollRegion as="pre" label="Crash stack trace" landmark className="max-h-80 overflow-auto">
          {"Error: boom\n  at pay.tsx:10"}
        </ScrollRegion>,
      );
    });
    const region = host.firstElementChild as HTMLElement;
    expect(region.tagName).toBe("PRE");

    setDimensions(region, { clientHeight: 120, scrollHeight: 400 });
    act(() => {
      roCallback?.([], {} as ResizeObserver);
    });
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(region.getAttribute("role")).toBe("region");
    expect(region.getAttribute("aria-label")).toBe("Crash stack trace");
  });

  it("re-checks overflow when children change and degrades gracefully when ResizeObserver is undefined", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const { host, root } = mount();
    act(() => {
      root.render(
        <ScrollRegion label="Trail events" landmark>
          <span>One</span>
        </ScrollRegion>,
      );
    });
    const region = host.firstElementChild as HTMLElement;
    expect(region.getAttribute("tabindex")).toBeNull();

    setDimensions(region, { clientHeight: 100, scrollHeight: 250 });
    act(() => {
      root.render(
        <ScrollRegion label="Trail events" landmark>
          <span>Many items</span>
        </ScrollRegion>,
      );
    });
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(region.getAttribute("role")).toBe("region");
  });

  it("preserves native list semantics in AppSteps and IssueTrail and wraps CrashBlock stack", () => {
    const callbacks: ResizeObserverCallback[] = [];
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    const { host, root } = mount();
    const metadata: CapturedMetadata = {
      url: "https://shop.test/checkout",
      title: "Checkout",
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 1,
      userAgent: "x",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
      console: [{ at: 1_765_000_000_000, level: "error", text: "boom" }],
    };
    const crash: NonNullable<Issue["crash"]> = {
      key: "crash.json",
      kind: "crash",
      at: 4_000,
      reason: "Uncaught exception",
      exception: "NSInvalidArgumentException",
      appVersion: "1.0.0",
      build: "42",
      stackHead: "0 CoreFoundation\n1 App",
      stackLines: 2,
    };

    act(() => {
      root.render(
        <>
          <IssueTrail metadata={metadata} />
          <AppSteps loaded={{ state: "ready", events: [{ at: 5000, type: "tap", label: "Pay" }] }} crash={undefined} />
          <CrashBlock crash={crash} />
          <ReportTranscript
            issue={{
              audio: {
                key: "audio.webm",
                url: "https://shop.test/audio.webm",
                mime: "audio/webm",
                transcriptStatus: "done",
                transcript: "Long voice note transcript",
              },
            }}
          />
        </>,
      );
    });

    const ul = host.querySelector("ul")!;
    const ol = host.querySelector("ol")!;
    const pre = host.querySelector("pre")!;
    const transcriptP = Array.from(host.querySelectorAll("p")).find((p) =>
      p.textContent?.includes("Long voice note transcript"),
    )!;
    const trailWrapper = ul.parentElement as HTMLElement;
    const stepsWrapper = ol.parentElement as HTMLElement;
    const transcriptWrapper = transcriptP.parentElement as HTMLElement;

    // Neither <ul>, <ol>, nor <p> gets role="region" directly
    expect(ul.getAttribute("role")).toBeNull();
    expect(ol.getAttribute("role")).toBeNull();
    expect(transcriptP.getAttribute("role")).toBeNull();

    setDimensions(trailWrapper, { clientHeight: 100, scrollHeight: 300 });
    setDimensions(stepsWrapper, { clientHeight: 100, scrollHeight: 300 });
    setDimensions(pre, { clientHeight: 100, scrollHeight: 300 });
    setDimensions(transcriptWrapper, { clientHeight: 100, scrollHeight: 300 });
    act(() => {
      for (const cb of callbacks) cb([], {} as ResizeObserver);
    });

    expect(trailWrapper.getAttribute("tabindex")).toBe("0");
    expect(trailWrapper.getAttribute("role")).toBe("region");
    expect(trailWrapper.getAttribute("aria-label")).toBe("Trail events");

    expect(stepsWrapper.getAttribute("tabindex")).toBe("0");
    expect(stepsWrapper.getAttribute("role")).toBe("region");
    expect(stepsWrapper.getAttribute("aria-label")).toBe("App steps");

    expect(pre.getAttribute("tabindex")).toBe("0");
    expect(pre.getAttribute("role")).toBe("region");
    expect(pre.getAttribute("aria-label")).toBe("Crash stack trace");

    expect(transcriptWrapper.getAttribute("tabindex")).toBe("0");
    expect(transcriptWrapper.getAttribute("role")).toBe("region");
    expect(transcriptWrapper.getAttribute("aria-label")).toBe("Voice transcript");
  });
});
