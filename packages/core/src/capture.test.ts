import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaptureLoader } from "./loader.ts";
import type { Mark } from "./marks.ts";
import {
  bakeMarks,
  canvasBackgrounds,
  captureFullPage,
  captureScale,
  captureViewport,
  fullPageScale,
  keepForViewport,
  maskedCloneHooks,
  MAX_CANVAS_PIXELS,
  overBudget,
  pickScreenshot,
  SCREENSHOT_BUDGET_BYTES,
  unreadableSheetImports,
  viewportFilter,
  withReadableFonts,
} from "./capture.ts";

const VW = 1000;
const VH = 800;

/** A cover as `paintCovers` fills it: scaled, then rounded outward to whole pixels. */
const snapped = (x: number, y: number, width: number, height: number, scale: number) => {
  const left = Math.floor(x * scale);
  const top = Math.floor(y * scale);
  return [left, top, Math.ceil((x + width) * scale) - left, Math.ceil((y + height) * scale) - top];
};

/** Build a DOMRect-shaped box from its top-left corner and size. */
const box = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

describe("keepForViewport", () => {
  it("keeps a box fully inside the viewport", () => {
    expect(keepForViewport(box(10, 10, 100, 100), VW, VH)).toBe(true);
  });

  it("drops a box below the fold", () => {
    expect(keepForViewport(box(0, 1200, 500, 300), VW, VH)).toBe(false);
  });

  it("drops a box scrolled above the viewport", () => {
    expect(keepForViewport(box(0, -900, 500, 300), VW, VH)).toBe(false);
  });

  it("drops boxes off either side", () => {
    expect(keepForViewport(box(-600, 10, 500, 100), VW, VH)).toBe(false);
    expect(keepForViewport(box(1400, 10, 500, 100), VW, VH)).toBe(false);
  });

  it("keeps a box straddling the fold - the visible half still crops in", () => {
    expect(keepForViewport(box(0, 700, 500, 400), VW, VH)).toBe(true);
    expect(keepForViewport(box(0, -100, 500, 400), VW, VH)).toBe(true);
  });

  it("keeps a box taller than the viewport that spans it entirely", () => {
    expect(keepForViewport(box(0, -500, 500, 3000), VW, VH)).toBe(true);
  });

  it("keeps a zero-size box so its children are judged on their own", () => {
    // Wrappers that collapse to nothing still parent visible content.
    expect(keepForViewport(box(0, 5000, 0, 0), VW, VH)).toBe(true);
  });

  it("drops a box resting exactly on the far edge", () => {
    // bottom === 0 and top === vh are both fully outside.
    expect(keepForViewport(box(0, -300, 500, 300), VW, VH)).toBe(false);
    expect(keepForViewport(box(0, VH, 500, 300), VW, VH)).toBe(false);
  });

  it("keeps a box overlapping the edge by a single pixel", () => {
    expect(keepForViewport(box(0, -299, 500, 300), VW, VH)).toBe(true);
    expect(keepForViewport(box(0, VH - 1, 500, 300), VW, VH)).toBe(true);
  });
});

describe("pickScreenshot", () => {
  const plain = new Blob(["plain"]);
  const baked = new Blob(["baked"]);

  it("waits for the bake instead of sending the un-marked shot already in state", async () => {
    // The regression this exists for: leaving the markup step leaves the plain
    // capture in state and the baked one still in flight. Sending the settled
    // blob there throws away every mark the user drew.
    let resolve: (b: Blob) => void = () => undefined;
    const pending = new Promise<Blob>((r) => (resolve = r));
    const picked = pickScreenshot(pending, plain);
    resolve(baked);
    expect(await picked).toBe(baked);
  });

  it("falls back to the settled shot when the promise fails", async () => {
    expect(await pickScreenshot(Promise.reject(new Error("nope")), plain)).toBe(plain);
  });

  it("falls back to the settled shot for a flow that never had a promise", async () => {
    // A recording's last-frame thumbnail lands straight in state.
    expect(await pickScreenshot(null, plain)).toBe(plain);
  });

  it("is null when there is no shot at all", async () => {
    expect(await pickScreenshot(null, null)).toBeNull();
    expect(await pickScreenshot(Promise.reject(new Error("nope")), null)).toBeNull();
  });

  it("resolves to the promise's blob even with nothing settled yet", async () => {
    expect(await pickScreenshot(Promise.resolve(baked), null)).toBe(baked);
  });
});

describe("unreadableSheetImports", () => {
  const readable = (href: string | null) => ({ href, cssRules: [] });
  const crossOrigin = (href: string) => ({
    href,
    get cssRules(): unknown {
      throw new DOMException("Cannot access rules", "SecurityError");
    },
  });

  it("re-declares a cross-origin sheet the page can't read as an import", () => {
    const href = "https://fonts.googleapis.com/css2?family=Inter&display=swap";
    expect(unreadableSheetImports([crossOrigin(href)])).toBe(`@import url("${href}");`);
  });

  it("leaves readable sheets and inline <style> to modern-screenshot", () => {
    expect(unreadableSheetImports([readable("https://host.test/app.css"), readable(null)])).toBe("");
  });

  it("imports every unreadable sheet, one rule each", () => {
    const css = unreadableSheetImports([
      crossOrigin("https://a.test/a.css"),
      readable("https://host.test/app.css"),
      crossOrigin("https://b.test/b.css"),
    ]);
    expect(css).toBe('@import url("https://a.test/a.css");\n@import url("https://b.test/b.css");');
  });
});

describe("captureScale", () => {
  const page = 1440 * 2000;

  it("matches a Retina display", () => {
    expect(captureScale(2, page)).toBe(2);
    expect(captureScale(1.5, page)).toBe(1.5);
  });

  it("caps very dense displays at 2x", () => {
    expect(captureScale(3, page)).toBe(2);
  });

  it("never drops below 1x, even zoomed out", () => {
    expect(captureScale(1, page)).toBe(1);
    expect(captureScale(0.5, page)).toBe(1);
  });

  it("falls back to 1x for a missing ratio", () => {
    expect(captureScale(Number.NaN, page)).toBe(1);
  });

  it("scales down on a long page so the document canvas stays in bounds", () => {
    const long = 1440 * 8000;
    const scale = captureScale(2, long);
    expect(scale).toBeLessThan(2);
    expect(long * scale * scale).toBeLessThanOrEqual(16_777_216);
  });

  it("stays at 1x for a page too big even for that", () => {
    expect(captureScale(2, 1440 * 20000)).toBe(1);
  });

  it("caps at a host's own maximum", () => {
    expect(captureScale(2, page, 1)).toBe(1);
    // still within the canvas limit
    expect(captureScale(3, 1000 * 1000, 3)).toBe(3);
  });
});

describe("overBudget", () => {
  const over = SCREENSHOT_BUDGET_BYTES + 1;

  it("keeps a sharp shot that fits the upload cap", () => {
    expect(overBudget(SCREENSHOT_BUDGET_BYTES, 2000, 1000)).toBe(false);
  });

  it("redoes a sharp shot that would be rejected", () => {
    expect(overBudget(over, 2000, 1000)).toBe(true);
  });

  it("leaves a 1x shot alone - there is no resolution left to give up", () => {
    expect(overBudget(over, 1000, 1000)).toBe(false);
  });

  it("measures against a host's own budget", () => {
    expect(overBudget(2048, 2000, 1000, 1024)).toBe(true);
    expect(overBudget(1024, 2000, 1000, 1024)).toBe(false);
  });
});

