import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EDITABLE,
  HIDDEN,
  MASKED,
  maskClone,
  paintCovers,
  recordMaskOptions,
  screenshotCovers,
  screenshotPrivacy,
  SHOWN,
  type Cover,
} from "./privacy.ts";

describe("recordMaskOptions", () => {
  it("masks rich-text editors by default, and nothing else", () => {
    expect(recordMaskOptions()).toEqual({ maskTextSelector: EDITABLE });
    expect(recordMaskOptions({ maskScreenshots: true })).toEqual({ maskTextSelector: EDITABLE });
  });

  it("masks a selector on top, or everything", () => {
    expect(recordMaskOptions({ maskTextSelector: ".phi" })).toEqual({ maskTextSelector: `${EDITABLE}, .phi` });
    expect(recordMaskOptions({ maskAllText: true, maskTextSelector: ".phi" })).toEqual({
      maskTextSelector: "*",
    });
  });
});

// jsdom does no layout. Every element and every line of text gets a box keyed
// off its `data-at` (or its parent's), so a test can say which ones were covered.
const at = (el: Element | null) => Number(el?.getAttribute("data-at") ?? -1);
const rect = (y: number) => ({ left: 0, top: y, width: 10, height: 5 }) as DOMRect;

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return rect(at(this));
  });
  let text: Node | null = null;
  vi.spyOn(Range.prototype, "selectNodeContents").mockImplementation((node: Node) => {
    text = node;
  });
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [rect(at(text?.parentElement ?? null))],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** The `data-at` of everything a screenshot would cover. */
const covered = (...args: Parameters<typeof screenshotCovers>) =>
  screenshotCovers(...args)
    .map((c) => c.y)
    .sort((a, b) => a - b);

function page(): HTMLElement {
  document.body.innerHTML = `
    <p data-at="1">Plain text</p>
    <p data-at="2" class="rr-mask">Masked <b data-at="3">nested</b></p>
    <p data-at="4" class="phi">Jane Doe, DOB 1980-01-01</p>
    <div data-at="5" class="rr-block"><span data-at="6">inside a block</span><input data-at="7" /></div>
    <input data-at="8" value="typed" />
    <input data-at="9" type="checkbox" />
    <textarea data-at="10">notes</textarea>
    <div data-at="11" id="widget"><p data-at="12">the widget's own text</p><input data-at="13" /></div>
    <p data-at="14">   </p>
    <input data-at="15" type="submit" value="Book for Jane Doe" />
    <span class="rr-mask"><input data-at="16" type="button" value="Jane Doe" /></span>
    <div data-at="17" contenteditable="true"><p data-at="18">a draft</p></div>
    <div data-at="19" contenteditable="false">read only</div>
  `;
  const widget = document.getElementById("widget");
  if (!widget) throw new Error("fixture");
  return widget;
}

describe("screenshotCovers", () => {
  it("covers nothing unless screenshots are masked", () => {
    page();
    expect(covered()).toEqual([]);
    expect(covered({ maskAllText: true, maskTextSelector: ".phi" })).toEqual([]);
  });

  it("boxes out blocks and form fields and covers .rr-mask text, leaving the widget alone", () => {
    const widget = page();
    // 5: the block (its contents go with it), 8 and 10: fields with values,
    // 2 and 3: masked text and its descendants', 16: a masked button's label,
    // 17: a rich-text editor, boxed like a field (its text, 18, goes with it).
    // Not 9, a checkbox, nor 15, an unmasked button, nor 19, not editable.
    expect(covered({ maskScreenshots: true }, widget)).toEqual([2, 3, 5, 8, 10, 16, 17]);
  });

  it("adds the host's own selector, or every line of text", () => {
    const widget = page();
    expect(covered({ maskScreenshots: true, maskTextSelector: ".phi" }, widget)).toEqual([2, 3, 4, 5, 8, 10, 16, 17]);
    expect(covered({ maskScreenshots: true, maskAllText: true }, widget)).toEqual([
      1, 2, 3, 4, 5, 8, 10, 15, 16, 17, 19,
    ]);
  });

  it("drops covers that fall off the viewport", () => {
    document.body.innerHTML = `
      <p data-at="20" class="rr-mask">Visible masked text</p>
      <p data-at="5000" class="rr-mask">Below fold masked text</p>
      <p data-at="-200" class="rr-mask">Above fold masked text</p>
      <div data-at="6000" class="rr-block">Off-screen block</div>
      <input data-at="7000" value="off-screen input" />
      <p data-at="50">Visible plain text</p>
      <p data-at="4000">Off-screen plain text</p>
    `;
    expect(covered({ maskScreenshots: true })).toEqual([20]);
    expect(covered({ maskScreenshots: true, maskAllText: true })).toEqual([20, 50]);
  });

  it("covers masked text that overflows onto the screen from a box that is off it", () => {
    // A fixed-height box scrolled just above the viewport, its overflowing
    // lines still painted inside it: the box's own position says nothing
    // about where its text is.
    document.body.innerHTML = `<div data-at="-40" class="rr-mask" style="height:20px">line one<br>line two</div>`;
    const box = document.querySelector("div");
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [rect(-40), rect(10)],
    });
    expect(box).not.toBeNull();
    expect(covered({ maskScreenshots: true })).toEqual([10, 10]);
  });

  it("covers what is private inside open shadow roots, and a masked host's shadow text", () => {
    document.body.innerHTML = `<x-plain data-at="1"></x-plain><x-masked data-at="2" class="rr-mask"></x-masked>`;
    const plain = document.querySelector("x-plain");
    const masked = document.querySelector("x-masked");
    if (!plain || !masked) throw new Error("fixture");
    plain.attachShadow({ mode: "open" }).innerHTML = `
      <p data-at="30" class="rr-mask">shadow secret</p>
      <p data-at="31">shadow plain</p>
      <input data-at="32" value="typed" />
      <div data-at="33" class="rr-block">blocked</div>`;
    masked.attachShadow({ mode: "open" }).innerHTML = `<p data-at="40">inherits the mask</p><slot></slot>`;
    const slotted = document.createElement("span");
    slotted.setAttribute("data-at", "41");
    slotted.textContent = "slotted into a masked host";
    masked.append(slotted);
    expect(covered({ maskScreenshots: true })).toEqual([30, 32, 33, 40, 41]);
  });
  it("does not double-cover text inside nested masked elements", () => {
    document.body.innerHTML = `
      <div data-at="10" class="rr-mask">
        Outer
        <span data-at="20" class="rr-mask">Inner</span>
      </div>
    `;
    expect(covered({ maskScreenshots: true })).toEqual([10, 20]);
  });
});

