import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaptureLoader } from "./loader.ts";
import type { Mark } from "./marks.ts";
import {
  bakeMarks,
  canvasBackgrounds,
  captureScale,
  captureViewport,
  keepForViewport,
  overBudget,
  pickScreenshot,
  SCREENSHOT_BUDGET_BYTES,
  unreadableSheetImports,
  viewportFilter,
  withReadableFonts,
} from "./capture.ts";

const VW = 1000;
const VH = 800;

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
    await expect(
      withReadableFonts(() => Promise.reject(new Error("capture failed")), [crossOrigin]),
    ).rejects.toThrow("capture failed");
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

  it("never calls getComputedStyle and preserves document.head stylesheets", () => {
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
    const aboveChild = document.createElement("p");
    above.append(aboveChild);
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
      // Above-viewport sibling stays as an empty shell to preserve scroll offset,
      // while its descendants are dropped.
      expect(filter(above)).toBe(true);
      expect(filter(aboveChild)).toBe(false);
    } finally {
      vi.restoreAllMocks();
      above.remove();
      wrapper.remove();
    }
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
    scales.length = 0;
    drawCalls.length = 0;
    fills.length = 0;
    encoded.length = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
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
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.defineProperty(window, "devicePixelRatio", { value: dpr, configurable: true });
  });

  const fakeLoader = () => {
    const domToCanvas = vi.fn(
      async (_node: Node, opts?: { width?: number; height?: number; scale?: number }) => {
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

  it("scales from viewport area rather than full document area and sets SVG viewBox to scroll offset", async () => {
    const origScrollX = window.scrollX;
    const origScrollY = window.scrollY;
    Object.defineProperty(window, "scrollX", { value: 40, configurable: true });
    Object.defineProperty(window, "scrollY", { value: 2400, configurable: true });
    vi.spyOn(document.documentElement, "getBoundingClientRect").mockReturnValue(
      { left: 0, top: -2400, width: 1440, height: 20000, right: 1440, bottom: 17600 } as DOMRect,
    );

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

      expect(svg.getAttribute("viewBox")).toBe(
        `40 2400 ${window.innerWidth} ${window.innerHeight}`,
      );
      expect(Number(fo.getAttribute("width"))).toBeGreaterThanOrEqual(1440);
      expect(Number(fo.getAttribute("height"))).toBeGreaterThanOrEqual(20000);
      expect(clonedRoot.style.width).toBe("1440px");
      expect(clonedRoot.style.height).toBe("20000px");
    } finally {
      Object.defineProperty(window, "scrollX", { value: origScrollX, configurable: true });
      Object.defineProperty(window, "scrollY", { value: origScrollY, configurable: true });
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
    vi.spyOn(field, "getBoundingClientRect").mockReturnValue(
      { left: 10, top: 20, width: 30, height: 40, right: 40, bottom: 60, x: 10, y: 20 } as DOMRect,
    );
    try {
      const { loader } = fakeLoader();
      await captureViewport({
        loader,
        source: async () => new Blob(["tab"]),
        privacy: { maskScreenshots: true },
      });
      const scale = 400 / window.innerWidth;
      expect(fills).toContainEqual([10 * scale, 20 * scale, 30 * scale, 40 * scale]);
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
          rect.mockReturnValue({ left: 10, top: 120, width: 30, height: 40, right: 40, bottom: 160, x: 10, y: 120 } as DOMRect);
          return new Blob(["tab"]);
        },
        privacy: { maskScreenshots: true },
      });
      const scale = 400 / window.innerWidth;
      expect(fills).toContainEqual([10 * scale, 20 * scale, 30 * scale, 40 * scale]);
      expect(fills).toContainEqual([10 * scale, 120 * scale, 30 * scale, 40 * scale]);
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
});