describe("withReadableFonts", () => {
  const crossOrigin = {
    href: "https://fonts.googleapis.com/css2?family=Inter",
    get cssRules(): unknown {
      throw new DOMException("Cannot access rules", "SecurityError");
    },
  };
  const injected = () => document.head.querySelector<HTMLStyleElement>("style");

  it("adds the imports inert, so the live page never applies them", async () => {
    const during = await withReadableFonts(async () => {
      const style = injected();
      return { media: style?.media, css: style?.textContent };
    }, [crossOrigin]);
    expect(during.media).toBe("not all");
    expect(during.css).toBe(`@import url("${crossOrigin.href}");`);
  });

  it("removes the stylesheet afterwards, even when the capture throws", async () => {
    await expect(withReadableFonts(() => Promise.reject(new Error("capture failed")), [crossOrigin])).rejects.toThrow(
      "capture failed",
    );
    expect(injected()).toBeNull();
  });

  it("adds nothing when every sheet is readable", async () => {
    const during = await withReadableFonts(async () => injected(), [{ href: null, cssRules: [] }]);
    expect(during).toBeNull();
  });
});

describe("viewportFilter", () => {
  it("drops the excluded UI host and its subtree, keeps the page", () => {
    const host = document.createElement("div");
    const page = document.createElement("main");
    document.body.append(host, page);
    try {
      const filter = viewportFilter(host);
      expect(filter(host)).toBe(false);
      expect(filter(page)).toBe(true);
      expect(filter(document.createElement("script"))).toBe(false);
      expect(filter(document.createTextNode("x"))).toBe(true);
    } finally {
      host.remove();
      page.remove();
    }
  });

  it("keeps everything visible when nothing is excluded", () => {
    const page = document.createElement("main");
    document.body.append(page);
    try {
      expect(viewportFilter()(page)).toBe(true);
    } finally {
      page.remove();
    }
  });

  it("never calls getComputedStyle, and keeps the head as it is", () => {
    const style = document.createElement("style");
    const link = document.createElement("link");
    const headScript = document.createElement("script");
    const visible = document.createElement("div");
    const offscreen = document.createElement("section");
    const offscreenChild = document.createElement("div");
    offscreen.append(offscreenChild);
    document.head.append(style, link, headScript);
    document.body.append(visible, offscreen);

    vi.spyOn(visible, "getBoundingClientRect").mockReturnValue(box(0, 50, 200, 100) as DOMRect);
    vi.spyOn(offscreen, "getBoundingClientRect").mockReturnValue(box(0, 2000, 200, 100) as DOMRect);
    vi.spyOn(offscreenChild, "getBoundingClientRect").mockReturnValue(box(0, 2010, 100, 50) as DOMRect);
    const gcs = vi.spyOn(window, "getComputedStyle");

    try {
      const filter = viewportFilter();
      expect(gcs).not.toHaveBeenCalled();
      expect(filter(document.head)).toBe(true);
      expect(filter(style)).toBe(true);
      expect(filter(link)).toBe(true);
      expect(filter(headScript)).toBe(false);
      expect(filter(visible)).toBe(true);
      expect(filter(offscreen)).toBe(false);
      expect(filter(offscreenChild)).toBe(false);
      expect(gcs).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      style.remove();
      link.remove();
      headScript.remove();
      visible.remove();
      offscreen.remove();
    }
  });

  it("keeps zero-size wrappers with visible descendants and keeps above-viewport siblings as empty shells", () => {
    const above = document.createElement("section");
    const aboveChild = document.createElement("h2");
    const aboveMiddle = document.createElement("p");
    const aboveLast = document.createElement("p");
    const aboveLastChild = document.createElement("b");
    const aboveText = document.createTextNode("text");
    aboveLast.append(aboveLastChild);
    above.append(aboveChild, aboveText, aboveMiddle, aboveLast);
    const wrapper = document.createElement("div");
    const visibleChild = document.createElement("span");
    wrapper.append(visibleChild);
    document.body.append(above, wrapper);

    vi.spyOn(document.body, "getBoundingClientRect").mockReturnValue(box(0, -500, 1000, 2000) as DOMRect);
    vi.spyOn(above, "getBoundingClientRect").mockReturnValue(box(0, -500, 1000, 400) as DOMRect);
    vi.spyOn(aboveChild, "getBoundingClientRect").mockReturnValue(box(0, -450, 900, 100) as DOMRect);
    vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(box(0, 0, 0, 0) as DOMRect);
    vi.spyOn(visibleChild, "getBoundingClientRect").mockReturnValue(box(10, 20, 100, 40) as DOMRect);

    try {
      const filter = viewportFilter();
      expect(filter(wrapper)).toBe(true);
      expect(filter(visibleChild)).toBe(true);
      // Above-viewport sibling stays as an empty shell to preserve scroll offset.
      // Its first and last children stay as shells (their margins can collapse
      // through it); everything else in it, text included, is dropped.
      expect(filter(above)).toBe(true);
      expect(filter(aboveChild)).toBe(true);
      expect(filter(aboveMiddle)).toBe(false);
      expect(filter(aboveLast)).toBe(true);
      expect(filter(aboveText)).toBe(false);
      // and so on down the first/last chain
      expect(filter(aboveLastChild)).toBe(true);
    } finally {
      vi.restoreAllMocks();
      above.remove();
      wrapper.remove();
    }
  });
});

describe("viewportFilter in reversed flows and shadow DOM", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("keeps earlier siblings that sit right of the viewport as shells, so a reversed row doesn't shift", () => {
    // flex-direction: row-reverse scrolled sideways: the first items are off to the right.
    const row = document.createElement("div");
    const [first, visible, later] = [0, 1, 2].map(() => document.createElement("div"));
    if (!first || !visible || !later) throw new Error("fixture");
    row.append(first, visible, later);
    document.body.append(row);
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(box(-1400, 0, 3000, 100) as DOMRect);
    vi.spyOn(first, "getBoundingClientRect").mockReturnValue(box(1300, 0, 300, 100) as DOMRect);
    vi.spyOn(visible, "getBoundingClientRect").mockReturnValue(box(500, 0, 300, 100) as DOMRect);
    vi.spyOn(later, "getBoundingClientRect").mockReturnValue(box(-300, 0, 200, 100) as DOMRect);

    const filter = viewportFilter();
    expect(filter(visible)).toBe(true);
    expect(filter(first)).toBe(true);
    // Left of the viewport, so a shell too.
    expect(filter(later)).toBe(true);
  });

  it("keeps visible content inside open shadow roots and what is slotted into them", () => {
    const host = document.createElement("x-card");
    const shadow = host.attachShadow({ mode: "open" });
    const inner = document.createElement("p");
    const wrapper = document.createElement("div");
    const slot = document.createElement("slot");
    wrapper.append(slot);
    shadow.append(inner, wrapper);
    const slotted = document.createElement("span");
    host.append(slotted);
    document.body.append(host);
    for (const el of [host, inner, wrapper, slotted]) {
      vi.spyOn(el, "getBoundingClientRect").mockReturnValue(box(0, 10, 100, 20) as DOMRect);
    }

    const filter = viewportFilter();
    expect(filter(host)).toBe(true);
    expect(filter(inner)).toBe(true);
    expect(filter(wrapper)).toBe(true);
    expect(filter(slotted)).toBe(true);
    expect(filter(inner.appendChild(document.createTextNode("x")))).toBe(true);
  });
});

