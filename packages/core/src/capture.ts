import { defaultCaptureLoader, type CaptureLoader } from "./loader.ts";
import { paintMarks, pixelateRegion, type Mark } from "./marks.ts";
import { paintCovers, screenshotCovers, type PrivacyOptions } from "./privacy.ts";

/** Never rendered, so never worth cloning or serialising - big inline <script>
 *  blobs and unmounted <template> markup are pure capture cost. <style> stays:
 *  the clone still needs its rules. */
const INVISIBLE = new Set(["SCRIPT", "NOSCRIPT", "TEMPLATE"]);

/** A stalled asset must not hold the report hostage - well under the 30s default. */
const ASSET_TIMEOUT_MS = 6000;

const MAX_SCALE = 2;

/** The whole document is rasterised before the viewport crop; keep that canvas
 *  under the smallest browser limit (Safari's 16.7M pixels). */
const MAX_CANVAS_PIXELS = 16_777_216;

/** `@tellfix/server`'s default screenshot cap. */
export const SCREENSHOT_BUDGET_BYTES = 5 * 1024 * 1024;

/** How a screenshot is rendered and encoded. Every field is optional and
 *  defaults to what the widget uses. */
export interface ScreenshotOptions {
  /** The highest pixel density to render at. The display's own ratio is used
   *  up to this, and never less than 1x. Default 2. */
  maxScale?: number;
  /** How long to wait for one image, font or stylesheet before rendering
   *  without it. Default 6000 ms. */
  assetTimeoutMs?: number;
  /** A shot that encodes larger than this is redone at 1x. Default 5 MB,
   *  `@tellfix/server`'s default cap. */
  maxBytes?: number;
  /** Where the pixels come from, in place of drawing the page from its DOM.
   *  A browser extension passes one that asks the browser for the visible
   *  tab, which shows what a DOM render can't: cross-origin images, canvases
   *  and video. It must resolve with an image of the viewport as it is on
   *  screen now. Privacy covers and the size budget still apply. If it
   *  rejects, the shot is drawn from the DOM as usual. */
  source?: ScreenshotSource;
}

/** What a `ScreenshotSource` is told about the capture it is asked for. */
export interface ScreenshotSourceContext {
  /** The UI's own host element. A source that photographs the screen should
   *  hide it while it does, as a DOM render leaves it out of the clone. */
  exclude?: HTMLElement;
}

/** An image of the visible viewport, from somewhere other than the DOM. */
export type ScreenshotSource = (context: ScreenshotSourceContext) => Promise<Blob>;

export function captureScale(
  devicePixelRatio: number,
  documentPixels: number,
  maxScale = MAX_SCALE,
): number {
  if (!Number.isFinite(devicePixelRatio)) return 1;
  const fit = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(documentPixels, 1));
  return Math.max(1, Math.min(devicePixelRatio, maxScale, fit));
}

export function overBudget(
  bytes: number,
  pixelWidth: number,
  cssWidth: number,
  maxBytes = SCREENSHOT_BUDGET_BYTES,
): boolean {
  return bytes > maxBytes && pixelWidth > cssWidth;
}

/**
 * A `filter` that drops everything outside the viewport.
 *
 * Off-screen elements cannot affect a viewport render, so skipping them in the
 * clone avoids CPU-bound cloning and per-node style resolution.
 *
 * We walk rendered elements once with `TreeWalker`, skipping `exclude`,
 * `document.head` (kept whole for stylesheets), and `INVISIBLE` subtrees. Any
 * element whose box intersects the viewport records itself and its ancestors
 * in `keepWhole`, so visible descendants (including `fixed`, `sticky`, and
 * `absolute` elements) keep their ancestor chain without calling
 * `getComputedStyle` on the document or retaining off-screen positioned
 * subtrees. Zero-size wrappers are tracked separately so they stay if their
 * parent is kept (for `overflow: visible` text) without pulling in off-screen
 * ancestors.
 *
 * `exclude` (the UI's own host) is dropped from the clone outright, which is
 * what keeps its chrome out of the shot - the live page never has to hide it.
 */
