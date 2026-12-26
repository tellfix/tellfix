import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Report, Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { loadStoredDraft, saveStoredDraft } from "./lib/draft-storage.ts";
import { saveReporterEmail, saveReporterName } from "./lib/email.ts";
import { BUSY_ATTRIBUTE, TELLFIX_HOST_ID } from "./lib/shadow-host.ts";
import { TellfixWidget } from "./widget.tsx";
import { useTellfixWidget } from "./use-tellfix-widget.ts";
import { CommentPins } from "./components/CommentPins.tsx";
import type { CommentOverlayProps } from "./components/CommentOverlay.tsx";
import { popoverFitClass } from "./lib/position.ts";

// Comment mode end to end, through the widget as a host mounts it: pick
// something on the live page, write about it, send it, find its pin.

const reports: Report[] = [];
const transport: Transport = {
  send: async (report) => {
    reports.push(report);
    return { id: `r${reports.length}` };
  },
};
// jsdom has no mic: by default this one is granted at once and hands back a clip.
const defaultStartAudio = () =>
  Promise.resolve({
    stream: { getAudioTracks: () => [], getTracks: () => [] },
    stop: async () => new Blob(["voice"], { type: "audio/webm" }),
  });
let startAudioImpl: () => Promise<{
  stream: { getAudioTracks: () => unknown[]; getTracks: () => unknown[] };
  stop: () => Promise<Blob>;
}> = defaultStartAudio;
vi.mock("../../packages/core/src/audio.ts", () => ({
  startAudioRecording: () => startAudioImpl(),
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

/** The host's own handle on the widget, for `close()` and `open()` from code. */
let widgetControls: ReturnType<typeof useTellfixWidget> | null = null;
function HostControls() {
  const controls = useTellfixWidget();
  useEffect(() => {
    widgetControls = controls;
  });
  return <output>{controls.isOpen ? "open" : "closed"}</output>;
}
function renderWithControls() {
  act(() => {
    root.render(
      <TellfixProvider transport={transport} loader={{ recorder: offline, rasteriser: offline }}>
        <HostControls />
        <TellfixWidget trigger="manual" />
      </TellfixProvider>,
    );
  });
}

afterEach(() => {
  startAudioImpl = defaultStartAudio;
  widgetControls = null;
  act(() => root.unmount());
  container.remove();
  page.remove();
  window.getSelection()?.removeAllRanges();
});

/** Leave a comment on the page's Buy button, then stop commenting, so its
 *  pin shows. */
async function commentOnBuy(text: string) {
  await startCommenting();
  act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
  await settle();
  act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, text));
  act(() => findButton("Send comment")?.click());
  await settle();
  act(() => findButton("Done commenting")?.click());
}

/** Scroll, and wait the frame the pins re-render on. */
const nextFrame = () =>
  act(async () => {
    window.dispatchEvent(new Event("scroll"));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });

async function startCommenting() {
  act(() => container.querySelector<HTMLButtonElement>("[data-host]")?.click());
  await uiReady();
  expect(findButton("Stop commenting")).toBeDefined();
}

describe("comment mode", () => {
  it("drops guest contact on sign-in without losing the picked element or comment", async () => {
    const scope = "pk_comment_contact";
    function show(identity?: { id: string }) {
      act(() => {
        root.render(
          <TellfixProvider
            transport={transport}
            identity={identity}
            loader={{ recorder: offline, rasteriser: offline }}
          >
            <HostComment />
            <TellfixWidget trigger="manual" optInScope={scope} emailCapture="optional" nameCapture />
          </TellfixProvider>,
        );
      });
    }
    saveReporterEmail("guest@example.org", scope);
    saveReporterName("Guest", scope);
    try {
      show();
      await startCommenting();
      act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
      await settle();
      const email = () => shadow()!.querySelector<HTMLInputElement>('input[type="email"]')!.value;
      const name = () => shadow()!.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value;
      expect(email()).toBe("guest@example.org");
      expect(name()).toBe("Guest");
      act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Typo"));
      show({ id: "new-account" });
      expect(email()).toBe("");
      expect(name()).toBe("");
      act(() => findButton("Send comment")?.click());
      await settle();
      expect(reports[0]?.metadata.identity).toEqual({ id: "new-account" });
      expect(reports[0]?.text).toBe("Typo");
    } finally {
      localStorage.clear();
    }
  });

  it("keeps a saved feature draft when discarding a failed comment", async () => {
    const send = vi.spyOn(transport, "send").mockRejectedValueOnce(new Error("offline"));
    saveStoredDraft("default", { kind: "feature", text: "Export CSV" });
    try {
      await startCommenting();
      act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
      await settle();
      act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Typo"));
      act(() => findButton("Send comment")?.click());
      await settle();
      act(() => findButton("Dismiss")?.click());
      expect(findButton("Discard")).toBeDefined();
      act(() => findButton("Discard")?.click());
      expect(container.querySelector("output")?.textContent).toBe("closed");
      expect(loadStoredDraft("default", "feature")?.text).toBe("Export CSV");
    } finally {
      send.mockRestore();
      sessionStorage.clear();
    }
  });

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
    const sendComment = findButton("Send comment")!;
    expect(sendComment.disabled).toBe(false);
    act(() => sendComment.click());
    expect(reports).toHaveLength(0);
    expect(dialog?.textContent).toContain("Add a comment or record a voice note.");
    expect(shadow()?.activeElement).toBe(inWidget("textarea"));

    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "  Should say Buy now  "));
    expect(dialog?.textContent).not.toContain("Add a comment or record a voice note.");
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
    const busy = () => document.getElementById(TELLFIX_HOST_ID)?.hasAttribute(BUSY_ATTRIBUTE);
    expect(busy()).toBe(false);
    act(() => page.querySelector<HTMLElement>("#total")?.click());
    await settle();
    expect(busy()).toBe(true);
    expect(inWidget('[role="dialog"]')?.textContent).toContain("On “The total is today”");
    expect((inWidget("textarea") as HTMLTextAreaElement).value).toBe("");
    expect(findButton("Send comment")?.disabled).toBe(false);
    act(() => findButton("Record a voice note")?.click());
    await settle();
    // held while the user is still speaking
    expect(findButton("Send comment")?.disabled).toBe(false);
    act(() => findButton("Send comment")?.click());
    expect(reports).toHaveLength(1);
    expect(inWidget('[role="dialog"]')?.textContent).toContain("Stop recording before sending.");
    act(() => findButton("Stop recording")?.click());
    await settle();
    expect(inWidget('[role="dialog"]')?.textContent).not.toContain("Stop recording before sending.");
    expect(findButton("Send comment")?.disabled).toBe(false);
    act(() => findButton("Send comment")?.click());
    await settle();

    expect(reports).toHaveLength(2);
    expect(reports[1]?.text).toBeUndefined();
    expect(reports[1]?.audio).toBeInstanceOf(Blob);
    expect(reports[1]?.metadata).toMatchObject({ selector: "p#total", forAgent: true });
    expect(shadow()?.textContent).toContain("2 comments sent.");
    expect(findButton("Comment 2: Voice note")).toBeDefined();

    act(() => findButton("Done commenting")?.click());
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

    const textarea = inWidget("textarea") as HTMLTextAreaElement;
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

  it("enables modal dialog attributes and traps Tab / Shift+Tab inside Popover while picked", async () => {
    await startCommenting();
    const host = document.getElementById("tellfix-widget")!;
    expect(host.getAttribute("role")).toBeNull();
    expect(host.getAttribute("aria-modal")).toBeNull();

    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();

    expect(host.getAttribute("role")).toBe("dialog");
    expect(host.getAttribute("aria-modal")).toBe("true");

    const closeBtn = findButton("Pick something else")!;
    const textarea = inWidget("textarea") as HTMLTextAreaElement;
    act(() => typeInto(textarea, "Check focus trap"));
    const sendBtn = findButton("Send comment")!;
    expect(sendBtn.disabled).toBe(false);

    // Tab from the last tabbable control wraps to the first inside Popover
    act(() => sendBtn.focus());
    expect(shadow()?.activeElement).toBe(sendBtn);
    act(() => {
      sendBtn.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true, composed: true, cancelable: true }),
      );
    });
    expect(shadow()?.activeElement).toBe(closeBtn);

    // Shift+Tab from the first tabbable control wraps to the last inside Popover
    act(() => {
      closeBtn.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, composed: true, cancelable: true }),
      );
    });
    expect(shadow()?.activeElement).toBe(sendBtn);

    // Returning to picking clears modal attributes
    act(() => closeBtn.click());
    await settle();
    expect(host.getAttribute("role")).toBeNull();
    expect(host.getAttribute("aria-modal")).toBeNull();
  });

  it("blocks outside clicks behind Popover from reaching host elements and returns to picking", async () => {
    await startCommenting();
    const buy = page.querySelector<HTMLButtonElement>("#buy")!;
    act(() => buy.click());
    await settle();

    // Clicking the transparent click-shield returns to picking without clicking the host
    const backdrop = inWidget("[data-tellfix-backdrop]")!;
    expect(backdrop).not.toBeNull();
    act(() => backdrop.click());
    await settle();
    expect(pageClicks).toBe(0);
    expect(inWidget('[role="dialog"]')).toBeNull();
    expect(findButton("Stop commenting")).toBeDefined();

    // Re-pick, then the page's own script clicks its button: absorbed, and
    // what the user picked and typed stays (only a click the user makes,
    // which jsdom can't fire, goes back to picking).
    act(() => buy.click());
    await settle();
    expect(inWidget('[role="dialog"]')).not.toBeNull();
    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Keep me"));
    act(() => buy.click());
    await settle();
    expect(pageClicks).toBe(0);
    expect(inWidget('[role="dialog"]')).not.toBeNull();
    expect((inWidget("textarea") as HTMLTextAreaElement).value).toBe("Keep me");
  });

  it("leaves a host's own CommentOverlay non-modal after a pick", async () => {
    let picked: unknown = null;
    function InlineOverlay({ onPick }: CommentOverlayProps) {
      return (
        <button type="button" onClick={() => (picked = onPick(page.querySelector("#buy")!))}>
          Pick buy
        </button>
      );
    }
    act(() => {
      root.render(
        <TellfixProvider transport={transport} loader={{ recorder: offline, rasteriser: offline }}>
          <HostComment />
          <TellfixWidget trigger="manual" components={{ CommentOverlay: InlineOverlay }} />
        </TellfixProvider>,
      );
    });
    act(() => container.querySelector<HTMLButtonElement>("[data-host]")?.click());
    await uiReady();
    act(() => findButton("Pick buy")?.click());
    await settle();
    expect(picked).not.toBeNull();
    expect(document.getElementById("tellfix-widget")?.getAttribute("aria-modal")).toBeNull();
  });

  it("goes back to picking on a tap outside the popover, without cancelling the tap's click", async () => {
    await startCommenting();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    const backdrop = inWidget("[data-tellfix-backdrop]")!;
    const tap = (type: string) => {
      const e = new Event(type, { bubbles: true, cancelable: true, composed: true });
      act(() => backdrop.dispatchEvent(e));
      return e;
    };
    // A cancelled touchend means the browser never fires the click.
    expect(tap("touchstart").defaultPrevented).toBe(false);
    expect(tap("touchend").defaultPrevented).toBe(false);
    act(() => backdrop.click());
    await settle();
    expect(inWidget('[role="dialog"]')).toBeNull();
    expect(pageClicks).toBe(0);
  });

  it("keeps the popover open through the rest of a double click that picked", async () => {
    await startCommenting();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    const backdrop = inWidget("[data-tellfix-backdrop]")!;
    act(() => {
      backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, detail: 2 }));
    });
    await settle();
    expect(inWidget('[role="dialog"]')).not.toBeNull();
  });

  it("stops picking on Escape from the page even when the page stops it, and the page never sees it", async () => {
    const field = document.createElement("input");
    page.appendChild(field);
    let pageEscapes = 0;
    // Like a host modal or menu library: handles Escape and stops it there.
    field.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      pageEscapes++;
      e.stopPropagation();
    });
    await startCommenting();
    field.focus();
    await press(field, "Escape");
    await settle();
    expect(container.querySelector("output")?.textContent).toBe("closed");
    expect(pageEscapes).toBe(0);

    // Not commenting: the page's Escape is the page's again.
    await press(field, "Escape");
    expect(pageEscapes).toBe(1);
  });

  it("closes a pin card left open when a panel opens, so Escape goes to the panel", async () => {
    await startCommenting();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Pinned"));
    act(() => findButton("Send comment")?.click());
    await settle();
    act(() => findButton("Done commenting")?.click());
    await settle();
    act(() => findButton("Comment 1:")?.click());
    await settle();
    expect(inWidget('[role="dialog"]')).not.toBeNull();

    await startCommenting();
    expect(inWidget('[role="dialog"]')).toBeNull();
    await press(document.body, "Escape");
    await settle();
    expect(container.querySelector("output")?.textContent).toBe("closed");
  });

  it("dismisses Popover before Comment mode on Escape even when focus is outside, and restores focus on unpick", async () => {
    await startCommenting();
    const buy = page.querySelector<HTMLButtonElement>("#buy")!;
    act(() => buy.click());
    await settle();
    expect(inWidget('[role="dialog"]')).not.toBeNull();

    // First Escape closes Popover even when dispatched on window/document.body
    await press(document.body, "Escape");
    await settle();
    expect(inWidget('[role="dialog"]')).toBeNull();
    expect(findButton("Stop commenting")).toBeDefined();
    // Focus restores to the focusable picked element
    expect(document.activeElement).toBe(buy);

    // Pick a non-focusable paragraph, then Escape: falls back to PickBar control
    const total = page.querySelector<HTMLElement>("#total")!;
    act(() => total.click());
    await settle();
    expect(inWidget('[role="dialog"]')).not.toBeNull();
    await press(document.body, "Escape");
    await settle();
    expect(inWidget('[role="dialog"]')).toBeNull();
    expect(shadow()?.activeElement).toBe(findButton("Stop commenting"));

    // Second Escape closes Comment mode
    await press(document.body, "Escape");
    await settle();
    expect(container.querySelector("output")?.textContent).toBe("closed");
  });

  it("cancels a pending microphone permission request when sending via click or Ctrl+Enter", async () => {
    const runCase = async (submitWithKey: boolean) => {
      let resolveMic!: (rec: {
        stream: { getAudioTracks: () => unknown[]; getTracks: () => unknown[] };
        stop: () => Promise<Blob>;
      }) => void;
      const stop = vi.fn(async () => new Blob(["late"], { type: "audio/webm" }));
      startAudioImpl = () =>
        new Promise((resolve) => {
          resolveMic = resolve;
        });

      await startCommenting();
      act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
      await settle();

      act(() => findButton("Record a voice note")?.click());
      await settle();
      expect(inWidget('[role="dialog"]')?.textContent).toContain("Waiting for the microphone");

      const textarea = inWidget("textarea") as HTMLTextAreaElement;
      act(() => typeInto(textarea, "Typed while mic prompt is open"));

      if (submitWithKey) {
        act(() => {
          textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
        });
      } else {
        act(() => findButton("Send comment")?.click());
      }
      await settle();

      // Late mic permission grant must be stopped immediately
      await act(async () => {
        resolveMic({ stream: { getAudioTracks: () => [], getTracks: () => [] }, stop });
        await Promise.resolve();
      });
      expect(stop).toHaveBeenCalledTimes(1);

      act(() => findButton("Done commenting")?.click());
      await settle();
    };

    await runCase(false);
    await runCase(true);
  });

  it("measures tall PinCard before placing near the bottom edge and closes it on Escape or outside pointerdown", async () => {
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.getAttribute("role") === "dialog") {
        return {
          left: 0,
          top: 0,
          width: 288,
          height: 320,
          right: 288,
          bottom: 320,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return origGetRect.call(this);
    };

    try {
      const total = page.querySelector<HTMLElement>("#total")!;
      total.getBoundingClientRect = () =>
        ({ left: 100, top: 520, width: 300, height: 24, right: 400, bottom: 544, x: 100, y: 520 }) as DOMRect;

      await startCommenting();
      const range = document.createRange();
      range.setStart(total.firstChild!, 0);
      range.setEnd(total.firstChild!, 12);
      window.getSelection()?.addRange(range);
      act(() => total.click());
      await settle();

      const textarea = inWidget("textarea") as HTMLTextAreaElement;
      act(() => typeInto(textarea, "Line 1\nLine 2\nLine 3\nLine 4\nLine 5"));
      act(() => findButton("Send comment")?.click());
      await settle();

      act(() => findButton("Done commenting")?.click());
      await settle();

      const pin = findButton("Comment 1:")!;
      expect(pin).toBeDefined();
      act(() => pin.click());
      await settle();

      const card = inWidget('[role="dialog"]')!;
      expect(card).not.toBeNull();
      const top = Number(card.style.top.replace(/px$/, ""));
      expect(top).toBeGreaterThanOrEqual(8);
      expect(top + 320).toBeLessThanOrEqual(600 - 8);

      // Escape from outside the card closes it via useDismissLayer and restores focus to the pin
      await press(document.body, "Escape");
      await settle();
      expect(inWidget('[role="dialog"]')).toBeNull();
      expect(shadow()?.activeElement).toBe(pin);

      // Re-open and close via outside pointerdown
      act(() => pin.click());
      await settle();
      expect(inWidget('[role="dialog"]')).not.toBeNull();
      act(() => {
        document.body.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
      });
      await settle();
      expect(inWidget('[role="dialog"]')).toBeNull();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origGetRect;
      Object.defineProperty(window, "innerHeight", { value: origInnerHeight, configurable: true });
    }
  });

  it("applies standard focus-visible ring classes to all interactive buttons in CommentOverlay and CommentPins", async () => {
    const assertFocusRing = (btn: HTMLButtonElement | undefined, name: string) => {
      expect(btn, `expected button "${name}"`).toBeDefined();
      expect(btn!.className.split(/\s+/)).toContain("focus-ring");
      expect(btn!.className).not.toContain("outline-none");
    };

    await startCommenting();
    const stopBtn = findButton("Stop commenting");
    assertFocusRing(stopBtn, "PickBar X");
    expect(stopBtn?.getAttribute("aria-label")).toBe("Stop commenting");

    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    assertFocusRing(findButton("Pick something else"), "Popover X");
    assertFocusRing(findButton("Send comment"), "Popover Send comment");

    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Ring check"));
    act(() => findButton("Send comment")?.click());
    await settle();
    const doneBtn = findButton("Done commenting");
    assertFocusRing(doneBtn, "PickBar Done");
    expect(doneBtn?.textContent?.trim()).toBe("Done");
    // The name starts with the visible word, so saying "click Done" finds it.
    expect(doneBtn?.getAttribute("aria-label")).toBe("Done commenting");

    act(() => doneBtn?.click());
    await settle();
    const pin = findButton("Comment 1: Ring check");
    assertFocusRing(pin, "Pin button");

    act(() => pin!.click());
    await settle();
    assertFocusRing(findButton("Close comment"), "PinCard Close");
    assertFocusRing(findButton("Remove pin"), "PinCard Remove pin");
  });
  it("sending a comment leaves a bug or feature draft saved for this tab alone", async () => {
    const saved = JSON.stringify({ kind: "feature", text: "CSV export", page: window.location.pathname });
    sessionStorage.setItem("tellfix:draft:default", saved);
    try {
      await startCommenting();
      act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
      await settle();
      act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Typo"));
      act(() => findButton("Send comment")?.click());
      await settle();

      expect(reports).toHaveLength(1);
      expect(sessionStorage.getItem("tellfix:draft:default")).toBe(saved);
    } finally {
      sessionStorage.removeItem("tellfix:draft:default");
    }
  });

  it("applies viewport fit and internal scroll classes to Popover and PinCard", async () => {
    const expectedTokens = popoverFitClass().split(" ");

    await startCommenting();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();

    const popover = inWidget('[role="dialog"]')!;
    expect(popover).not.toBeNull();
    const popoverTokens = popover.className.split(/\s+/);
    expect(popoverTokens).toContain("flex-col");
    for (const token of expectedTokens) expect(popoverTokens).toContain(token);
    const popoverScrollBody = popover.querySelector<HTMLElement>(".overflow-y-auto.overscroll-contain");
    expect(popoverScrollBody).not.toBeNull();

    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Check scroll classes"));
    act(() => findButton("Send comment")?.click());
    await settle();
    act(() => findButton("Done commenting")?.click());
    await settle();

    act(() => findButton("Comment 1: Check scroll classes")?.click());
    await settle();

    const pinCard = inWidget('[role="dialog"]')!;
    expect(pinCard).not.toBeNull();
    const pinCardTokens = pinCard.className.split(/\s+/);
    for (const token of expectedTokens) expect(pinCardTokens).toContain(token);
    expect(pinCardTokens).toContain("z-[2147483647]");

    // Over the launcher too, which would cover the card's Remove button.
    act(() =>
      root.render(
        <TellfixProvider transport={transport} loader={{ recorder: offline, rasteriser: offline }}>
          <HostComment />
          <TellfixWidget trigger="floating" />
        </TellfixProvider>,
      ),
    );
    await settle();
    const launcher = findButton("Send feedback")!;
    const card = inWidget('[role="dialog"]')!;
    expect(launcher.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("re-measures Popover height when DiscardStrip toggles and when the viewport resizes", async () => {
    const origInnerWidth = window.innerWidth;
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { value: 800, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });

    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.getAttribute("role") === "dialog") {
        const hasDiscard = this.querySelector('[role="alertdialog"]') !== null;
        const width = Math.min(320, window.innerWidth - 16);
        const height = Math.min(hasDiscard ? 300 : 240, window.innerHeight - 16);
        return {
          left: 0,
          top: 0,
          width,
          height,
          right: width,
          bottom: height,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return origGetRect.call(this);
    };

    try {
      const buy = page.querySelector<HTMLButtonElement>("#buy")!;
      buy.getBoundingClientRect = () =>
        ({ left: 100, top: 400, width: 80, height: 30, right: 180, bottom: 430, x: 100, y: 400 }) as DOMRect;

      await startCommenting();
      act(() => buy.click());
      await settle();

      const popover = inWidget('[role="dialog"]')!;
      // Placed above anchor: 400 - 8 - 240 = 152
      expect(popover.style.top).toBe("152px");
      expect(popover.style.left).toBe("100px");

      // Record voice note and click Close to show DiscardStrip (height grows to 300)
      act(() => findButton("Record a voice note")?.click());
      await settle();
      act(() => findButton("Pick something else")?.click());
      await settle();
      expect(inWidget('[role="alertdialog"]')).not.toBeNull();
      // Re-measured above anchor: 400 - 8 - 300 = 92
      expect(popover.style.top).toBe("92px");

      // Dismiss DiscardStrip with Keep (height shrinks back to 240)
      act(() => findButton("Keep")?.click());
      await settle();
      expect(inWidget('[role="alertdialog"]')).toBeNull();
      expect(popover.style.top).toBe("152px");

      // Resize viewport to 320x256 (400% zoom) and let useViewportTick fire
      Object.defineProperty(window, "innerWidth", { value: 320, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: 256, configurable: true });
      await act(async () => {
        window.dispatchEvent(new Event("resize"));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
      // Width caps to 304 and height caps to 240, clamping left and top to 8px
      expect(popover.style.left).toBe("8px");
      expect(popover.style.top).toBe("8px");
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origGetRect;
      Object.defineProperty(window, "innerWidth", { value: origInnerWidth, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: origInnerHeight, configurable: true });
    }
  });

  it("guards PickBar Stop commenting and Escape with DiscardStrip when a typed draft is held", async () => {
    await startCommenting();
    // Without a draft, Stop commenting closes immediately with no prompt
    act(() => findButton("Stop commenting")?.click());
    expect(inWidget('[role="alertdialog"]')).toBeNull();
    expect(container.querySelector("output")?.textContent).toBe("closed");

    // Type a draft, then unpick back to PickBar
    await startCommenting();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Fix the typo"));
    act(() => findButton("Pick something else")?.click());
    await settle();

    expect(inWidget('[role="dialog"]')).toBeNull();
    expect(inWidget('[role="status"]')?.textContent).toContain("Comment draft kept.");
    expect(inWidget('[role="alertdialog"]')).toBeNull();

    // Clicking Stop commenting opens DiscardStrip inside the bg-elevated container
    act(() => findButton("Stop commenting")?.click());
    await settle();
    const strip = inWidget('[role="alertdialog"]');
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain("Discard your comment draft?");
    expect(strip?.closest(".bg-elevated")).not.toBeNull();
    expect(shadow()?.activeElement).toBe(findButton("Keep draft"));
    expect(container.querySelector("output")?.textContent).toBe("open");

    // Clicking Keep draft closes DiscardStrip and restores focus to Stop commenting
    act(() => findButton("Keep draft")?.click());
    await settle();
    expect(inWidget('[role="alertdialog"]')).toBeNull();
    expect(shadow()?.activeElement).toBe(findButton("Stop commenting"));
    expect(inWidget('[role="status"]')?.textContent).toContain("Comment draft kept.");

    // Escape opens DiscardStrip; a second Escape cancels it and restores focus
    await press(document.body, "Escape");
    await settle();
    expect(inWidget('[role="alertdialog"]')).not.toBeNull();
    expect(shadow()?.activeElement).toBe(findButton("Keep draft"));

    await press(document.body, "Escape");
    await settle();
    expect(inWidget('[role="alertdialog"]')).toBeNull();
    expect(shadow()?.activeElement).toBe(findButton("Stop commenting"));
    expect(container.querySelector("output")?.textContent).toBe("open");

    // Confirming Discard closes comment mode
    act(() => findButton("Stop commenting")?.click());
    await settle();
    act(() => findButton("Discard")?.click());
    await settle();
    expect(container.querySelector("output")?.textContent).toBe("closed");
  });

  it("handles three Escapes from Popover with typed text, clears DiscardStrip on new pick, and closes cleanly after send", async () => {
    await startCommenting();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Align button"));

    // 1st Escape unpicks to PickBar with draft kept
    await press(document.body, "Escape");
    await settle();
    expect(inWidget('[role="dialog"]')).toBeNull();
    expect(inWidget('[role="alertdialog"]')).toBeNull();
    expect(inWidget('[role="status"]')?.textContent).toContain("Comment draft kept.");

    // 2nd Escape opens DiscardStrip
    await press(document.body, "Escape");
    await settle();
    expect(inWidget('[role="alertdialog"]')).not.toBeNull();
    expect(shadow()?.activeElement).toBe(findButton("Keep draft"));

    // 3rd Escape cancels DiscardStrip and restores focus to PickBar button
    await press(document.body, "Escape");
    await settle();
    expect(inWidget('[role="alertdialog"]')).toBeNull();
    expect(shadow()?.activeElement).toBe(findButton("Stop commenting"));

    // Reopen DiscardStrip, then pick another element: strip clears and preserved text stays
    await press(document.body, "Escape");
    await settle();
    expect(inWidget('[role="alertdialog"]')).not.toBeNull();
    act(() => page.querySelector<HTMLElement>("#total")?.click());
    await settle();
    expect(inWidget('[role="alertdialog"]')).toBeNull();
    expect(inWidget('[role="dialog"]')).not.toBeNull();
    expect((inWidget("textarea") as HTMLTextAreaElement).value).toBe("Align button");

    // Sending clears the draft so Done closes in one click with no prompt
    act(() => findButton("Send comment")?.click());
    await settle();
    expect(reports).toHaveLength(1);
    expect(inWidget('[role="status"]')?.textContent).not.toContain("Comment draft kept.");
    act(() => findButton("Done commenting")?.click());
    await settle();
    expect(inWidget('[role="alertdialog"]')).toBeNull();
    expect(container.querySelector("output")?.textContent).toBe("closed");
  });

  it("guards PickBar Done with DiscardStrip when a draft is held after sending a comment", async () => {
    await startCommenting();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "First comment"));
    act(() => findButton("Send comment")?.click());
    await settle();

    // Start a second comment, type text, then unpick back to PickBar
    act(() => page.querySelector<HTMLElement>("#total")?.click());
    await settle();
    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Second draft"));
    act(() => findButton("Pick something else")?.click());
    await settle();

    expect(inWidget('[role="status"]')?.textContent).toContain("Comment draft kept.");
    expect(inWidget('[role="status"]')?.textContent).toContain("1 comment sent.");

    // Done opens DiscardStrip; Keep draft restores focus to Done
    act(() => findButton("Done commenting")?.click());
    await settle();
    expect(inWidget('[role="alertdialog"]')).not.toBeNull();
    expect(shadow()?.activeElement).toBe(findButton("Keep draft"));
    act(() => findButton("Keep draft")?.click());
    await settle();
    expect(inWidget('[role="alertdialog"]')).toBeNull();
    expect(shadow()?.activeElement).toBe(findButton("Done commenting"));

    // Discard leaves comment mode while keeping the sent pin
    act(() => findButton("Done commenting")?.click());
    await settle();
    act(() => findButton("Discard")?.click());
    await settle();
    expect(container.querySelector("output")?.textContent).toBe("closed");
    expect(findButton("Comment 1: First comment")).toBeDefined();
  });

  it("parks a dirty comment draft on host close() and restores it on open()", async () => {
    renderWithControls();

    // Clean comment mode: host close() resets completely
    act(() => widgetControls?.start("comment"));
    await uiReady();
    expect(findButton("Stop commenting")).toBeDefined();
    act(() => widgetControls?.close());
    await settle();
    expect(container.querySelector("output")?.textContent).toBe("closed");
    act(() => widgetControls?.open());
    await settle();
    expect(findButton("Screenshot")).toBeDefined();
    act(() => widgetControls?.close());
    await settle();

    // Dirty comment mode: host close() parks the draft and open() restores it
    act(() => widgetControls?.start("comment"));
    await settle();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Park this draft"));
    act(() => findButton("Pick something else")?.click());
    await settle();
    expect(inWidget('[role="status"]')?.textContent).toContain("Comment draft kept.");

    act(() => widgetControls?.close());
    await settle();
    expect(container.querySelector("output")?.textContent).toBe("closed");
    expect(inWidget('[role="status"]')?.closest("[hidden]")).not.toBeNull();

    act(() => widgetControls?.open());
    await settle();
    expect(container.querySelector("output")?.textContent).toBe("open");
    expect(inWidget('[role="status"]')?.closest("[hidden]")).toBeNull();
    expect(inWidget('[role="status"]')?.textContent).toContain("Comment draft kept.");
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    expect((inWidget("textarea") as HTMLTextAreaElement).value).toBe("Park this draft");

    // Put away with the discard prompt up: the draft comes back without it
    act(() => findButton("Pick something else")?.click());
    await settle();
    act(() => findButton("Stop commenting")?.click());
    await settle();
    expect(inWidget('[role="alertdialog"]')).not.toBeNull();
    act(() => widgetControls?.close());
    await settle();
    act(() => widgetControls?.open());
    await settle();
    expect(inWidget('[role="alertdialog"]')).toBeNull();
    expect(inWidget('[role="status"]')?.textContent).toContain("Comment draft kept.");
  });

  it("lets go of the mic when host close() parks a comment being recorded, and keeps the voice note", async () => {
    const stop = vi.fn(async () => new Blob(["voice"], { type: "audio/webm" }));
    startAudioImpl = async () => ({ stream: { getAudioTracks: () => [], getTracks: () => [] }, stop });
    renderWithControls();
    act(() => widgetControls?.start("comment"));
    await uiReady();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    act(() => findButton("Record a voice note")?.click());
    await settle();
    expect(stop).not.toHaveBeenCalled();

    act(() => widgetControls?.close());
    await settle();
    expect(stop).toHaveBeenCalledTimes(1);

    act(() => widgetControls?.open());
    await settle();
    act(() => findButton("Send comment")?.click());
    await settle();
    expect(reports).toHaveLength(1);
    expect(reports[0]?.audio).toBeInstanceOf(Blob);
  });

  it("lets go of a mic granted after host close() parks a typed comment", async () => {
    let grant!: (rec: Awaited<ReturnType<typeof defaultStartAudio>>) => void;
    const stop = vi.fn(async () => new Blob(["late"], { type: "audio/webm" }));
    startAudioImpl = () => new Promise((resolve) => (grant = resolve));
    renderWithControls();
    act(() => widgetControls?.start("comment"));
    await uiReady();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    act(() => findButton("Record a voice note")?.click());
    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Typed"));
    await settle();

    act(() => widgetControls?.close());
    await settle();
    await act(async () => grant({ stream: { getAudioTracks: () => [], getTracks: () => [] }, stop }));
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe("idle comment pin tracking", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Watches what pin tracking registers on the window: the capture-phase
   *  scroll and resize listeners still held, and its 1000 ms timers still
   *  running. Comment mode's own listeners, there while marking and gone
   *  after, cancel out. */
  function watchViewport() {
    const addListener = vi.spyOn(window, "addEventListener");
    const removeListener = vi.spyOn(window, "removeEventListener");
    const setInt = vi.spyOn(globalThis, "setInterval");
    const clearInt = vi.spyOn(globalThis, "clearInterval");
    const capture = (opts: unknown) =>
      opts === true || (typeof opts === "object" && (opts as AddEventListenerOptions | null)?.capture === true);
    const net = (match: (type: unknown, opts: unknown) => boolean) =>
      addListener.mock.calls.filter(([t, , o]) => match(t, o)).length -
      removeListener.mock.calls.filter(([t, , o]) => match(t, o)).length;
    return {
      held: () => ({
        scroll: net((t, o) => t === "scroll" && capture(o)),
        resize: net((t) => t === "resize"),
      }),
      timers: () =>
        setInt.mock.calls.filter(
          ([, delay], i) => delay === 1000 && !clearInt.mock.calls.some(([id]) => id === setInt.mock.results[i]?.value),
        ).length,
    };
  }

  it("registers no viewport listeners, intervals, or CommentPins while idle with default floating trigger", async () => {
    act(() => root.unmount());
    root = createRoot(container);
    const viewport = watchViewport();

    act(() => {
      root.render(
        <TellfixProvider transport={transport} loader={{ recorder: offline, rasteriser: offline }}>
          <HostComment />
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    // Floating launcher is mounted, but CommentPins is not mounted while zero pins exist.
    expect(shadow()?.querySelector("button")).not.toBeNull();
    expect(inWidget("[data-tellfix-pins]")).toBeNull();
    expect(viewport.held()).toEqual({ scroll: 0, resize: 0 });
    expect(viewport.timers()).toBe(0);

    // Once the UI has loaded, it stays mounted: back to idle with no pins,
    // there is still nothing to track.
    await startCommenting();
    act(() => findButton("Stop commenting")?.click());
    expect(findButton("Stop commenting")).toBeUndefined();
    expect(inWidget("[data-tellfix-pins]")).toBeNull();
    expect(viewport.held()).toEqual({ scroll: 0, resize: 0 });
    expect(viewport.timers()).toBe(0);

    // Spied after the fake timers go in, so a faked rAF can't hide a call.
    vi.useFakeTimers();
    const raf = vi.spyOn(window, "requestAnimationFrame");
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      window.dispatchEvent(new Event("resize"));
      vi.advanceTimersByTime(5000);
    });
    expect(raf).not.toHaveBeenCalled();
  });

  it("mounts CommentPins on first pin, cleans up when the last pin is removed, and starts again on the next pin", async () => {
    act(() => root.unmount());
    root = createRoot(container);

    const { held, timers } = watchViewport();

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

    const idle = held();

    await commentOnBuy("Fix label");

    expect(inWidget("[data-tellfix-pins]")).not.toBeNull();
    const pin = findButton("Comment 1: Fix label");
    expect(pin).toBeDefined();
    expect(held()).toEqual({ scroll: idle.scroll + 1, resize: idle.resize + 1 });
    expect(timers()).toBe(1);

    act(() => pin!.click());
    act(() => findButton("Remove pin")?.click());

    expect(inWidget("[data-tellfix-pins]")).toBeNull();
    expect(held()).toEqual(idle);
    expect(timers()).toBe(0);

    const raf = vi.spyOn(window, "requestAnimationFrame");
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      window.dispatchEvent(new Event("resize"));
    });
    expect(raf).not.toHaveBeenCalled();
    raf.mockRestore();

    // The next pin, after all were removed, is tracked again.
    await commentOnBuy("Still wrong");
    expect(findButton("Comment 1: Still wrong")).toBeDefined();
    expect(held()).toEqual({ scroll: idle.scroll + 1, resize: idle.resize + 1 });
    expect(timers()).toBe(1);
  });

  it("keeps Tab in a pin card opened over a panel, and puts focus on the launcher when the last pin goes", async () => {
    act(() => root.unmount());
    root = createRoot(container);
    act(() => {
      root.render(
        <TellfixProvider transport={transport} loader={{ recorder: offline, rasteriser: offline }}>
          <HostComment />
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    await commentOnBuy("Fix label");
    await settle();

    // The chooser is open (the widget is modal) when the pin's card opens.
    act(() => inWidget("[data-tellfix-launcher]")?.click());
    await settle();
    expect(findButton("Screenshot")).toBeDefined();
    act(() => findButton("Comment 1: Fix label")?.click());
    const close = findButton("Close comment")!;
    const remove = findButton("Remove pin")!;
    expect(shadow()?.activeElement).toBe(close);

    // The card's trap has Tab, not the widget's: from its first control Tab
    // is left to the browser, and from its last it wraps to the first.
    const tab = (from: HTMLElement) => {
      const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, composed: true, cancelable: true });
      act(() => {
        from.dispatchEvent(event);
      });
      return event;
    };
    expect(tab(close).defaultPrevented).toBe(false);
    expect(shadow()?.activeElement).toBe(close);
    act(() => remove.focus());
    expect(tab(remove).defaultPrevented).toBe(true);
    expect(shadow()?.activeElement).toBe(close);

    // Back to idle, then remove the only pin: CommentPins goes with it, and
    // focus lands on the launcher, not the page's body.
    await press(document.body, "Escape");
    await press(document.body, "Escape");
    await settle();
    expect(findButton("Screenshot")).toBeUndefined();
    act(() => findButton("Comment 1: Fix label")?.click());
    act(() => findButton("Remove pin")?.click());
    expect(inWidget("[data-tellfix-pins]")).toBeNull();
    expect(shadow()?.activeElement).toBe(inWidget("[data-tellfix-launcher]"));
  });

  it("keeps tracking across a host SPA navigation, and shows each page's pins there", async () => {
    const start = location.pathname;
    try {
      await commentOnBuy("On the first page");
      expect(findButton("Comment 1: On the first page")).toBeDefined();

      // The host app routes away: that page's pin goes, tracking stays on.
      act(() => history.pushState(null, "", "/other"));
      await nextFrame();
      expect(findButton("Comment 1")).toBeUndefined();
      expect(inWidget("[data-tellfix-pins]")).not.toBeNull();

      // A pin left on the new page shows on it.
      await commentOnBuy("On the second page");
      expect(findButton("Comment 2: On the second page")).toBeDefined();
      expect(findButton("Comment 1")).toBeUndefined();

      // And back again, the first page's pin follows its element once more.
      act(() => history.pushState(null, "", start));
      await nextFrame();
      expect(findButton("Comment 1: On the first page")).toBeDefined();
      expect(findButton("Comment 2")).toBeUndefined();
    } finally {
      history.pushState(null, "", start);
    }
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

  it("prompts inline before unpick() clears a recorded or active voice note, and unpicks immediately without one", async () => {
    await startCommenting();
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();

    // Without a voice note (even with typed text), Close unpicks immediately
    act(() => typeInto(inWidget("textarea") as HTMLTextAreaElement, "Keep these words"));
    act(() => findButton("Pick something else")?.click());
    expect(inWidget('[role="dialog"]')).toBeNull();
    expect(inWidget('[role="alertdialog"]')).toBeNull();

    // Pick again and record a voice note
    act(() => page.querySelector<HTMLButtonElement>("#buy")?.click());
    await settle();
    act(() => findButton("Record a voice note")?.click());
    await settle();

    // While actively recording, Escape prompts inline instead of unpicking
    await press(inWidget('[role="dialog"]')!, "Escape");
    expect(inWidget('[role="alertdialog"]')?.textContent).toContain("Drop voice note?");
    expect(shadow()?.activeElement).toBe(findButton("Keep"));

    // Pressing Escape again cancels the prompt and keeps the popover open
    await press(shadow()?.activeElement ?? inWidget('[role="dialog"]')!, "Escape");
    expect(inWidget('[role="alertdialog"]')).toBeNull();
    expect(inWidget('[role="dialog"]')).not.toBeNull();

    // Finish recording so audio is non-null
    act(() => findButton("Stop recording")?.click());
    await settle();
    expect(findButton("Play voice note")).toBeDefined();

    // Clicking Close prompts inline; Keep preserves the voice note
    act(() => findButton("Pick something else")?.click());
    expect(inWidget('[role="alertdialog"]')?.textContent).toContain("Drop voice note?");
    expect(shadow()?.activeElement).toBe(findButton("Keep"));
    act(() => findButton("Keep")?.click());
    expect(inWidget('[role="alertdialog"]')).toBeNull();
    expect(findButton("Play voice note")).toBeDefined();

    // Pressing Escape prompts inline; Drop unpicks and clears the voice note
    await press(inWidget('[role="dialog"]')!, "Escape");
    expect(inWidget('[role="alertdialog"]')?.textContent).toContain("Drop voice note?");
    act(() => findButton("Drop")?.click());
    expect(inWidget('[role="dialog"]')).toBeNull();
    expect(findButton("Stop commenting")).toBeDefined();
  });
});