describe("maskedCloneHooks", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  /** Clone `root`'s subtree the way modern-screenshot does: `filter` before
   *  each child, `onCloneEachNode` after each element's children. */
  function cloneLike(root: Element, hooks: ReturnType<typeof maskedCloneHooks>): Element {
    const clone = (node: Node): Node => {
      const copy = node.cloneNode(false);
      const children = node instanceof Element && node.shadowRoot ? node.shadowRoot.childNodes : node.childNodes;
      for (const child of Array.from(children)) {
        const nodes = child instanceof HTMLSlotElement ? child.assignedNodes() : [child];
        for (const n of nodes) if (hooks.filter(n)) copy.appendChild(clone(n));
      }
      if (copy instanceof Element) hooks.onCloneEachNode?.(copy);
      return copy;
    };
    return clone(root) as Element;
  }

  it("does nothing without maskScreenshots", () => {
    const filter = () => true;
    const hooks = maskedCloneHooks({ maskAllText: true }, filter);
    expect(hooks.filter).toBe(filter);
    expect(hooks.onCloneEachNode).toBeUndefined();
    expect(() => hooks.verify()).not.toThrow();
  });

  it("hides blocks and fields, and makes masked text transparent, in the clone", () => {
    document.body.innerHTML = `
      <p id="plain">plain</p>
      <p id="masked" class="rr-mask">secret <b id="nested">nested</b></p>
      <div id="block" class="rr-block"><span id="inBlock">x</span></div>
      <input id="field" value="typed" />
    `;
    const hooks = maskedCloneHooks({ maskScreenshots: true }, () => true);
    // Root first, as modern-screenshot is handed the document element.
    const clone = cloneLike(document.documentElement, hooks);
    expect(() => hooks.verify()).not.toThrow();
    const style = (id: string) => (clone.querySelector(`#${id}`) as HTMLElement).style;
    expect(style("plain").color).toBe("");
    expect(style("masked").getPropertyValue("color")).toBe("transparent");
    expect(style("masked").getPropertyPriority("color")).toBe("important");
    expect(style("nested").getPropertyValue("color")).toBe("transparent");
    expect(style("block").visibility).toBe("hidden");
    expect(style("inBlock").visibility).toBe("hidden");
    expect(style("field").visibility).toBe("hidden");
  });

  it("follows privacy into open shadow roots, and from a masked host to its shadow content", () => {
    const host = document.createElement("x-card");
    host.className = "rr-mask";
    host.attachShadow({ mode: "open" }).innerHTML = `<p id="inner">shadow secret</p>`;
    const other = document.createElement("x-card");
    other.attachShadow({ mode: "open" }).innerHTML = `<input id="shadowField" value="v" /><p id="shown">ok</p>`;
    document.body.append(host, other);
    const hooks = maskedCloneHooks({ maskScreenshots: true }, () => true);
    const clone = cloneLike(document.documentElement, hooks);
    expect(() => hooks.verify()).not.toThrow();
    expect((clone.querySelector("#inner") as HTMLElement).style.color).toBe("transparent");
    expect((clone.querySelector("#shadowField") as HTMLElement).style.visibility).toBe("hidden");
    expect((clone.querySelector("#shown") as HTMLElement).style.color).toBe("");
  });

  it("leaves out text slotted into a masked slot, as its clone lands outside the slot", () => {
    const host = document.createElement("x-slot");
    host.attachShadow({ mode: "open" }).innerHTML = `<div id="wrap"><slot class="rr-mask"></slot></div>`;
    const text = document.createTextNode("slotted secret");
    host.append(text);
    document.body.append(host);
    const hooks = maskedCloneHooks({ maskScreenshots: true }, () => true);
    expect(hooks.filter(text)).toBe(false);
    expect(hooks.filter(document.createTextNode("unslotted"))).toBe(true);
  });

  it("refuses to vouch for a clone it could not pair up", () => {
    const hooks = maskedCloneHooks({ maskScreenshots: true }, () => true);
    hooks.filter(document.body);
    hooks.onCloneEachNode?.(document.createElement("div"));
    hooks.onCloneEachNode?.(document.documentElement.cloneNode(false));
    expect(() => hooks.verify()).toThrow("privacy masking");

    const unreported = maskedCloneHooks({ maskScreenshots: true }, () => true);
    unreported.filter(document.body);
    unreported.onCloneEachNode?.(document.documentElement.cloneNode(false));
    expect(() => unreported.verify()).toThrow("privacy masking");

    expect(() => maskedCloneHooks({ maskScreenshots: true }, () => true).verify()).toThrow("privacy masking");
  });

  it("drops what the viewport filter drops, without pairing it", () => {
    const hooks = maskedCloneHooks({ maskScreenshots: true }, (node) => node !== document.body);
    expect(hooks.filter(document.body)).toBe(false);
    hooks.onCloneEachNode?.(document.documentElement.cloneNode(false));
    expect(() => hooks.verify()).not.toThrow();
  });
});

// jsdom has no canvas. These stand in for one just far enough to follow the
// pipeline: every 2D call is accepted and `scale()` is remembered, and a
// canvas encodes to one byte per pixel of width, so the size budget can be
// steered by the canvas size.
describe("canvasBackgrounds", () => {
  const none = { backgroundColor: "rgba(0, 0, 0, 0)", backgroundImage: "none" };
  const grey = { backgroundColor: "rgb(238, 238, 238)", backgroundImage: "none" };

  it("spreads body's background over the canvas when html sets none (example.com, #313)", () => {
    expect(canvasBackgrounds(none, grey)).toEqual(["#fff", "rgb(238, 238, 238)"]);
  });

  it("uses html's own background when it sets one", () => {
    const navy = { backgroundColor: "rgb(0, 0, 128)", backgroundImage: "none" };
    expect(canvasBackgrounds(navy, grey)).toEqual(["#fff", "rgb(0, 0, 128)"]);
  });

  it("keeps body's colour off the canvas when html has only an image", () => {
    const picture = { backgroundColor: "transparent", backgroundImage: "url(bg.png)" };
    expect(canvasBackgrounds(picture, grey)).toEqual(["#fff"]);
  });

  it("falls back to the browser's white canvas when nothing sets a background", () => {
    expect(canvasBackgrounds(none, none)).toEqual(["#fff"]);
    expect(canvasBackgrounds(none, null)).toEqual(["#fff"]);
  });

  it("lays a translucent background over white, as the browser does", () => {
    const tint = { backgroundColor: "rgba(255, 0, 0, 0.5)", backgroundImage: "none" };
    expect(canvasBackgrounds(tint, null)).toEqual(["#fff", "rgba(255, 0, 0, 0.5)"]);
  });
});