export function viewportFilter(exclude?: HTMLElement): (node: Node) => boolean {
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const keepWhole = new Set<Element>([document.documentElement]);
  const zeroSize = new Set<Element>();
  const boxes = new Map<Element, DOMRect>();

  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (node === exclude) return NodeFilter.FILTER_REJECT;
      if (node === document.head) return NodeFilter.FILTER_REJECT;
      if (INVISIBLE.has((node as Element).tagName)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node as Element;
    const r = el.getBoundingClientRect();
    boxes.set(el, r);
    if (r.width === 0 && r.height === 0) {
      zeroSize.add(el);
      continue;
    }
    if (!keepForViewport(r, vw, vh)) continue;
    for (let p: Element | null = el; p && !keepWhole.has(p); p = p.parentElement) {
      keepWhole.add(p);
    }
  }

  // Keep off-screen siblings above or left of the viewport as empty shells so
  // modern-screenshot copies their computed box size and visible siblings stay
  // at their scrolled coordinates inside the SVG viewBox.
  const keepShell = new Set<Element>();
  for (const parent of keepWhole) {
    for (const child of Array.from(parent.children)) {
      if (keepWhole.has(child) || zeroSize.has(child)) continue;
      if (child === exclude || child === document.head || INVISIBLE.has(child.tagName)) continue;
      const r = boxes.get(child);
      if (r && (r.bottom <= 0 || r.right <= 0)) keepShell.add(child);
    }
  }

  return (node) => {
    if (node.parentElement && keepShell.has(node.parentElement)) return false;
    if (!(node instanceof Element)) return true;
    if (node === exclude) return false;
    if (INVISIBLE.has(node.tagName)) return false;
    if (node === document.head || document.head?.contains(node)) return true;
    return keepWhole.has(node) || keepShell.has(node) || zeroSize.has(node);
  };
}

/** Whether a box can still affect a viewport-sized crop. Split out from the DOM
 *  walk so the edge cases are unit-testable. */
export function keepForViewport(
  r: { top: number; bottom: number; left: number; right: number; width: number; height: number },
  vw: number,
  vh: number,
): boolean {
  // A zero-size box says nothing useful - keep it and judge its children on
  // their own boxes.
  if (r.width === 0 && r.height === 0) return true;
  return r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
}

/** The parts of a computed style that decide what a page's canvas shows. */
export interface BackgroundStyle {
  backgroundColor: string;
  backgroundImage: string;
}

/** What the browser fills a blank canvas with before painting the page. */
const BLANK_CANVAS = "#fff";

function isTransparent(color: string): boolean {
  const c = color.replace(/\s+/g, "").toLowerCase();
  return c === "" || c === "transparent" || /^rgba\(\d+,\d+,\d+,0(\.0*)?\)$/.test(c);
}

/**
 * The colours the browser paints behind the whole viewport, bottom first.
 *
 * A page's root background covers the whole canvas, not just the root's box,
 * and when `html` sets no background `body`'s is used instead (CSS
 * Backgrounds 3, "The Canvas Background"). The rasterised clone paints each
 * background on its own box only, so on a page shorter than the window, or
 * one whose `body` has margins, everything outside those boxes came out
 * transparent and showed as black (#313). Filling these first puts back what
 * the live page shows there.
 */
export function canvasBackgrounds(root: BackgroundStyle, body: BackgroundStyle | null): string[] {
  const fills = [BLANK_CANVAS];
  const rootImage = root.backgroundImage !== "" && root.backgroundImage !== "none";
  const rootPaints = rootImage || !isTransparent(root.backgroundColor);
  const source = rootPaints || !body ? root : body;
  if (!isTransparent(source.backgroundColor)) fills.push(source.backgroundColor);
  return fills;
}

/** What to leave out of a screenshot, and how to take it. */
export interface CaptureViewportOptions extends ScreenshotOptions {
  /** Left out of the cloned page, so the UI's own chrome never appears in the
   *  shot. It stays visible on the live page throughout: hiding it
   *  would blank the UI for the seconds a capture takes. */
  exclude?: HTMLElement;
  /** With `maskScreenshots`, what to cover before the shot leaves the page. */
  privacy?: PrivacyOptions;
  /** Where modern-screenshot comes from. Default `defaultCaptureLoader`. */
  loader?: CaptureLoader;
}

