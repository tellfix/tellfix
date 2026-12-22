import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommentPins } from "./CommentPins.tsx";
import { ScrollRegion } from "./ScrollRegion.tsx";
import { pageOf, type CommentPin } from "../lib/comment-pins.ts";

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

describe("ScrollRegion (widget)", () => {
  it("omits tabIndex, role, and aria-label when content fits without overflowing", () => {
    const { host, root } = mount();
    act(() => {
      root.render(
        <ScrollRegion label="Quoted text" className="max-h-16 overflow-y-auto">
          <blockquote>Short quote</blockquote>
        </ScrollRegion>,
      );
    });
    const region = host.firstElementChild as HTMLElement;
    expect(region.getAttribute("tabindex")).toBeNull();
    expect(region.getAttribute("role")).toBeNull();
    expect(region.getAttribute("aria-label")).toBeNull();
    expect(region.className).toContain("focus-ring");
    expect(region.className).toContain("focus-ring-inset");
    expect(region.querySelector("blockquote")?.getAttribute("role")).toBeNull();
  });

  it("adds tabIndex=0, role=group, and aria-label on overflow and removes them when content fits again", () => {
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
        <ScrollRegion label="Comment text" className="max-h-32 overflow-y-auto">
          <p>Long comment</p>
        </ScrollRegion>,
      );
    });
    const region = host.firstElementChild as HTMLElement;
    expect(region.getAttribute("tabindex")).toBeNull();

    setDimensions(region, { clientHeight: 128, scrollHeight: 320 });
    act(() => {
      roCallback?.([], {} as ResizeObserver);
    });
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(region.getAttribute("role")).toBe("group");
    expect(region.getAttribute("aria-label")).toBe("Comment text");

    setDimensions(region, { clientHeight: 128, scrollHeight: 100 });
    act(() => {
      roCallback?.([], {} as ResizeObserver);
    });
    expect(region.getAttribute("tabindex")).toBeNull();
    expect(region.getAttribute("role")).toBeNull();
    expect(region.getAttribute("aria-label")).toBeNull();
  });

  it("degrades gracefully without ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const { host, root } = mount();
    act(() => {
      root.render(
        <ScrollRegion label="Quoted text">
          <blockquote>Quote</blockquote>
        </ScrollRegion>,
      );
    });
    const region = host.firstElementChild as HTMLElement;
    expect(region.getAttribute("tabindex")).toBeNull();

    setDimensions(region, { clientHeight: 64, scrollHeight: 160 });
    act(() => {
      root.render(
        <ScrollRegion label="Quoted text">
          <blockquote>Much longer quote</blockquote>
        </ScrollRegion>,
      );
    });
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(region.getAttribute("role")).toBe("group");
  });

  it("skips quote and comment text in Tab order inside CommentPins when non-overflowing, and includes them on overflow", () => {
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

    const target = document.createElement("button");
    target.id = "pay-btn";
    target.textContent = "Pay";
    target.getBoundingClientRect = () => new DOMRect(40, 40, 80, 32);
    document.body.appendChild(target);

    const pin: CommentPin = {
      id: "pin-1",
      page: pageOf(),
      text: "Button did not respond.",
      element: target,
      selector: "#pay-btn",
      comment: {
        quote: "Pay $42.00",
        element: 'button "Pay"',
      },
    };

    const { host, root } = mount();
    act(() => {
      root.render(<CommentPins pins={[pin]} onRemove={() => {}} />);
    });

    const pinBtn = host.querySelector<HTMLButtonElement>('button[aria-label^="Comment 1"]');
    expect(pinBtn).not.toBeNull();
    act(() => {
      pinBtn?.click();
    });

    const dialog = host.querySelector('[role="dialog"]')!;
    const quoteWrapper = dialog.querySelector("blockquote")!.parentElement as HTMLElement;
    const commentWrapper = dialog.querySelector("p")!.parentElement as HTMLElement;

    // Non-overflowing: neither quote nor comment is tabbable
    expect(quoteWrapper.getAttribute("tabindex")).toBeNull();
    expect(commentWrapper.getAttribute("tabindex")).toBeNull();
    expect(dialog.querySelectorAll('[tabindex="0"]')).toHaveLength(0);

    // Overflowing: both become keyboard-focusable group regions
    setDimensions(quoteWrapper, { clientHeight: 64, scrollHeight: 180 });
    setDimensions(commentWrapper, { clientHeight: 128, scrollHeight: 360 });
    act(() => {
      for (const cb of callbacks) cb([], {} as ResizeObserver);
    });

    expect(quoteWrapper.getAttribute("tabindex")).toBe("0");
    expect(quoteWrapper.getAttribute("role")).toBe("group");
    expect(quoteWrapper.getAttribute("aria-label")).toBe("Quoted text");

    expect(commentWrapper.getAttribute("tabindex")).toBe("0");
    expect(commentWrapper.getAttribute("role")).toBe("group");
    expect(commentWrapper.getAttribute("aria-label")).toBe("Comment text");
  });
});
