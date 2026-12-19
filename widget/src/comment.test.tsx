import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Report, Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";
import { useTellfixWidget } from "./use-tellfix-widget.ts";
import { CommentPins } from "./components/CommentPins.tsx";

// Comment mode end to end, through the widget as a host mounts it: pick
// something on the live page, write about it, send it, find its pin.

const reports: Report[] = [];
const transport: Transport = {
  send: async (report) => {
    reports.push(report);
    return { id: `r${reports.length}` };
  },
};
// jsdom has no mic: this one is granted at once and hands back a clip.
vi.mock("../../packages/core/src/audio.ts", () => ({
  startAudioRecording: () =>
    Promise.resolve({
      stream: { getAudioTracks: () => [], getTracks: () => [] },
      stop: async () => new Blob(["voice"], { type: "audio/webm" }),
    }),
}));

// jsdom can't rasterise: the screenshot fails at once, and the comment goes
// out with its words, as it would in a browser that can't take one.
const offline = () => Promise.reject(new Error("offline"));

const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const inWidget = (selector: string) => shadow()?.querySelector<HTMLElement>(selector) ?? null;
const findButton = (label: string) =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "").startsWith(label),
  );
const uiReady = () =>
  act(async () => {
    await import("./widget-ui.tsx");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
const press = (target: EventTarget, key: string) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true }));
  });

function HostComment() {
  const { start, isOpen } = useTellfixWidget();
  return (
    <>
      <button data-host="" onClick={() => start("comment")}>
        Comment on this page
      </button>
      <output>{isOpen ? "open" : "closed"}</output>
    </>
  );
}

let container: HTMLDivElement;
let page: HTMLElement;
let root: Root;
let pageClicks = 0;

beforeEach(() => {
  Object.assign(URL, { createObjectURL: () => "blob:clip", revokeObjectURL: () => {} });
  reports.length = 0;
  pageClicks = 0;
  page = document.createElement("main");
  page.innerHTML = `<button id="buy">Buy nwo</button><p id="total">The total is <span class="rr-mask">£12</span> today</p>`;
  document.body.appendChild(page);
  const buy = page.querySelector("#buy")!;
  buy.addEventListener("click", () => pageClicks++);
  buy.getBoundingClientRect = () =>
    ({ left: 100, top: 200, width: 80, height: 30, right: 180, bottom: 230, x: 100, y: 200 }) as DOMRect;
  page.querySelector("#total")!.getBoundingClientRect = () =>
    ({ left: 100, top: 300, width: 300, height: 20, right: 400, bottom: 320, x: 100, y: 300 }) as DOMRect;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  render(true);
});

/** The page as a host mounts it; `forAgent` is the site's setting. */
function render(forAgent: boolean) {
  act(() => {
    root.render(
      <TellfixProvider transport={transport} loader={{ recorder: offline, rasteriser: offline }}>
        <HostComment />
        <TellfixWidget trigger="manual" commentsForAgent={forAgent} />
      </TellfixProvider>,
    );
  });
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  page.remove();
  window.getSelection()?.removeAllRanges();
});

async function startCommenting() {
  act(() => container.querySelector<HTMLButtonElement>("[data-host]")?.click());
  await uiReady();
  expect(findButton("Stop commenting")).toBeDefined();
}