describe("screenshotPrivacy", () => {
  it("classifies elements as the recording treats them, inherited down the rendered tree", () => {
    const widget = page();
    const kindOf = screenshotPrivacy({ maskScreenshots: true, maskTextSelector: ".phi" });
    const kind = (n: number) => kindOf(document.querySelector(`[data-at="${n}"]`) as Element);
    expect([1, 9, 14, 15, 19].map(kind)).toEqual([SHOWN, SHOWN, SHOWN, SHOWN, SHOWN]);
    expect([2, 3, 4].map(kind)).toEqual([MASKED, MASKED, MASKED]);
    // blocks and what is in them, fields and editors, a masked button
    expect([5, 6, 7, 8, 10, 16, 17, 18].map(kind)).toEqual([
      HIDDEN,
      HIDDEN,
      HIDDEN,
      HIDDEN,
      HIDDEN,
      HIDDEN,
      HIDDEN,
      HIDDEN,
    ]);
    expect(kindOf(widget)).toBe(SHOWN);
    expect(screenshotPrivacy({ maskAllText: true })(document.querySelector('[data-at="1"]') as Element)).toBe(MASKED);
  });
});

describe("maskClone", () => {
  it("hides a hidden clone and takes the glyphs out of a masked one, leaving others alone", () => {
    const hidden = document.createElement("div");
    const masked = document.createElement("p");
    const gradient = document.createElement("h1");
    gradient.style.setProperty("background-clip", "text");
    gradient.style.backgroundImage = "linear-gradient(red, red)";
    const svgText = document.createElementNS("http://www.w3.org/2000/svg", "text");
    const shown = document.createElement("p");
    maskClone(hidden, HIDDEN);
    maskClone(masked, MASKED);
    maskClone(gradient, MASKED);
    maskClone(svgText, MASKED);
    maskClone(shown, SHOWN);
    expect(hidden.style.getPropertyValue("visibility")).toBe("hidden");
    expect(hidden.style.getPropertyPriority("visibility")).toBe("important");
    expect(masked.style.getPropertyValue("color")).toBe("transparent");
    expect(masked.style.getPropertyValue("-webkit-text-fill-color")).toBe("transparent");
    expect(masked.style.getPropertyValue("text-shadow")).toBe("none");
    expect(masked.style.backgroundImage).toBe("");
    expect(gradient.style.backgroundImage).toBe("none");
    expect(svgText.style.getPropertyValue("fill")).toBe("transparent");
    expect(shown.getAttribute("style")).toBeNull();
  });
});

describe("paintCovers", () => {
  it("rounds covers outward to whole pixels, so no half-covered row shows what is under it", () => {
    const fillRect = vi.fn();
    const ctx = { save: vi.fn(), restore: vi.fn(), fillRect, fillStyle: "" };
    paintCovers(ctx as unknown as CanvasRenderingContext2D, [{ x: 10.4, y: 20.6, width: 30, height: 4.2 }], 1.5);
    // 15.6..60.6 wide and 30.9..37.2 tall become 15..61 and 30..38.
    expect(fillRect).toHaveBeenCalledWith(15, 30, 46, 8);
  });

  it("fills each cover at the shot's scale", () => {
    const fillRect = vi.fn();
    const ctx = { save: vi.fn(), restore: vi.fn(), fillRect, fillStyle: "" };
    const covers: Cover[] = [{ x: 10, y: 20, width: 30, height: 4 }];
    paintCovers(ctx as unknown as CanvasRenderingContext2D, covers, 2);
    expect(fillRect).toHaveBeenCalledWith(20, 40, 60, 8);
  });
});