/** Resolve after the next frame has painted, so UI shown just before a capture
 *  is on screen before the capture's synchronous work blocks the main thread. */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

/** modern-screenshot skips cross-origin sheets it can't read (e.g. Google Fonts)
 *  but fetches `@import`s, so re-declare them as imports to keep their fonts. */
export function unreadableSheetImports(
  sheets: Iterable<{ href: string | null; readonly cssRules: unknown }>,
): string {
  const imports: string[] = [];
  for (const sheet of sheets) {
    if (!sheet.href) continue;
    try {
      void sheet.cssRules;
    } catch {
      imports.push(`@import url(${JSON.stringify(sheet.href)});`);
    }
  }
  return imports.join("\n");
}

export async function withReadableFonts<T>(
  fn: () => Promise<T>,
  sheets: Iterable<{ href: string | null; readonly cssRules: unknown }> = Array.from(document.styleSheets),
): Promise<T> {
  const css = unreadableSheetImports(sheets);
  if (!css) return fn();
  const style = document.createElement("style");
  style.media = "not all";
  style.textContent = css;
  document.head.appendChild(style);
  try {
    return await fn();
  } finally {
    style.remove();
  }
}

/** Render the current viewport to a canvas. */
async function viewportCanvas({
  exclude,
  privacy,
  maxScale,
  assetTimeoutMs = ASSET_TIMEOUT_MS,
  loader = defaultCaptureLoader,
}: CaptureViewportOptions): Promise<HTMLCanvasElement> {
  const { domToCanvas } = await loader.rasteriser();
  await afterPaint();
  // Measured from the live page as it is cloned, painted onto the canvas below.
  const covers = screenshotCovers(privacy, exclude);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const box = document.documentElement.getBoundingClientRect();
  const docWidth = Math.max(box.width, document.documentElement.scrollWidth, vw + scrollX);
  const docHeight = Math.max(box.height, document.documentElement.scrollHeight, vh + scrollY);
  const scale = captureScale(window.devicePixelRatio, vw * vh, maxScale);
  const canvas = await withReadableFonts(() =>
    domToCanvas(document.documentElement, {
      width: vw,
      height: vh,
      scale,
      timeout: assetTimeoutMs,
      filter: viewportFilter(exclude),
      // Every @font-face in the host's CSS is fetched and inlined; on a
      // font-heavy page that dominates capture time. One modern format is
      // enough - a host serving only legacy formats falls back to system fonts
      // in the shot, which is an acceptable trade for a bug screenshot.
      font: { preferredFormat: "woff2" },
      features: { copyScrollbar: false },
      onCreateForeignObjectSvg: (svg) => {
        svg.setAttribute("viewBox", `${scrollX} ${scrollY} ${vw} ${vh}`);
        const fo = svg.querySelector("foreignObject");
        if (fo) {
          fo.setAttribute("width", String(docWidth));
          fo.setAttribute("height", String(docHeight));
          if (fo.firstElementChild instanceof HTMLElement) {
            fo.firstElementChild.style.setProperty("width", `${box.width || docWidth}px`, "important");
            fo.firstElementChild.style.setProperty("height", `${box.height || docHeight}px`, "important");
          }
        }
      },
    }),
  );

  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");

  const fills = canvasBackgrounds(
    getComputedStyle(document.documentElement),
    document.body ? getComputedStyle(document.body) : null,
  );
  // Paint the canvas background behind the rendered page (top-most fill first
  // with destination-over so translucent backgrounds still composite over #fff).
  ctx.save();
  ctx.globalCompositeOperation = "destination-over";
  for (const fill of fills.reverse()) {
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.restore();

  paintCovers(ctx, covers, scale);
  return canvas;
}

/** The viewport from the host's `source`, with the privacy covers painted on
 *  at the image's own scale. */
async function sourcedCanvas(
  source: ScreenshotSource,
  { exclude, privacy }: CaptureViewportOptions,
): Promise<HTMLCanvasElement> {
  // Measured before and after the source runs, and both painted: the page
  // can move while the browser takes the picture (a late layout, a scroll),
  // and a field that was private at either moment stays covered.
  const before = screenshotCovers(privacy, exclude);
  const shot = await source({ exclude });
  const covers = [...before, ...screenshotCovers(privacy, exclude)];
  const bitmap = await createImageBitmap(shot);
  const out = document.createElement("canvas");
  out.width = bitmap.width;
  out.height = bitmap.height;
  const ctx = out.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("Canvas 2D context unavailable");
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  paintCovers(ctx, covers, out.width / window.innerWidth);
  return out;
}

/** A PNG of what is on screen right now - the frozen page the user marks up,
 *  and the thumbnail/last-frame of a session recording. Rendered from a clone
 *  of the page, so the live page is never touched, unless the host gave a
 *  `source`, which is tried first. */
export async function captureViewport(options: CaptureViewportOptions = {}): Promise<Blob> {
  let canvas: HTMLCanvasElement | null = null;
  if (options.source) {
    try {
      canvas = await sourcedCanvas(options.source, options);
    } catch {
      // Not logged: the page's console is part of the report, and this is
      // ours, not the page's. The DOM render below is the answer.
    }
  }
  canvas ??= await viewportCanvas(options);
  return encodeWithinBudget(canvas, window.innerWidth, options.maxBytes);
}

export interface BakeOptions {
  /** Image pixels per mark unit. Default: the image's width over the
   *  viewport's, which is right for marks drawn in viewport CSS pixels over a
   *  `captureViewport()` shot. Use 1 for marks in the image's own pixels. */
  scale?: number;
  /** As for a screenshot: a result larger than this is redone at 1x
   *  (`width / scale`). Default 5 MB. */
  maxBytes?: number;
}

/**
 * Flatten marks onto an image and return it as a PNG. With no marks the image
 * comes back as is.
 *
 * This runs once, on the way out of the markup step, rather than on every
 * stroke: the marks are vectors until here, so drawing stays instant and
 * undoable and nothing has to re-rasterise the page.
 */
export async function bakeMarks(
  shot: Blob,
  marks: Mark[],
  { scale: given, maxBytes }: BakeOptions = {},
): Promise<Blob> {
  if (marks.length === 0) return shot;

  const bitmap = await createImageBitmap(shot);
  const out = document.createElement("canvas");
  out.width = bitmap.width;
  out.height = bitmap.height;

  const ctx = out.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("Canvas 2D context unavailable");
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const scale = given ?? out.width / window.innerWidth;
  const viewport = { width: out.width / scale, height: out.height / scale };
  ctx.scale(scale, scale);
  paintMarks(ctx, marks, {
    pixelate: (box) => pixelateRegion(ctx, out, box, viewport),
  });
  return encodeWithinBudget(out, Math.round(viewport.width), maxBytes);
}

/**
 * Which screenshot actually gets uploaded.
 *
 * Two sources disagree on purpose. `settled` is the last shot that resolved into
 * state - what the composer is already showing - and `pending` is the freshest
 * promise for one. Leaving the markup step swaps `pending` for the *baked* shot
 * while `settled` still holds the plain capture taken before the user drew
 * anything, so preferring `settled` would quietly upload the version with none
 * of their markup on it. The promise wins whenever there is one; `settled` is
 * the fallback for the flows that never had one (a recording's last frame) and
 * for a capture that failed, where the plain shot is better than nothing.
 */
export async function pickScreenshot(
  pending: Promise<Blob> | null,
  settled: Blob | null,
): Promise<Blob | null> {
  if (!pending) return settled;
  return (await pending.catch(() => null)) ?? settled;
}

/** Encode `canvas`, redrawn `cssWidth` wide (1x) if it comes out over budget. */
async function encodeWithinBudget(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  maxBytes?: number,
): Promise<Blob> {
  const blob = await toBlob(canvas);
  if (!overBudget(blob.size, canvas.width, cssWidth, maxBytes)) return blob;

  const small = document.createElement("canvas");
  small.width = cssWidth;
  small.height = Math.round((canvas.height * cssWidth) / canvas.width);
  const ctx = small.getContext("2d");
  if (!ctx) return blob;
  ctx.drawImage(canvas, 0, 0, small.width, small.height);
  return toBlob(small);
}

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Screenshot encoding failed"))),
      "image/png",
    );
  });
}