describe("comment mode", () => {
  it("comments on a clicked element, sends it for an agent, and pins it to the element", async () => {
    await startCommenting();
    // not a dialog: the user is working in the page
    expect(document.getElementById("tellfix-widget")?.getAttribute("aria-modal")).toBeNull();

    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    // the pick did not press the page's button
    expect(pageClicks).toBe(0);
    const dialog = inWidget('[role="dialog"]');
    expect(dialog?.textContent).toContain("On “Buy nwo”");
    // no tag names for the visitor; the report has them
    expect(dialog?.textContent).not.toContain("button");
    // the visitor isn't asked about agents: that is the site's setting
    expect(inWidget('input[type="checkbox"]')).toBeNull();
    expect(dialog?.textContent).not.toContain("agent");
    expect(findButton("Send comment")?.disabled).toBe(true);

    act(() => typeInto((inWidget("textarea") as HTMLTextAreaElement), "  Should say Buy now  "));
    act(() => findButton("Send comment")?.click());
    await settle();

    expect(reports).toHaveLength(1);
    expect(reports[0]?.text).toBe("Should say Buy now");
    expect(reports[0]?.kind).toBeUndefined();
    expect(reports[0]?.region).toMatchObject({ x: 100, y: 200, width: 80, height: 30, selector: "button#buy" });
    expect(reports[0]?.metadata).toMatchObject({
      selector: "button#buy",
      comment: { element: 'button "Buy nwo"' },
      forAgent: true,
    });
    // still commenting, ready for the next one, with the agent choice kept
    expect(inWidget('[role="dialog"]')).toBeNull();
    expect(shadow()?.textContent).toContain("Comment sent. Pick the next thing");
    expect(container.querySelector("output")?.textContent).toBe("open");

    // the next one is said, not typed
    act(() => page.querySelector<HTMLElement>("#total")?.click());
    await settle();
    expect(inWidget('[role="dialog"]')?.textContent).toContain("On “The total is today”");
    expect((inWidget("textarea") as HTMLTextAreaElement).value).toBe("");
    expect(findButton("Send comment")?.disabled).toBe(true);
    act(() => findButton("Record a voice note")?.click());
    await settle();
    // held while the user is still speaking
    expect(findButton("Send comment")?.disabled).toBe(true);
    act(() => findButton("Stop recording")?.click());
    await settle();
    expect(findButton("Send comment")?.disabled).toBe(false);
    act(() => findButton("Send comment")?.click());
    await settle();

    expect(reports).toHaveLength(2);
    expect(reports[1]?.text).toBeUndefined();
    expect(reports[1]?.audio).toBeInstanceOf(Blob);
    expect(reports[1]?.metadata).toMatchObject({ selector: "p#total", forAgent: true });
    expect(shadow()?.textContent).toContain("2 comments sent.");
    expect(findButton("Comment 2: Voice note")).toBeDefined();

    act(() => findButton("Stop commenting")?.click());
    expect(container.querySelector("output")?.textContent).toBe("closed");

    // the pin stays once the widget is closed, at the element's top-right corner
    const pin = findButton("Comment 1: Should say Buy now")!;
    expect(pin).toBeDefined();
    expect(pin.style.left).toBe("168px");
    expect(pin.style.top).toBe("188px");
    act(() => pin.click());
    expect(pin.getAttribute("aria-expanded")).toBe("true");
    expect(inWidget('[role="dialog"]')?.textContent).toContain("Should say Buy now");
    expect(inWidget('[role="dialog"]')?.textContent).not.toContain("agent");
    await press(inWidget('[role="dialog"]')!, "Escape");
    expect(pin.getAttribute("aria-expanded")).toBe("false");

    // it follows the element, and goes with it
    act(() => page.querySelector("#buy")?.remove());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 1100)));
    expect(findButton("Comment 1")).toBeUndefined();
  });

  it("picks from the keyboard, and leaves the agent flag off when the site turns it off", async () => {
    render(false);
    await startCommenting();
    const buy = page.querySelector<HTMLButtonElement>("#buy")!;
    act(() => buy.focus());
    await press(buy, "Enter");
    await settle();
    expect(inWidget('[role="dialog"]')?.textContent).toContain("On “Buy nwo”");

    const textarea = (inWidget("textarea") as HTMLTextAreaElement);
    act(() => typeInto(textarea, "Typo"));
    // Ctrl+Enter sends
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });
    await settle();
    expect(reports[0]?.metadata.forAgent).toBeUndefined();
    expect(reports[0]?.metadata.comment).toEqual({ element: 'button "Buy nwo"' });
  });

  it("quotes selected text, but never the masked part of it", async () => {
    await startCommenting();
    const p = page.querySelector("#total")!;
    const range = document.createRange();
    range.setStart(p.firstChild!, 4);
    range.setEnd(p.firstChild!, 12);
    window.getSelection()?.addRange(range);
    act(() => (p as HTMLElement).click());
    await settle();
    expect(inWidget("blockquote")?.textContent).toBe("“total is”");

    // back to picking, then the whole paragraph, masked price and all
    await press(inWidget("textarea")!, "Escape");
    expect(findButton("Stop commenting")).toBeDefined();
    window.getSelection()?.removeAllRanges();
    const all = document.createRange();
    all.selectNodeContents(p);
    window.getSelection()?.addRange(all);
    act(() => (p as HTMLElement).click());
    await settle();
    expect(inWidget("blockquote")).toBeNull();
    expect(inWidget('[role="dialog"]')?.textContent).toContain("On “The total is today”");
  });

  it("stops with Escape while picking, and the page works again", async () => {
    await startCommenting();
    await press(document.body, "Escape");
    expect(container.querySelector("output")?.textContent).toBe("closed");
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    expect(pageClicks).toBe(1);
  });
});