describe("captureViewport and bakeMarks", () => {
  const scales: number[][] = [];
  const drawCalls: unknown[][] = [];
  const fills: number[][] = [];
  const makeCtx = (canvas: HTMLCanvasElement) =>
    new Proxy(
      { canvas },
      {
        get: (target, key) => {
          if (key === "canvas") return target.canvas;
          if (key === "scale") return (...args: number[]) => scales.push(args);
          if (key === "drawImage") return (...args: unknown[]) => drawCalls.push(args);
          if (key === "fillRect") return (...args: number[]) => fills.push(args);
          return () => {};
        },
        set: () => true,
      },
    );
  const encoded: number[] = [];
  const dpr = window.devicePixelRatio;

  beforeEach(() => {
    // jsdom has no layout to look an element up in.
    document.elementFromPoint = () => null;
    scales.length = 0;
    drawCalls.length = 0;
    fills.length = 0;
    encoded.length = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      return makeCtx(this) as never;
    });
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
      this: HTMLCanvasElement,
      done: BlobCallback,
    ) {
      encoded.push(this.width);
      done(new Blob([new Uint8Array(this.width)], { type: "image/png" }));
    });
    vi.stubGlobal("createImageBitmap", async () => ({ width: 400, height: 200, close: () => {} }));
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
  });

  afterEach(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.defineProperty(window, "devicePixelRatio", { value: dpr, configurable: true });
  });

  const fakeLoader = () => {
    const domToCanvas = vi.fn(
      async (
        node: Node,
        opts?: { width?: number; height?: number; scale?: number; onCloneEachNode?: (clone: Node) => void },
      ) => {
        // modern-screenshot reports the root's clone last.
        opts?.onCloneEachNode?.(node.cloneNode(false));
        const canvas = document.createElement("canvas");
        const scale = opts?.scale ?? 1;
        canvas.width = Math.floor((opts?.width ?? window.innerWidth) * scale);
        canvas.height = Math.floor((opts?.height ?? window.innerHeight) * scale);
        return canvas;
      },
    );
    const loader: CaptureLoader = {
      recorder: () => Promise.reject(new Error("not here")),
      rasteriser: async () => ({ domToCanvas: domToCanvas as never }),
    };
    return { loader, domToCanvas };
  };

  it("renders the viewport through the loader it is given, at the display's density", async () => {
    const { loader, domToCanvas } = fakeLoader();
    const shot = await captureViewport({ loader });
    expect(domToCanvas).toHaveBeenCalledWith(
      document.documentElement,
      expect.objectContaining({
        width: window.innerWidth,
        height: window.innerHeight,
        scale: 2,
        timeout: 6000,
        onCreateForeignObjectSvg: expect.any(Function),
      }),
    );
    expect(shot.size).toBe(window.innerWidth * 2);
  });

  describe("with images still loading", () => {
    const pendingImage = () => {
      const img = document.createElement("img");
      Object.defineProperty(img, "complete", { value: false, configurable: true });
      document.body.append(img);
      return img;
    };
    /** Reports `shown` as on screen, and any other image as not. */
    const showOnly = (...shown: Element[]) =>
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          private readonly targets: Element[] = [];
          private readonly done: (entries: unknown[]) => void;
          constructor(done: (entries: unknown[]) => void, options?: { root?: unknown }) {
            // Without it, a page in a frame is judged by what the page around it shows.
            expect(options?.root).toBe(document);
            this.done = done;
          }
          observe(target: Element) {
            if (this.targets.push(target) > 1) return;
            queueMicrotask(() =>
              this.done(this.targets.map((t) => ({ target: t, isIntersecting: shown.includes(t) }))),
            );
          }
          disconnect() {}
        },
      );
    /** Settles once something waits for `event` on `el`, however busy the machine is. */
    const listenedTo = (el: Element, event: string) =>
      new Promise<void>((resolve) => {
        const listen = el.addEventListener.bind(el);
        el.addEventListener = (type: string, ...rest: [never, never]) => {
          listen(type, ...rest);
          if (type === event) resolve();
        };
      });
    const contextLoader = () => {
      const { loader, domToCanvas } = fakeLoader();
      const createContext = vi.fn(async (node: Node, opts: object) => ({ node, ...opts }));
      const draw = vi.fn(async (context: { node: Node; timeout: number }) =>
        domToCanvas(context.node, context as never),
      );
      loader.rasteriser = async () => ({ domToCanvas: draw as never, createContext: createContext as never });
      return { loader, createContext, draw };
    };

    afterEach(() => {
      document.body.innerHTML = "";
    });

    it("does not wait for one that is not on screen", async () => {
      pendingImage();
      showOnly();
      const { loader, createContext, draw } = contextLoader();
      await captureViewport({ loader });
      // The library's own wait, for every image on the page, is cut short, and
      // what it fetches to draw the shot still gets the whole timeout.
      expect(createContext).toHaveBeenCalledWith(
        document.documentElement,
        expect.objectContaining({
          timeout: 1,
          autoDestruct: true,
          // what sizes the shot and masks it has to come along
          width: window.innerWidth,
          height: window.innerHeight,
          scale: 2,
          filter: expect.any(Function),
          onCloneEachNode: expect.any(Function),
        }),
      );
      expect(draw).toHaveBeenCalledWith(expect.objectContaining({ timeout: 6000 }));
    });

    it.each(["load", "error"])("waits for one on screen until its %s event", async (event) => {
      pendingImage();
      const img = pendingImage();
      showOnly(img);
      const { loader, createContext } = contextLoader();
      const waiting = listenedTo(img, event);
      const shot = captureViewport({ loader });
      await waiting;
      expect(createContext).not.toHaveBeenCalled();
      img.dispatchEvent(new Event(event));
      await shot;
      expect(createContext).toHaveBeenCalledOnce();
    });

    it("does not fetch one that is not on screen, and still draws one that is from the same address", async () => {
      const logo = "https://acme.test/logo.png";
      const hidden = pendingImage();
      hidden.src = logo;
      // out of reach of `document.images`
      const shadow = document.body.appendChild(document.createElement("div")).attachShadow({ mode: "open" });
      const shown = shadow.appendChild(document.createElement("img"));
      shown.src = logo;
      showOnly();
      const { loader, createContext } = contextLoader();
      await captureViewport({ loader });
      const { filter, onCloneEachNode } = createContext.mock.calls[0]![1] as {
        filter: (node: Node) => boolean;
        onCloneEachNode: (clone: Node) => void;
      };
      // As modern-screenshot does: `filter`, then the clone.
      const drawn = (img: HTMLImageElement) => {
        expect(filter(img)).toBe(true);
        const clone = img.cloneNode(false) as HTMLImageElement;
        onCloneEachNode(clone);
        return clone.src;
      };
      expect(drawn(hidden)).toMatch(/^data:image\/gif/);
      expect(drawn(shown)).toBe(logo);
      expect(hidden.src).toBe(logo);
      // A canvas is cloned as an image, after an image it falls back to.
      filter(hidden);
      onCloneEachNode(hidden.cloneNode(false));
      const canvas = document.createElement("img");
      canvas.src = "data:image/png;base64,canvas";
      onCloneEachNode(canvas);
      expect(canvas.src).toBe("data:image/png;base64,canvas");
    });

    it("waits for the poster of a video on screen that has nothing to play", async () => {
      const poster = document.createElement("img");
      vi.stubGlobal("Image", function () {
        return poster;
      });
      const video = document.body.appendChild(document.createElement("video"));
      video.poster = "https://acme.test/poster.png";
      showOnly(video);
      const { loader, createContext } = contextLoader();
      const waiting = listenedTo(poster, "load");
      const shot = captureViewport({ loader });
      await waiting;
      expect(poster.src).toBe("https://acme.test/poster.png");
      expect(createContext).not.toHaveBeenCalled();
      poster.dispatchEvent(new Event("load"));
      await shot;
      expect(createContext).toHaveBeenCalledOnce();
    });

    it("waits for a video on screen until it has a frame to show", async () => {
      const video = document.body.appendChild(document.createElement("video"));
      Object.defineProperty(video, "networkState", { value: HTMLMediaElement.NETWORK_LOADING });
      Object.defineProperty(video, "currentSrc", { value: "https://acme.test/tour.mp4" });
      showOnly(video);
      const { loader, createContext } = contextLoader();
      const waiting = listenedTo(video, "loadeddata");
      const shot = captureViewport({ loader });
      await waiting;
      expect(createContext).not.toHaveBeenCalled();
      video.dispatchEvent(new Event("loadeddata"));
      await shot;
      expect(createContext).toHaveBeenCalledOnce();
    });

    it("still draws where the observer refuses the page as its root", async () => {
      pendingImage();
      vi.stubGlobal(
        "IntersectionObserver",
        vi.fn(() => {
          throw new TypeError("root is not an Element");
        }),
      );
      const { loader, createContext } = contextLoader();
      await captureViewport({ loader });
      expect(createContext).toHaveBeenCalledOnce();
    });

    it("still draws where there is no IntersectionObserver", async () => {
      pendingImage();
      vi.stubGlobal("IntersectionObserver", undefined);
      const { loader, createContext } = contextLoader();
      await captureViewport({ loader });
      expect(createContext).toHaveBeenCalledOnce();
    });

    it("gives up on one on screen after the asset timeout", async () => {
      showOnly(pendingImage());
      const { loader, createContext } = contextLoader();
      await captureViewport({ loader, assetTimeoutMs: 30 });
      expect(createContext).toHaveBeenCalledOnce();
    });
  });

  describe("with a video on the page", () => {
    /** Reads the video as modern-screenshot does: right after `filter` lets it through. */
    const drawnAs = async (video: HTMLVideoElement, fail = false) => {
      const { loader, domToCanvas } = fakeLoader();
      let read: { currentSrc: string; poster: string } | undefined;
      loader.rasteriser = async () => ({
        domToCanvas: (async (node: Node, opts: { filter: (n: Node) => boolean }) => {
          if (opts.filter(video)) read = { currentSrc: video.currentSrc, poster: video.poster };
          if (fail) throw new Error("no shot");
          return domToCanvas(node, opts as never);
        }) as never,
      });
      const shot = captureViewport({ loader });
      await (fail ? expect(shot).rejects.toThrow("no shot") : shot);
      expect(Object.getOwnPropertyDescriptor(video, "currentSrc")).toBeUndefined();
      expect(Object.getOwnPropertyDescriptor(video, "poster")).toBeUndefined();
      return read;
    };
    const video = (props: Record<string, unknown>) => {
      const el = document.body.appendChild(document.createElement("video"));
      el.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100);
      for (const [name, value] of Object.entries(props)) {
        Object.defineProperty(el, name, { value, configurable: true });
      }
      return el;
    };
    const PLAYING = { readyState: 4, videoWidth: 400, videoHeight: 200, offsetWidth: 200, offsetHeight: 100 };

    afterEach(() => {
      document.body.innerHTML = "";
    });

    it("draws one that has not loaded as its poster, or as nothing, instead of loading it again", async () => {
      const bare = await drawnAs(video({}));
      expect(bare).toEqual({ currentSrc: "", poster: expect.stringMatching(/^data:image\/gif/) });
      const withPoster = video({});
      withPoster.setAttribute("poster", "https://acme.test/poster.png");
      expect(await drawnAs(withPoster)).toEqual({ currentSrc: "", poster: "https://acme.test/poster.png" });
      expect(withPoster.poster).toBe("https://acme.test/poster.png");
    });

    it("draws one that is playing as the frame it shows", async () => {
      vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,frame");
      expect(await drawnAs(video(PLAYING))).toEqual({ currentSrc: "", poster: "data:image/png;base64,frame" });
    });

    it("leaves one whose pixels it may not read to the library", async () => {
      vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => {
        throw new DOMException("tainted", "SecurityError");
      });
      const other = video(PLAYING);
      other.setAttribute("poster", "https://acme.test/poster.png");
      expect((await drawnAs(other))?.poster).toBe("https://acme.test/poster.png");
    });

    it("lets the page set a video's poster as soon as it is cloned, before the shot is done", async () => {
      const el = video({});
      const { loader, domToCanvas } = fakeLoader();
      loader.rasteriser = async () => ({
        domToCanvas: (async (
          node: Node,
          opts: { filter: (n: Node) => boolean; onCloneEachNode: (clone: Node) => void },
        ) => {
          opts.filter(el);
          opts.onCloneEachNode(document.createElement("img"));
          el.poster = "https://acme.test/next.png";
          return domToCanvas(node, opts as never);
        }) as never,
      });
      await captureViewport({ loader });
      expect(el.getAttribute("poster")).toBe("https://acme.test/next.png");
    });

    it("puts the video back as it was when the shot fails", async () => {
      expect(await drawnAs(video({}), true)).toBeDefined();
    });
  });

  it("scales from viewport area rather than full document area and sets SVG viewBox to scroll offset", async () => {
    const origScrollX = window.scrollX;
    const origScrollY = window.scrollY;
    Object.defineProperty(window, "scrollX", { value: 40, configurable: true });
    Object.defineProperty(window, "scrollY", { value: 2400, configurable: true });
    vi.spyOn(document.documentElement, "getBoundingClientRect").mockReturnValue({
      left: -40,
      top: -2400,
      width: 1440,
      height: 20000,
      right: 1400,
      bottom: 17600,
    } as DOMRect);

    try {
      const { loader, domToCanvas } = fakeLoader();
      await captureViewport({ loader });
      const opts = domToCanvas.mock.calls[0]?.[1] as {
        width?: number;
        height?: number;
        scale?: number;
        onCreateForeignObjectSvg?: (svg: SVGSVGElement) => void;
      };
      // A 1440x20000 document would have scaled down to 1x under document-area
      // capping, but viewport area stays at full 2x Retina density.
      expect(opts.width).toBe(window.innerWidth);
      expect(opts.height).toBe(window.innerHeight);
      expect(opts.scale).toBe(2);

      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      const fo = document.createElementNS("http://www.w3.org/2000/svg", "foreignObject");
      const clonedRoot = document.createElement("html");
      fo.append(clonedRoot);
      svg.append(fo);
      opts.onCreateForeignObjectSvg?.(svg);

      expect(svg.getAttribute("viewBox")).toBe(`40 2400 ${window.innerWidth} ${window.innerHeight}`);
      expect(Number(fo.getAttribute("width"))).toBeGreaterThanOrEqual(1440);
      expect(Number(fo.getAttribute("height"))).toBeGreaterThanOrEqual(20000);
      expect(clonedRoot.style.width).toBe("1440px");
      expect(clonedRoot.style.height).toBe("20000px");
    } finally {
      Object.defineProperty(window, "scrollX", { value: origScrollX, configurable: true });
      Object.defineProperty(window, "scrollY", { value: origScrollY, configurable: true });
    }
  });

  it("starts the viewBox where <html>'s box is on screen, so a margin on <html> doesn't shift the shot", async () => {
    // e.g. WordPress's admin bar: html { margin-top: 32px }. modern-screenshot
    // drops the root's margins, so the clone starts at the root's border box.
    vi.spyOn(document.documentElement, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 32,
      width: 1024,
      height: 3000,
      right: 1024,
      bottom: 3032,
    } as DOMRect);
    const { loader, domToCanvas } = fakeLoader();
    await captureViewport({ loader });
    const opts = domToCanvas.mock.calls[0]?.[1] as { onCreateForeignObjectSvg?: (svg: SVGSVGElement) => void };
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.append(document.createElementNS("http://www.w3.org/2000/svg", "foreignObject"));
    opts.onCreateForeignObjectSvg?.(svg);
    expect(svg.getAttribute("viewBox")).toBe(`0 -32 ${window.innerWidth} ${window.innerHeight}`);
  });

  it("hides private content in the clone too, and gives up on the shot when that can't be done", async () => {
    const field = document.createElement("input");
    document.body.appendChild(field);
    try {
      // A rasteriser that clones the field but never reports its clone: the
      // masking can't be confirmed, so no screenshot comes back.
      const domToCanvas = vi.fn(
        async (node: Node, opts: { filter: (n: Node) => boolean; onCloneEachNode?: (c: Node) => void }) => {
          opts.filter(field);
          opts.onCloneEachNode?.(node.cloneNode(false));
          return document.createElement("canvas");
        },
      );
      const loader: CaptureLoader = {
        recorder: () => Promise.reject(new Error("not here")),
        rasteriser: async () => ({ domToCanvas: domToCanvas as never }),
      };
      await expect(captureViewport({ loader, privacy: { maskScreenshots: true } })).rejects.toThrow("privacy masking");
      // Without masking there is nothing to confirm.
      await expect(captureViewport({ loader })).resolves.toBeInstanceOf(Blob);
    } finally {
      field.remove();
    }
  });

  it("fills the whole viewport with the page's background behind the rendered page without an extra crop canvas", async () => {
    const calls: string[] = [];
    const recording = new Proxy(
      {},
      {
        get: (_, key) =>
          key === "fillRect" || key === "drawImage"
            ? (...args: unknown[]) => calls.push(`${key} ${args.slice(-2).join("x")}`)
            : () => {},
        set: (_, key, value) => {
          if (key === "fillStyle") calls.push(`fill ${String(value)}`);
          if (key === "globalCompositeOperation") calls.push(`op ${String(value)}`);
          return true;
        },
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(recording as never);
    document.body.style.backgroundColor = "rgb(238, 238, 238)";
    try {
      await captureViewport({ loader: fakeLoader().loader });
    } finally {
      document.body.style.backgroundColor = "";
    }
    const size = `${window.innerWidth * 2}x${window.innerHeight * 2}`;
    expect(calls).toEqual([
      "op destination-over",
      "fill rgb(238, 238, 238)",
      `fillRect ${size}`,
      "fill #fff",
      `fillRect ${size}`,
    ]);
  });

  it("follows a host's screenshot tuning", async () => {
    const { loader, domToCanvas } = fakeLoader();
    const shot = await captureViewport({ loader, maxScale: 1, assetTimeoutMs: 1500 });
    expect(domToCanvas).toHaveBeenCalledWith(
      document.documentElement,
      expect.objectContaining({ scale: 1, timeout: 1500 }),
    );
    expect(shot.size).toBe(window.innerWidth);
  });

  it("redoes a shot over the host's budget at 1x", async () => {
    const { loader } = fakeLoader();
    const shot = await captureViewport({ loader, maxBytes: 100 });
    expect(encoded).toEqual([window.innerWidth * 2, window.innerWidth]);
    expect(shot.size).toBe(window.innerWidth);
  });

  it("takes the pixels from a host's source, and leaves the DOM alone", async () => {
    const { loader, domToCanvas } = fakeLoader();
    const exclude = document.createElement("div");
    const source = vi.fn(async () => new Blob(["tab"], { type: "image/png" }));
    const shot = await captureViewport({ loader, source, exclude });
    expect(source).toHaveBeenCalledWith({ exclude });
    expect(domToCanvas).not.toHaveBeenCalled();
    // the source's image as it came: 400 wide, from the stubbed bitmap
    expect(encoded).toEqual([400]);
    expect(shot.size).toBe(400);
  });

  it("paints privacy covers onto a source's image at its own scale", async () => {
    const field = document.createElement("input");
    document.body.appendChild(field);
    vi.spyOn(field, "getBoundingClientRect").mockReturnValue({
      left: 10,
      top: 20,
      width: 30,
      height: 40,
      right: 40,
      bottom: 60,
      x: 10,
      y: 20,
    } as DOMRect);
    try {
      const { loader } = fakeLoader();
      await captureViewport({
        loader,
        source: async () => new Blob(["tab"]),
        privacy: { maskScreenshots: true },
      });
      const scale = 400 / window.innerWidth;
      expect(fills).toContainEqual(snapped(10, 20, 30, 40, scale));
    } finally {
      field.remove();
    }
  });

  it("covers a private field where it was before the source ran, and after", async () => {
    const field = document.createElement("input");
    document.body.appendChild(field);
    const rect = vi
      .spyOn(field, "getBoundingClientRect")
      .mockReturnValue({ left: 10, top: 20, width: 30, height: 40, right: 40, bottom: 60, x: 10, y: 20 } as DOMRect);
    try {
      const { loader } = fakeLoader();
      await captureViewport({
        loader,
        // the page scrolls while the picture is taken
        source: async () => {
          rect.mockReturnValue({
            left: 10,
            top: 120,
            width: 30,
            height: 40,
            right: 40,
            bottom: 160,
            x: 10,
            y: 120,
          } as DOMRect);
          return new Blob(["tab"]);
        },
        privacy: { maskScreenshots: true },
      });
      const scale = 400 / window.innerWidth;
      expect(fills).toContainEqual(snapped(10, 20, 30, 40, scale));
      expect(fills).toContainEqual(snapped(10, 120, 30, 40, scale));
    } finally {
      field.remove();
    }
  });

  it("draws the page from the DOM when the source fails", async () => {
    const { loader, domToCanvas } = fakeLoader();
    const shot = await captureViewport({
      loader,
      source: () => Promise.reject(new Error("no tab access")),
    });
    expect(domToCanvas).toHaveBeenCalledTimes(1);
    expect(shot.size).toBe(window.innerWidth * 2);
  });

  it("holds a source's image to the size budget too", async () => {
    // a tab shot at 2x
    const width = window.innerWidth * 2;
    vi.stubGlobal("createImageBitmap", async () => ({ width, height: 100, close: () => {} }));
    const { loader } = fakeLoader();
    const shot = await captureViewport({ loader, source: async () => new Blob(["tab"]), maxBytes: 100 });
    expect(encoded).toEqual([width, window.innerWidth]);
    expect(shot.size).toBe(window.innerWidth);
  });

  const box: Mark = { kind: "box", id: "b", color: "#f00", x: 1, y: 2, width: 3, height: 4 };

  it("hands back the image itself when there is nothing to bake", async () => {
    const image = new Blob(["png"]);
    expect(await bakeMarks(image, [])).toBe(image);
  });

  it("scales viewport marks up to the image by default", async () => {
    await bakeMarks(new Blob(["png"]), [box]);
    expect(scales).toEqual([[400 / window.innerWidth, 400 / window.innerWidth]]);
  });

  it("takes marks in the image's own pixels with scale 1", async () => {
    const baked = await bakeMarks(new Blob(["png"]), [box], { scale: 1 });
    expect(scales).toEqual([[1, 1]]);
    expect(baked.size).toBe(400);
  });

  it("redoes a bake over the budget at the marks' 1x", async () => {
    const baked = await bakeMarks(new Blob(["png"]), [box], { scale: 2, maxBytes: 100 });
    expect(encoded).toEqual([400, 200]);
    expect(baked.size).toBe(200);
  });

  it("pixelates blur marks via coarse downsampling and upscaling before encoding", async () => {
    const blurMark: Mark = { kind: "blur", id: "r", color: "#f00", x: 10, y: 20, width: 100, height: 40 };
    const baked = await bakeMarks(new Blob(["png"]), [blurMark], { scale: 2 });
    // 1 initial bitmap draw + 1 downsample draw + 1 nearest-neighbor upscale draw
    expect(drawCalls).toHaveLength(3);
    expect(drawCalls[1]?.slice(1)).toEqual([20, 40, 200, 80, 0, 0, 5, 2]);
    expect(drawCalls[2]?.slice(1)).toEqual([0, 0, 5, 2, 20, 40, 200, 80]);
    expect(baked.size).toBe(400);
  });

  it("crops the output canvas and translates marks and blur regions by the crop offset", async () => {
    const blurMark: Mark = { kind: "blur", id: "r", color: "#f00", x: 60, y: 40, width: 40, height: 20 };
    const baked = await bakeMarks(new Blob(["png"]), [blurMark], {
      scale: 2,
      crop: { x: 50, y: 25, width: 100, height: 50 },
    });
    // Cropped canvas is 100*2 = 200px wide, 50*2 = 100px tall
    expect(encoded).toEqual([200]);
    expect(baked.size).toBe(200);
    // Initial bitmap draw copies from source (100, 50, 200, 100) into (0, 0, 200, 100)
    expect(drawCalls[0]?.slice(1)).toEqual([100, 50, 200, 100, 0, 0, 200, 100]);
    // Blur mark (60, 40) shifted by (-50, -25) -> (10, 15) in CSS px -> (20, 30, 80, 40) in canvas px
    expect(drawCalls[1]?.slice(1)).toEqual([20, 30, 80, 40, 0, 0, 3, 2]);
  });

  it("computes fullPageScale below 1x on very tall pages to stay within MAX_CANVAS_PIXELS", () => {
    const scale = fullPageScale(2, 1440, 20_000);
    expect(scale).toBeLessThan(1);
    expect(Math.floor(1440 * scale) * Math.floor(20_000 * scale)).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
  });

  describe("captureFullPage", () => {
    const VIEW = window.innerHeight;
    let scrollY = 0;
    let height = 2100;
    const restore: (() => void)[] = [];
    const fake = (target: object, name: string, get: () => unknown) => {
      const before = Object.getOwnPropertyDescriptor(target, name);
      Object.defineProperty(target, name, { configurable: true, get });
      restore.push(() => {
        if (before) Object.defineProperty(target, name, before);
        else Reflect.deleteProperty(target, name);
      });
    };
    let scrollTo: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      scrollY = 120;
      // A photo of the viewport, at twice its size.
      vi.stubGlobal("createImageBitmap", async () => ({
        width: window.innerWidth * 2,
        height: VIEW * 2,
        close: () => {},
      }));
      height = 2100;
      fake(document.documentElement, "scrollHeight", () => height);
      fake(window, "scrollY", () => scrollY);
      scrollTo = vi.spyOn(window, "scrollTo").mockImplementation((to: unknown) => {
        scrollY = Math.min((to as ScrollToOptions).top ?? 0, height - VIEW);
      });
    });
    afterEach(() => {
      for (const undo of restore.splice(0)) undo();
      document.body.innerHTML = "";
    });
    const pin = (style: string) => {
      const el = document.createElement("div");
      el.setAttribute("style", style);
      document.body.append(el);
      return el;
    };
    const tile = async () => new Blob(["tile"], { type: "image/png" });

    it("shows a fixed element on the first tile only and a sticky one in its own place, then puts the page back", async () => {
      const header = pin("position: fixed; transform: scale(1);");
      const badge = pin("position: sticky; top: 0px;");
      const seen: [string, string][] = [];
      const calls: { captureId?: string; tileIndex?: number }[] = [];
      const shot = await captureFullPage({
        source: async ({ captureId, tileIndex }) => {
          calls.push({ captureId, tileIndex });
          seen.push([header.style.transform, badge.style.position]);
          return tile();
        },
      });

      expect(shot).toBeInstanceOf(Blob);
      expect(calls.map((c) => c.tileIndex)).toEqual([0, 1, 2]);
      expect(calls[0]?.captureId).toBeTruthy();
      expect(new Set(calls.map((c) => c.captureId)).size).toBe(1);
      const away = "translateY(-100000px)";
      expect(seen).toEqual([
        ["scale(1)", "relative"],
        [away, "relative"],
        [away, "relative"],
      ]);
      expect(header.getAttribute("style")).toBe("position: fixed; transform: scale(1);");
      expect(badge.getAttribute("style")).toBe("position: sticky; top: 0px;");
      expect(document.documentElement.style.length).toBe(0);
      expect(scrollY).toBe(120);
    });

    it("jumps rather than glides, so a page that scrolls smoothly is where the tile expects it", async () => {
      await captureFullPage({ source: tile });
      expect(scrollTo.mock.calls.length).toBeGreaterThan(3);
      for (const [to] of scrollTo.mock.calls) expect(to).toMatchObject({ behavior: "instant" });
    });

    it("leaves a sticky element alone in a scroller of its own", async () => {
      const scroller = pin("overflow-y: auto");
      const heading = document.createElement("div");
      heading.style.position = "sticky";
      scroller.append(heading);
      const seen: string[] = [];
      await captureFullPage({
        source: async () => {
          seen.push(heading.style.position);
          return tile();
        },
      });
      expect(seen).toEqual(["sticky", "sticky", "sticky"]);
    });

    it("follows the page when something above moves it", async () => {
      // Scrolled, a header 100px tall leaves the flow, and all below moves up.
      const row = pin("");
      row.getBoundingClientRect = () => new DOMRect(0, 1000 - (scrollY > 50 ? 100 : 0) - scrollY, 100, 100);
      document.elementFromPoint = () => row;
      const tops: number[] = [];
      await captureFullPage({
        source: async () => {
          tops.push(scrollY);
          return tile();
        },
      });
      expect(tops[1]).toBe((tops[0] ?? 0) + VIEW - 100);
    });

    it("gives the page back as soon as it is aborted, and takes no more tiles", async () => {
      const header = pin("position: fixed;");
      const controller = new AbortController();
      let tiles = 0;
      let onAbort: unknown[] = [];
      const capture = captureFullPage({
        signal: controller.signal,
        source: async () => {
          if (++tiles === 2) {
            controller.abort();
            onAbort = [scrollY, header.getAttribute("style")];
          }
          return tile();
        },
      });
      await expect(capture).rejects.toThrow();
      expect(tiles).toBe(2);
      expect(onAbort).toEqual([120, "position: fixed;"]);
    });

    it("waits for the capture before it to put the page back", async () => {
      const header = pin("position: fixed;");
      const seen: string[] = [];
      const source = (name: string) => async () => {
        seen.push(`${name} ${header.style.transform ? "away" : "shown"}`);
        return tile();
      };
      await Promise.all([captureFullPage({ source: source("a") }), captureFullPage({ source: source("b") })]);
      expect(seen).toEqual(["a shown", "a away", "a away", "b shown", "b away", "b away"]);
      expect(header.getAttribute("style")).toBe("position: fixed;");
    });

    it("puts the page back when a tile can't be taken", async () => {
      const header = pin("position: fixed;");
      const loader: CaptureLoader = {
        recorder: () => Promise.reject(new Error("not here")),
        rasteriser: () => Promise.reject(new Error("offline")),
      };
      await expect(captureFullPage({ loader })).rejects.toThrow("offline");
      expect(header.getAttribute("style")).toBe("position: fixed;");
      expect(scrollY).toBe(120);
    });

    it("batches all getComputedStyle reads before any inline style writes within an unpin pass", async () => {
      const stickyA = pin("position: sticky; top: 0px;");
      const filler = pin("position: relative;");
      const stickyB = pin("position: sticky; top: 10px;");
      const fixedA = pin("position: fixed; top: 0px;");
      const trackedStyles = new Set<CSSStyleDeclaration>([stickyA.style, filler.style, stickyB.style, fixedA.style]);

      const phases: ("read" | "write")[][] = [[]];
      const origGetComputedStyle = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
        phases.at(-1)?.push("read");
        return origGetComputedStyle(el, pseudo);
      });
      const origSetProperty = CSSStyleDeclaration.prototype.setProperty;
      vi.spyOn(CSSStyleDeclaration.prototype, "setProperty").mockImplementation(function (
        this: CSSStyleDeclaration,
        name: string,
        value: string | null,
        priority?: string,
      ) {
        if (trackedStyles.has(this)) phases.at(-1)?.push("write");
        return origSetProperty.call(this, name, value, priority);
      });

      await captureFullPage({
        source: async ({ tileIndex }) => {
          // Insert a new sticky + fixed subtree between tile 1 and tile 2 to verify incremental pass batching too.
          if (tileIndex === 1) {
            const late = document.createElement("div");
            const lateSticky = document.createElement("div");
            lateSticky.style.position = "sticky";
            const lateFixed = document.createElement("div");
            lateFixed.style.position = "fixed";
            late.append(lateSticky, lateFixed);
            trackedStyles.add(lateSticky.style);
            trackedStyles.add(lateFixed.style);
            document.body.append(late);
          }
          phases.push([]);
          return tile();
        },
      });

      // Tile 0 pass: reads must all complete before the first inline write.
      const tile0 = phases[0] ?? [];
      expect(tile0.indexOf("write")).toBeGreaterThan(-1);
      expect(tile0.lastIndexOf("read")).toBeLessThan(tile0.indexOf("write"));

      // Tile 1 pass: deferredFixed unpinned with zero getComputedStyle reads.
      const tile1 = phases[1] ?? [];
      expect(tile1).not.toContain("read");
      expect(tile1).toContain("write");

      // Tile 2 pass (incremental dirty subtree): all reads before any write.
      const tile2 = phases[2] ?? [];
      expect(tile2.indexOf("write")).toBeGreaterThan(-1);
      expect(tile2.lastIndexOf("read")).toBeLessThan(tile2.indexOf("write"));
    });

    it("scans the full DOM once on tile 0 and memoizes ancestor scroller lookups across sibling sticky elements", async () => {
      const header = pin("position: fixed;");
      const sharedWrapper = pin("");
      const sharedInner = document.createElement("div");
      sharedWrapper.append(sharedInner);
      for (let i = 0; i < 12; i++) {
        const s = document.createElement("div");
        s.style.position = "sticky";
        sharedInner.append(s);
      }
      const scroller = pin("overflow-y: auto;");
      const scrollerInner = document.createElement("div");
      scroller.append(scrollerInner);
      for (let i = 0; i < 12; i++) {
        const s = document.createElement("div");
        s.style.position = "sticky";
        scrollerInner.append(s);
      }
      for (let i = 0; i < 150; i++) pin("");

      const totalBodyElements = document.body.querySelectorAll("*").length;
      let totalReads = 0;
      let sharedInnerReads = 0;
      const origGetComputedStyle = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
        totalReads += 1;
        if (el === sharedInner) sharedInnerReads += 1;
        return origGetComputedStyle(el, pseudo);
      });

      await captureFullPage({ source: tile });

      // Single full scan (~totalBodyElements) + a handful of memoized ancestor lookups,
      // never N * (tiles * 2).
      expect(totalReads).toBeLessThan(totalBodyElements + 15);
      // sharedInner is read once during the tree walk and once by inOwnScroller (memoized for the other 11 siblings).
      expect(sharedInnerReads).toBeLessThanOrEqual(2);
      expect(header.getAttribute("style")).toBe("position: fixed;");
    });

    it("unpins elements dynamically pinned via DOM insertion, element attribute change, or body class toggle, then restores them", async () => {
      const styleTag = document.createElement("style");
      styleTag.textContent = `
        .attr-pinned { position: fixed; }
        body.scrolled .body-pinned { position: fixed; }
      `;
      document.head.append(styleTag);

      const attrTarget = pin("");
      const bodyTarget = pin("");
      bodyTarget.className = "body-pinned";
      const inserted: { el: HTMLDivElement | null } = { el: null };
      const seen: { tileIndex?: number; attr: string; body: string; inserted: string }[] = [];

      scrollTo.mockImplementation((to: unknown) => {
        const nextY = Math.min((to as ScrollToOptions).top ?? 0, height - VIEW);
        scrollY = nextY;
        // Tile 1: incremental mutations only (DOM insertion + element attribute change, no body mutation).
        if (nextY > 0 && !inserted.el) {
          const wrap = document.createElement("div");
          const banner = document.createElement("div");
          banner.style.position = "fixed";
          wrap.append(banner);
          document.body.append(wrap);
          inserted.el = banner;
          attrTarget.classList.add("attr-pinned");
        }
        // Tile 2: root attribute mutation on document.body triggers full-scan fallback.
        if (nextY > VIEW) {
          document.body.classList.add("scrolled");
        }
      });

      try {
        await captureFullPage({
          source: async ({ tileIndex }) => {
            seen.push({
              tileIndex,
              attr: attrTarget.style.transform,
              body: bodyTarget.style.transform,
              inserted: inserted.el?.style.transform ?? "",
            });
            return tile();
          },
        });

        const away = "translateY(-100000px)";
        expect(seen[0]).toEqual({ tileIndex: 0, attr: "", body: "", inserted: "" });
        expect(seen[1]).toEqual({ tileIndex: 1, attr: away, body: "", inserted: away });
        expect(seen[2]).toEqual({ tileIndex: 2, attr: away, body: away, inserted: away });
        expect(attrTarget.style.transform).toBe("");
        expect(bodyTarget.style.transform).toBe("");
        expect(inserted.el?.style.transform).toBe("");
      } finally {
        document.body.classList.remove("scrolled");
        styleTag.remove();
      }
    });

    it("unpins fixed elements in open shadow roots while skipping excluded subtrees", async () => {
      const pageHost = pin("");
      const pageShadow = pageHost.attachShadow({ mode: "open" });
      const shadowFixed = document.createElement("div");
      shadowFixed.style.position = "fixed";
      pageShadow.append(shadowFixed);

      const excludedHost = pin("");
      const excludedShadow = excludedHost.attachShadow({ mode: "open" });
      const excludedFixed = document.createElement("div");
      excludedFixed.style.position = "fixed";
      excludedShadow.append(excludedFixed);

      const lateShadow: { el: HTMLDivElement | null } = { el: null };
      const seen: [string, string, string][] = [];

      await captureFullPage({
        exclude: excludedHost,
        source: async ({ tileIndex }) => {
          seen.push([shadowFixed.style.transform, lateShadow.el?.style.transform ?? "", excludedFixed.style.transform]);
          if (tileIndex === 0) {
            const el = document.createElement("div");
            el.style.position = "fixed";
            pageShadow.append(el);
            lateShadow.el = el;
          }
          return tile();
        },
      });

      const away = "translateY(-100000px)";
      expect(seen).toEqual([
        ["", "", ""],
        [away, away, ""],
        [away, away, ""],
      ]);
      expect(shadowFixed.style.transform).toBe("");
      expect(lateShadow.el?.style.transform).toBe("");
      expect(excludedFixed.style.transform).toBe("");
    });

    it("disconnects all MutationObservers on normal completion, error, and AbortSignal cancellation", async () => {
      const activeObservers = new Set<MutationObserver>();
      const origObserve = MutationObserver.prototype.observe;
      const origDisconnect = MutationObserver.prototype.disconnect;
      vi.spyOn(MutationObserver.prototype, "observe").mockImplementation(function (
        this: MutationObserver,
        target: Node,
        options?: MutationObserverInit,
      ) {
        activeObservers.add(this);
        return origObserve.call(this, target, options);
      });
      vi.spyOn(MutationObserver.prototype, "disconnect").mockImplementation(function (this: MutationObserver) {
        activeObservers.delete(this);
        return origDisconnect.call(this);
      });

      const host = pin("");
      const shadow = host.attachShadow({ mode: "open" });
      shadow.append(document.createElement("div"));

      // 1. Normal completion (observes documentElement + shadowRoot)
      let peakDuringCapture = 0;
      await captureFullPage({
        source: async () => {
          peakDuringCapture = Math.max(peakDuringCapture, activeObservers.size);
          return tile();
        },
      });
      expect(peakDuringCapture).toBeGreaterThanOrEqual(2);
      expect(activeObservers.size).toBe(0);

      // 2. Error during tile capture
      const failingLoader: CaptureLoader = {
        recorder: () => Promise.reject(new Error("no recorder")),
        rasteriser: () => Promise.reject(new Error("boom")),
      };
      await expect(captureFullPage({ loader: failingLoader })).rejects.toThrow("boom");
      expect(activeObservers.size).toBe(0);

      // 3. AbortSignal cancellation
      const controller = new AbortController();
      let count = 0;
      await expect(
        captureFullPage({
          signal: controller.signal,
          source: async () => {
            if (++count === 1) controller.abort();
            return tile();
          },
        }),
      ).rejects.toThrow();
      expect(activeObservers.size).toBe(0);
    });
  });

  it("refuses to bake a crop that is not on the screenshot", async () => {
    await expect(
      bakeMarks(new Blob(["png"]), [], { scale: 1, crop: { x: 5000, y: 0, width: 100, height: 50 } }),
    ).rejects.toThrow("outside the screenshot");
  });

  it("caps infinite-scroll full-page captures at maxTiles and restores scroll even if capture throws", async () => {
    const origScrollHeight = Object.getOwnPropertyDescriptor(document.documentElement, "scrollHeight");
    const origScrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
    let currentScrollY = 50;
    let docHeight = 50_000;

    const sticky = document.createElement("nav");
    sticky.style.position = "fixed";
    document.body.appendChild(sticky);

    Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => docHeight });
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => currentScrollY });
    vi.spyOn(window, "scrollTo").mockImplementation((to: unknown) => {
      currentScrollY = (to as ScrollToOptions).top ?? 0;
      // Simulate infinite scroll growing the page on every scroll
      docHeight += 2000;
    });

    try {
      const { loader } = fakeLoader();
      let tiles = 0;
      await captureFullPage({
        loader,
        maxTiles: 3,
        source: async () => {
          tiles += 1;
          return new Blob(["tile"], { type: "image/png" });
        },
      });
      expect(tiles).toBe(3);
      expect(sticky.style.transform).toBe("");
      expect(currentScrollY).toBe(50);
    } finally {
      sticky.remove();
      if (origScrollHeight) Object.defineProperty(document.documentElement, "scrollHeight", origScrollHeight);
      if (origScrollY) Object.defineProperty(window, "scrollY", origScrollY);
    }
  });
});