describe("idle comment pin tracking", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("registers no viewport listeners, intervals, or CommentPins while idle with default floating trigger", async () => {
    act(() => root.unmount());
    root = createRoot(container);

    const addListener = vi.spyOn(window, "addEventListener");
    const setInt = vi.spyOn(globalThis, "setInterval");
    const raf = vi.spyOn(window, "requestAnimationFrame");

    act(() => {
      root.render(
        <TellfixProvider transport={transport} loader={{ recorder: offline, rasteriser: offline }}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    // Floating launcher is mounted, but CommentPins is not mounted while zero pins exist.
    expect(shadow()?.querySelector("button")).not.toBeNull();
    expect(inWidget("[data-tellfix-pins]")).toBeNull();

    expect(
      addListener.mock.calls.filter(
        ([type, , opts]) => type === "scroll" && (opts === true || (typeof opts === "object" && opts?.capture === true)),
      ),
    ).toHaveLength(0);
    expect(addListener.mock.calls.filter(([type]) => type === "resize")).toHaveLength(0);
    expect(setInt.mock.calls.filter(([, delay]) => delay === 1000)).toHaveLength(0);

    vi.useFakeTimers();
    raf.mockClear();
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      window.dispatchEvent(new Event("resize"));
      vi.advanceTimersByTime(5000);
    });
    expect(raf).not.toHaveBeenCalled();
  });

  it("mounts CommentPins on first pin and cleans up listeners and timer when the last pin is removed", async () => {
    act(() => root.unmount());
    root = createRoot(container);

    const addListener = vi.spyOn(window, "addEventListener");
    const removeListener = vi.spyOn(window, "removeEventListener");
    const setInt = vi.spyOn(globalThis, "setInterval");
    const clearInt = vi.spyOn(globalThis, "clearInterval");

    act(() => {
      root.render(
        <TellfixProvider transport={transport} loader={{ recorder: offline, rasteriser: offline }}>
          <HostComment />
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(inWidget("[data-tellfix-pins]")).toBeNull();

    await startCommenting();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Fix label"));
    act(() => findButton("Send comment")?.click());
    await settle();
    act(() => findButton("Stop commenting")?.click());

    expect(inWidget("[data-tellfix-pins]")).not.toBeNull();
    const pin = findButton("Comment 1: Fix label");
    expect(pin).toBeDefined();
    expect(
      addListener.mock.calls.some(
        ([type, , opts]) => type === "scroll" && (opts === true || (typeof opts === "object" && opts?.capture === true)),
      ),
    ).toBe(true);
    expect(addListener.mock.calls.some(([type]) => type === "resize")).toBe(true);
    expect(setInt.mock.calls.filter(([, delay]) => delay === 1000)).toHaveLength(1);

    removeListener.mockClear();
    clearInt.mockClear();

    act(() => pin!.click());
    act(() => findButton("Remove pin")?.click());

    expect(inWidget("[data-tellfix-pins]")).toBeNull();
    expect(
      removeListener.mock.calls.some(
        ([type, , opts]) => type === "scroll" && (opts === true || (typeof opts === "object" && opts?.capture === true)),
      ),
    ).toBe(true);
    expect(removeListener.mock.calls.some(([type]) => type === "resize")).toBe(true);
    expect(clearInt).toHaveBeenCalled();

    vi.useFakeTimers();
    const raf = vi.spyOn(window, "requestAnimationFrame");
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      window.dispatchEvent(new Event("resize"));
      vi.advanceTimersByTime(5000);
    });
    expect(raf).not.toHaveBeenCalled();
  });

  it("registers no viewport listeners or interval when CommentPins is rendered directly with empty pins", () => {
    act(() => root.unmount());
    root = createRoot(container);

    const addListener = vi.spyOn(window, "addEventListener");
    const setInt = vi.spyOn(globalThis, "setInterval");

    act(() => {
      root.render(<CommentPins pins={[]} onRemove={() => {}} />);
    });

    expect(addListener.mock.calls.filter(([type]) => type === "scroll" || type === "resize")).toHaveLength(0);
    expect(setInt).not.toHaveBeenCalled();
  });
});
