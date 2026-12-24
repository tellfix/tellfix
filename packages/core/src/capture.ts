import type { Options } from "modern-screenshot";
import { defaultCaptureLoader, type CaptureLoader } from "./loader.ts";
import { paintMarks, pixelateRegion, translateMark, type Box, type Mark } from "./marks.ts";
import {
  flatParent,
  maskClone,
  paintCovers,
  screenshotCovers,
  screenshotPrivacy,
  SHOWN,
  type PrivacyOptions,
  type ScreenshotPrivacy,
} from "./privacy.ts";
import { elementAt } from "./selector.ts";

/** Never rendered, so never worth cloning or serialising - big inline <script>
 *  blobs and unmounted <template> markup are pure capture cost. <style> stays:
 *  the clone still needs its rules. */
const INVISIBLE = new Set(["SCRIPT", "NOSCRIPT", "TEMPLATE"]);

/** A stalled asset must not hold the report hostage - well under the 30s default. */
const ASSET_TIMEOUT_MS = 6000;

const MAX_SCALE = 2;

/** Keep the viewport-sized canvas under the smallest browser limit (Safari's
 *  16.7M pixels), which a large viewport at a high scale could pass. */
export const MAX_CANVAS_PIXELS = 16_777_216;

/** Upper bound on tiles stitched in a single full-page capture so infinite
 *  feeds finish predictably. */
export const MAX_FULL_PAGE_TILES = 12;

/** Upper bound on full-page capture height in CSS pixels. */
export const MAX_FULL_PAGE_HEIGHT = 16_000;

/** How long a full-page capture may scroll the page before it settles for
 *  the part it has. */
const FULL_PAGE_BUDGET_MS = 20_000;

/** How long each tile waits for what scrolling to it sets off (a section that
 *  fades in, a lazy image): always the first, and up to the second while
 *  something in view is still moving or loading. */
const SETTLE_MS = 250;
const MAX_SETTLE_MS = 750;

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
  /** Shared across all tiles of one full-page capture so a host (such as the
   *  browser extension) can treat the stitched run as a single capture event. */
  captureId?: string;
  /** Zero-based tile index within a multi-tile full-page capture. */
  tileIndex?: number;
}

/** An image of the visible viewport, from somewhere other than the DOM. */
export type ScreenshotSource = (context: ScreenshotSourceContext) => Promise<Blob>;

export function captureScale(devicePixelRatio: number, documentPixels: number, maxScale = MAX_SCALE): number {
  if (!Number.isFinite(devicePixelRatio)) return 1;
  const fit = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(documentPixels, 1));
  return Math.max(1, Math.min(devicePixelRatio, maxScale, fit));
}

/** Scale for a full-page stitched canvas so `width * scale * height * scale`
 *  never exceeds `MAX_CANVAS_PIXELS`, scaling below 1x on very tall pages. */
export function fullPageScale(devicePixelRatio: number, width: number, height: number, maxScale = MAX_SCALE): number {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const area = Math.max(1, width * height);
  const fit = Math.sqrt(MAX_CANVAS_PIXELS / area);
  return Math.min(dpr, maxScale, fit);
}

export function overBudget(
  bytes: number,
  pixelWidth: number,
  cssWidth: number,
  maxBytes = SCREENSHOT_BUDGET_BYTES,
): boolean {
  return bytes > maxBytes && pixelWidth > cssWidth;
}

/** The element a node's clone is appended to: modern-screenshot leaves slots
 *  out and puts what was assigned to them in their place. */
function cloneParent(node: Node): Element | null {
  let parent = flatParent(node);
  while (parent?.tagName === "SLOT") parent = flatParent(parent);
  return parent;
}

/** What a node's clone contains, in the order modern-screenshot clones it. */
function cloneChildren(el: Element): Element[] {
  const children = Array.from(el.shadowRoot ? el.shadowRoot.children : el.children);
  return children.flatMap((child) =>
    child.tagName === "SLOT" ? (child as HTMLSlotElement).assignedElements() : [child],
  );
}

/**
 * A `filter` that drops everything outside the viewport.
 *
 * Off-screen elements cannot affect a viewport render, so skipping them in the
 * clone avoids CPU-bound cloning and per-node style resolution.
 *
 * We walk rendered elements once with `TreeWalker`, into open shadow roots,
 * skipping `exclude`, `document.head`, and `INVISIBLE` subtrees. Any element
 * whose box intersects the viewport records itself and the elements it is
 * drawn inside in `keepWhole`, so visible descendants (including `fixed`,
 * `sticky`, and `absolute` elements, and shadow and slotted content) keep
 * their ancestor chain without calling `getComputedStyle` on the document or
 * retaining off-screen positioned subtrees. Zero-size wrappers are tracked
 * separately so they stay if their parent is kept (for `overflow: visible`
 * text) without pulling in off-screen ancestors. The head is kept as it is
 * (modern-screenshot drops its styles and scripts itself, and nothing in it
 * renders), and so is a same-origin frame's document, as it always was.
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

  const visit = (root: Node) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        if (node === exclude) return NodeFilter.FILTER_REJECT;
        if (node === document.head) return NodeFilter.FILTER_REJECT;
        if (INVISIBLE.has((node as Element).tagName)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node as Element;
      if (el.shadowRoot) visit(el.shadowRoot);
      const r = el.getBoundingClientRect();
      boxes.set(el, r);
      if (r.width === 0 && r.height === 0) {
        zeroSize.add(el);
        continue;
      }
      if (!keepForViewport(r, vw, vh)) continue;
      for (let p: Element | null = el; p && !keepWhole.has(p); p = flatParent(p)) {
        keepWhole.add(p);
      }
    }
  };
  visit(document.documentElement);

  // Keep off-screen siblings that come before a visible one, or lie above or
  // left of the viewport, as empty shells: modern-screenshot copies their
  // computed box size, so visible siblings keep their place in the flow (in
  // reversed and right-to-left flows too) and stay at their scrolled
  // coordinates inside the SVG viewBox. A shell's first and last children stay
  // too (as shells): their margins can collapse through it, and without them
  // everything after it would move up.
  const keepShell = new Set<Element>();
  const shell = (el: Element) => {
    if (keepShell.has(el) || keepWhole.has(el)) return;
    if (el === exclude || el === document.head || INVISIBLE.has(el.tagName)) return;
    keepShell.add(el);
    const children = cloneChildren(el);
    const first = children[0];
    const last = children.at(-1);
    if (first) shell(first);
    if (last) shell(last);
  };
  // A kept zero-size wrapper (`display: contents`, say) lays its children out
  // in its parent's flow, so they are judged the same way.
  const parents = [...keepWhole];
  for (let parent = parents.pop(); parent; parent = parents.pop()) {
    const children = cloneChildren(parent);
    let lastKept = -1;
    children.forEach((child, i) => {
      if (keepWhole.has(child)) lastKept = i;
    });
    children.forEach((child, i) => {
      if (keepWhole.has(child)) return;
      if (zeroSize.has(child)) {
        parents.push(child);
        return;
      }
      const r = boxes.get(child);
      if (i < lastKept || (r && (r.bottom <= 0 || r.right <= 0))) shell(child);
    });
  }

  return (node) => {
    // A same-origin frame's document: kept, as the frame itself was judged.
    if (node.ownerDocument !== document) return true;
    const parent = cloneParent(node);
    if (parent && keepShell.has(parent)) return keepShell.has(node as Element);
    if (node.nodeType !== Node.ELEMENT_NODE) return true;
    const el = node as Element;
    if (el === exclude) return false;
    if (INVISIBLE.has(el.tagName)) return false;
    if (el === document.head || document.head?.contains(el)) return true;
    return keepWhole.has(el) || keepShell.has(el) || zeroSize.has(el);
  };
}

/** Whether modern-screenshot's clone of `source` is `clone`: a same-origin
 *  frame is cloned as its document's root, a canvas or video as an image. */
function clonedAs(source: Element, clone: Element): boolean {
  if (clone.nodeName === source.nodeName) return true;
  if (source.tagName === "IFRAME") return clone.nodeName === "HTML";
  if (source.tagName === "CANVAS" || source.tagName === "VIDEO") return clone.nodeName === "IMG";
  return false;
}

/**
 * modern-screenshot hooks that hide private content inside the clone it
 * rasterises (`maskClone`), so the render itself never draws it, whatever the
 * covers painted on top manage to line up with.
 *
 * modern-screenshot calls `filter` on each node just before cloning it, and
 * `onCloneEachNode` on each element's clone once its children are cloned, so a
 * stack pairs every clone with its source (the root, never filtered, comes
 * last). Anything that does not pair up marks the run as unsafe and `verify`
 * throws, so a shot is never kept without its masking.
 */
export function maskedCloneHooks(
  privacy: PrivacyOptions | undefined,
  filter: (node: Node) => boolean,
): {
  filter: (node: Node) => boolean;
  onCloneEachNode?: (clone: Node) => void;
  verify: () => void;
} {
  if (!privacy?.maskScreenshots) return { filter, verify: () => {} };
  const kindOf = screenshotPrivacy(privacy);
  const sources: Element[] = [];
  // A same-origin frame is reported twice: its document's root, then the frame.
  const frames = new Map<Element, ScreenshotPrivacy>();
  let rootDone = false;
  let broken = false;

  return {
    filter(node) {
      if (!filter(node)) return false;
      if (node.nodeType === Node.ELEMENT_NODE) {
        sources.push(node as Element);
      } else if (node.nodeType === Node.TEXT_NODE) {
        // Text assigned to a slot is cloned into the slot's parent, which can
        // be less private than the slot: leave it out rather than show it.
        const drawnIn = flatParent(node);
        const clonedInto = cloneParent(node);
        if (drawnIn && drawnIn !== clonedInto && kindOf(drawnIn) > (clonedInto ? kindOf(clonedInto) : SHOWN)) {
          return false;
        }
      }
      return true;
    },
    onCloneEachNode(clone) {
      if (clone.nodeType !== Node.ELEMENT_NODE) return;
      const cloned = clone as Element;
      const source = sources.at(-1);
      if (!source) {
        if (rootDone || cloned.nodeName !== document.documentElement.nodeName) broken = true;
        rootDone = true;
        maskClone(cloned, kindOf(document.documentElement));
        return;
      }
      if (source.tagName === "IFRAME" && cloned.nodeName !== "IFRAME" && !frames.has(source)) {
        const inner = (source as HTMLIFrameElement).contentDocument?.documentElement;
        if (!inner || cloned.nodeName !== inner.nodeName) broken = true;
        const kind = inner ? kindOf(inner) : kindOf(source);
        frames.set(source, kind);
        maskClone(cloned, kind);
        return;
      }
      sources.pop();
      if (!clonedAs(source, cloned)) broken = true;
      // The frame's own styles were copied over its document root's clone.
      maskClone(cloned, Math.max(kindOf(source), frames.get(source) ?? SHOWN) as ScreenshotPrivacy);
    },
    verify() {
      if (broken || !rootDone || sources.length > 0) {
        throw new Error("Screenshot privacy masking could not be applied");
      }
    },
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

/** An element, and how far down the page its top is. */
export interface Landmark {
  el: Element;
  y: number;
}

/** Options for bounded scroll-and-stitch full-page capture. */
export interface CaptureFullPageOptions extends CaptureViewportOptions {
  /** Aborting puts the page back at once and rejects the capture. */
  signal?: AbortSignal;
  /** Told an element at the end of each tile and how far down the shot its top
   *  is. The page can be laid out differently once it is scrolled back, and
   *  these say by how much. */
  onLandmark?: (landmark: Landmark) => void;
  /** Maximum document height in CSS pixels to capture. Default `MAX_FULL_PAGE_HEIGHT`. */
  maxHeight?: number;
  /** Maximum number of viewport tiles to stitch. Default `MAX_FULL_PAGE_TILES`. */
  maxTiles?: number;
}
/** Resolve after the next frame has painted, so UI shown just before a capture
 *  is on screen before the capture's synchronous work blocks the main thread. */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

/** modern-screenshot skips cross-origin sheets it can't read (e.g. Google Fonts)
 *  but fetches `@import`s, so re-declare them as imports to keep their fonts. */
export function unreadableSheetImports(sheets: Iterable<{ href: string | null; readonly cssRules: unknown }>): string {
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

type Media = HTMLImageElement | HTMLVideoElement;

/** Whether `media` is still on its way. A video that isn't fetching
 *  (`preload="none"`, no source) has nothing to wait for but its poster. */
function isLoading(media: Media): boolean {
  if (media instanceof HTMLImageElement) return !media.complete;
  if (media.networkState === HTMLMediaElement.NETWORK_LOADING) return media.readyState < 2;
  return !media.currentSrc && !!media.poster;
}

/** Settles once `media` has loaded or failed. */
function loadedOrFailed(media: Media): Promise<void> {
  let target: Media = media;
  if (media instanceof HTMLVideoElement && !media.currentSrc && media.poster) {
    target = new Image();
    target.src = media.poster;
  }
  return new Promise((resolve) => {
    target.addEventListener(target instanceof HTMLVideoElement ? "loadeddata" : "load", () => resolve(), {
      once: true,
    });
    target.addEventListener("error", () => resolve(), { once: true });
  });
}

/** Waits, up to `timeout`, for the images and videos on screen that are still
 *  loading, and returns the images that are not on screen. Those are not
 *  waited for: a `loading="lazy"` image further down, or in a closed menu, does
 *  not load until it is shown. The browser's own test for that is an
 *  intersection, which also leaves out what a scroller clips. */
async function mediaInView(timeout: number): Promise<HTMLImageElement[]> {
  const loading = Array.from(document.querySelectorAll<Media>("img, video")).filter(isLoading);
  // Without an observer there is no telling what is on screen: let the
  // library's own wait, cut short below, be the only one.
  if (loading.length === 0 || typeof IntersectionObserver === "undefined") return [];
  const entries = await Promise.race([
    new Promise<IntersectionObserverEntry[]>((resolve) => {
      const observer = new IntersectionObserver(
        (seen) => {
          observer.disconnect();
          resolve(seen);
        },
        // In a frame, what its own viewport shows, as the shot does: by default
        // it is what the page around the frame leaves in view.
        { root: document },
      );
      for (const media of loading) observer.observe(media);
    }),
    sleep(timeout).then(() => []),
  ]);
  const shown = entries.filter((entry) => entry.isIntersecting).map((entry) => entry.target as Media);
  await Promise.race([Promise.all(shown.filter(isLoading).map(loadedOrFailed)), sleep(timeout)]);
  return entries
    .filter((entry) => !entry.isIntersecting)
    .map((entry) => entry.target)
    .filter((media) => media instanceof HTMLImageElement);
}

const BLANK_IMAGE = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** Empties the clones of `unseen` images that have still not loaded.
 *  modern-screenshot fetches every image it cloned, and a hidden one is cloned
 *  for its place in the layout: a slow one would hold up the shot. A clone is
 *  told by the node that passed `filter` just before it, not by its address,
 *  which an image that is shown (in a shadow root, say) can share. */
function skipUnseenImages(unseen: HTMLImageElement[]): {
  filtered: (node: Node) => void;
  cloned: (clone: Node) => void;
} {
  const pending = new Set<Node>(unseen.filter((img) => !img.complete));
  let source: Node | undefined;
  return {
    filtered(node) {
      source = node;
    },
    cloned(clone) {
      const skip = source !== undefined && pending.has(source);
      source = undefined;
      if (!skip || !(clone instanceof HTMLImageElement)) return;
      clone.srcset = "";
      clone.src = BLANK_IMAGE;
    },
  };
}

/** What `video` shows right now, as an image: its current frame, or else its
 *  poster, or nothing. Undefined if the page may not read its pixels. */
function videoStill(video: HTMLVideoElement): string | undefined {
  const { videoWidth: width, videoHeight: height, offsetWidth, offsetHeight } = video;
  if (video.readyState < 2 || !width || !height) return video.poster || BLANK_IMAGE;
  if (!offsetWidth || !offsetHeight) return BLANK_IMAGE;
  // no more pixels than it takes up on screen
  const fit = Math.min(1, Math.max(offsetWidth / width, offsetHeight / height) * (window.devicePixelRatio || 1));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * fit));
  canvas.height = Math.max(1, Math.round(height * fit));
  try {
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL();
  } catch {
    return undefined;
  }
}

/** Has modern-screenshot draw videos as stills. Left to itself it loads each
 *  one again and waits for that with no time limit, so a video with no source
 *  yet, `preload="none"`, a camera or a stalled server would hold up the shot
 *  for good. Given a video with a poster and no source, it draws the poster:
 *  `prepare` makes each video read as one until `restore`, which has to run as
 *  soon as it is cloned: the page can't set its poster in between. A video whose
 *  pixels can't be read is left as it is, since it has loaded once already. */
function videoStills(): { prepare: (node: Node) => void; restore: () => void } {
  const prepared: HTMLVideoElement[] = [];
  return {
    prepare(node) {
      // by name: one in a same-origin frame is of that frame's own class
      if (node.nodeName !== "VIDEO") return;
      const video = node as HTMLVideoElement;
      const poster = videoStill(video);
      if (poster === undefined) return;
      prepared.push(video);
      Object.defineProperty(video, "currentSrc", { value: "", configurable: true });
      Object.defineProperty(video, "poster", { value: poster, configurable: true });
    },
    restore() {
      for (const video of prepared.splice(0)) {
        Reflect.deleteProperty(video, "currentSrc");
        Reflect.deleteProperty(video, "poster");
      }
    },
  };
}

/** Render the current viewport to a canvas. */
async function viewportCanvas({
  exclude,
  privacy,
  maxScale,
  assetTimeoutMs = ASSET_TIMEOUT_MS,
  loader = defaultCaptureLoader,
}: CaptureViewportOptions): Promise<HTMLCanvasElement> {
  const { domToCanvas, createContext } = await loader.rasteriser();
  await afterPaint();
  // A browser that can't tell what is on screen still gets its shot.
  const unseen = createContext ? await mediaInView(assetTimeoutMs).catch(() => []) : [];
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
  const hooks = maskedCloneHooks(privacy, viewportFilter(exclude));
  const skipUnseen = skipUnseenImages(unseen);
  const stills = videoStills();
  const render = async (options: Options) => {
    if (!createContext) return domToCanvas(document.documentElement, options);
    // Creating a context waits up to `timeout` for every image on the page.
    // The ones in view have had their wait: don't give the rest one.
    const context = await createContext(document.documentElement, { ...options, timeout: 1, autoDestruct: true });
    context.timeout = assetTimeoutMs;
    return domToCanvas(context);
  };
  const canvas = await withReadableFonts(() =>
    render({
      width: vw,
      height: vh,
      scale,
      timeout: assetTimeoutMs,
      // called on each node just before it is cloned
      filter: (node) => {
        const kept = hooks.filter(node);
        if (kept) {
          skipUnseen.filtered(node);
          stills.prepare(node);
        }
        return kept;
      },
      onCloneEachNode: (clone) => {
        stills.restore();
        hooks.onCloneEachNode?.(clone);
        skipUnseen.cloned(clone);
      },
      // Every @font-face in the host's CSS is fetched and inlined; on a
      // font-heavy page that dominates capture time. One modern format is
      // enough - a host serving only legacy formats falls back to system fonts
      // in the shot, which is an acceptable trade for a bug screenshot.
      font: { preferredFormat: "woff2" },
      features: { copyScrollbar: false },
      onCreateForeignObjectSvg: (svg) => {
        // The clone is drawn from its root's border box (modern-screenshot
        // drops the root's margins), so the viewport starts where that box is
        // on screen: the scroll offset, less any margin on <html>.
        svg.setAttribute("viewBox", `${-box.left} ${-box.top} ${vw} ${vh}`);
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
  ).finally(stills.restore);
  hooks.verify();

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
  tile?: { captureId: string; tileIndex: number },
): Promise<HTMLCanvasElement> {
  // Measured before and after the source runs, and both painted: the page
  // can move while the browser takes the picture (a late layout, a scroll),
  // and a field that was private at either moment stays covered.
  const before = screenshotCovers(privacy, exclude);
  const shot = await source({
    exclude,
    ...(tile && { captureId: tile.captureId, tileIndex: tile.tileIndex }),
  });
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

/** Inline style properties set on one of the page's elements, as they were. */
interface SavedStyle {
  el: HTMLElement | SVGElement;
  props: { name: string; value: string; priority: string }[];
}

/** Sets inline styles on `el` with transitions off, so they show at once. */
function pinStyle(el: HTMLElement | SVGElement, style: Record<string, string>): SavedStyle {
  const all: Record<string, string> = { transition: "none", ...style };
  const props = Object.keys(all).map((name) => ({
    name,
    value: el.style.getPropertyValue(name),
    priority: el.style.getPropertyPriority(name),
  }));
  for (const [name, value] of Object.entries(all)) el.style.setProperty(name, value, "important");
  return { el, props };
}

/** Puts back what `pinStyle` changed: the last change first, and an element's
 *  transitions once the rest has applied, so nothing animates back. */
function restoreStyles(saved: SavedStyle[]): void {
  const put = ({ el, props }: SavedStyle, transition: boolean) => {
    for (const { name, value, priority } of props) {
      if ((name === "transition") !== transition) continue;
      if (value) el.style.setProperty(name, value, priority);
      else el.style.removeProperty(name);
    }
  };
  const last = [...saved].reverse();
  for (const item of last) put(item, false);
  void document.documentElement.getBoundingClientRect();
  for (const item of last) put(item, true);
}

const STICKY_UNPIN_STYLE: Record<string, string> = {
  position: "relative",
  top: "auto",
  right: "auto",
  bottom: "auto",
  left: "auto",
};

const FIXED_UNPIN_STYLE: Record<string, string> = {
  transform: "translateY(-100000px)",
};

interface PendingPin {
  el: HTMLElement | SVGElement;
  style: Record<string, string>;
}

function isScrollOverflow(value: string): boolean {
  return value === "auto" || value === "scroll" || value === "hidden";
}

/** Whether `el` scrolls inside a box of its own, rather than with the page. */
function inOwnScroller(el: Element, cache: Map<Element, boolean>): boolean {
  const chain: Element[] = [];
  let result = false;
  for (let p = flatParent(el); p && p !== document.body && p !== document.documentElement; p = flatParent(p)) {
    const cached = cache.get(p);
    if (cached !== undefined) {
      result = cached;
      break;
    }
    const { overflowX, overflowY } = getComputedStyle(p);
    if (isScrollOverflow(overflowX) || isScrollOverflow(overflowY)) {
      cache.set(p, true);
      result = true;
      break;
    }
    chain.push(p);
  }
  for (const node of chain) cache.set(node, result);
  return result;
}

/**
 * Per-capture tracker that keeps what stays put while the page scrolls from
 * repeating on every tile:
 *
 * - A `sticky` element is put where it sits in the page, so it shows once, in
 *   its own place.
 * - A `fixed` one shows on the first tile only. On the rest it is moved out of
 *   the viewport rather than hidden: what is inside it can't show itself
 *   again, and its private fields are not covered over other content.
 *
 * Each pass splits computed-style reads from inline style writes so reads never
 * interleave with mutations. The full document is scanned once on tile 0;
 * subsequent passes batch-unpin deferred `fixed` elements directly and only
 * inspect DOM subtrees or elements dirtied by `MutationObserver` (falling back
 * to a full scan if `<html>` or `<body>` attributes change).
 */
function createUnpinner(
  saved: SavedStyle[],
  exclude?: HTMLElement,
): { unpin: (firstTile: boolean) => void; disconnect: () => void } {
  const done = new Set<HTMLElement | SVGElement>();
  const deferredFixed = new Set<HTMLElement | SVGElement>();
  const dirtyElements = new Set<Element>();
  const dirtySubtrees = new Set<Element>();
  const observedRoots = new Set<Node>();
  const observers: MutationObserver[] = [];
  let hasScanned = false;
  let needsFullScan = false;
  let disposed = false;

  const isSkippedSelf = (node: Node): boolean =>
    node === exclude ||
    node === document.head ||
    (node.nodeType === Node.ELEMENT_NODE && INVISIBLE.has((node as Element).tagName));

  const isInSkippedSubtree = (node: Node): boolean => {
    for (let cur: Node | null = node; cur; cur = flatParent(cur)) {
      if (isSkippedSelf(cur)) return true;
    }
    return false;
  };

  const recordMutations = (records: MutationRecord[]) => {
    for (const record of records) {
      if (record.type === "attributes") {
        const { target } = record;
        if (target === document.documentElement || target === document.body) {
          needsFullScan = true;
        } else if (target.nodeType === Node.ELEMENT_NODE) {
          dirtyElements.add(target as Element);
        }
      } else if (record.type === "childList") {
        for (const added of record.addedNodes) {
          if (added.nodeType === Node.ELEMENT_NODE) dirtySubtrees.add(added as Element);
        }
      }
    }
  };

  const observeRoot = (root: Node) => {
    if (disposed || observedRoots.has(root) || typeof MutationObserver === "undefined") return;
    observedRoots.add(root);
    const observer = new MutationObserver(recordMutations);
    observer.observe(root, { childList: true, subtree: true, attributes: true });
    observers.push(observer);
  };

  const unpin = (firstTile: boolean) => {
    for (const observer of observers) recordMutations(observer.takeRecords());

    const fullScan = !hasScanned || needsFullScan;
    if (!hasScanned) {
      for (const s of saved) done.add(s.el);
      hasScanned = true;
      observeRoot(document.documentElement);
    }

    const subtrees = fullScan ? [] : [...dirtySubtrees];
    const dirtySet = fullScan ? new Set<Element>() : new Set(dirtyElements);
    dirtySubtrees.clear();
    dirtyElements.clear();
    needsFullScan = false;

    // Read phase: gather all computed style and scroller checks without writing inline styles.
    const pending: PendingPin[] = [];
    const checked = new Set<Element>();
    const scrollerCache = new Map<Element, boolean>();

    const inspect = (el: HTMLElement | SVGElement) => {
      if (!("style" in el) || !el.isConnected || done.has(el) || checked.has(el)) return;
      checked.add(el);
      const { position } = getComputedStyle(el);
      if (position === "sticky" && !inOwnScroller(el, scrollerCache)) {
        deferredFixed.delete(el);
        pending.push({ el, style: STICKY_UNPIN_STYLE });
      } else if (position === "fixed") {
        if (firstTile) {
          deferredFixed.add(el);
        } else {
          deferredFixed.delete(el);
          pending.push({ el, style: FIXED_UNPIN_STYLE });
        }
      } else {
        deferredFixed.delete(el);
      }
    };

    const walkDescendants = (root: Node) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
        acceptNode(node) {
          return isSkippedSelf(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        },
      });
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const el = node as HTMLElement | SVGElement;
        if (el.shadowRoot) {
          observeRoot(el.shadowRoot);
          walkDescendants(el.shadowRoot);
        }
        inspect(el);
      }
    };

    if (fullScan) {
      walkDescendants(document.documentElement);
      if (!firstTile) deferredFixed.clear();
    } else {
      if (!firstTile && deferredFixed.size > 0) {
        for (const el of deferredFixed) {
          if (!el.isConnected || done.has(el) || dirtySet.has(el)) continue;
          checked.add(el);
          pending.push({ el, style: FIXED_UNPIN_STYLE });
        }
        deferredFixed.clear();
      }

      for (const rootEl of subtrees) {
        if (!rootEl.isConnected || isInSkippedSubtree(rootEl)) continue;
        if (rootEl.shadowRoot) {
          observeRoot(rootEl.shadowRoot);
          walkDescendants(rootEl.shadowRoot);
        }
        inspect(rootEl as HTMLElement | SVGElement);
        walkDescendants(rootEl);
      }

      for (const el of dirtySet) {
        if (!el.isConnected || isInSkippedSubtree(el)) continue;
        if (el.shadowRoot && !observedRoots.has(el.shadowRoot)) {
          observeRoot(el.shadowRoot);
          walkDescendants(el.shadowRoot);
        }
        inspect(el as HTMLElement | SVGElement);
      }
    }

    // Write phase: apply all collected inline style updates in one batch.
    if (pending.length > 0) {
      for (const { el, style } of pending) {
        saved.push(pinStyle(el, style));
        done.add(el);
      }
      // Discard attribute mutation records caused by our own pinStyle writes.
      for (const observer of observers) observer.takeRecords();
    }
  };

  const disconnect = () => {
    disposed = true;
    for (const observer of observers) observer.disconnect();
    observers.length = 0;
    observedRoots.clear();
    done.clear();
    deferredFixed.clear();
    dirtyElements.clear();
    dirtySubtrees.clear();
  };

  return { unpin, disconnect };
}

/** Whether something in view is still animating or loading. */
function unsettled(): boolean {
  const inView = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && keepForViewport(r, window.innerWidth, window.innerHeight);
  };
  const moving = (document.getAnimations?.() ?? []).some((animation) => {
    if (animation.playState !== "running") return false;
    const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
    const { endTime } = animation.effect?.getComputedTiming() ?? {};
    return target !== null && Number.isFinite(Number(endTime)) && inView(target);
  });
  return moving || Array.from(document.images).some((img) => !img.complete && inView(img));
}

export const pageY = (el: Element) => el.getBoundingClientRect().top + window.scrollY;

/** The element at height `y` of the viewport, in the middle of the page. */
function landmarkAt(y: number, exclude?: HTMLElement): Landmark | null {
  const el = elementAt(window.innerWidth / 2, y, exclude);
  return el && el !== document.body && el !== document.documentElement ? { el, y: pageY(el) } : null;
}

/** Waits for what scrolling just set off, within bounds. */
async function settle(): Promise<void> {
  const start = performance.now();
  await afterPaint();
  await sleep(SETTLE_MS);
  while (performance.now() - start < MAX_SETTLE_MS && unsettled()) await sleep(50);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function newCaptureId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `fp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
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

async function captureTileCanvas(
  options: CaptureFullPageOptions,
  sourceCtx: { captureId: string; tileIndex: number },
  useSource: boolean,
  scale: number,
): Promise<{ canvas: HTMLCanvasElement; sourceFailed: boolean }> {
  let sourceFailed = false;
  if (useSource && options.source) {
    try {
      return { canvas: await sourcedCanvas(options.source, options, sourceCtx), sourceFailed };
    } catch {
      sourceFailed = true;
    }
  }
  return { canvas: await viewportCanvas({ ...options, maxScale: Math.max(1, scale) }), sourceFailed };
}

/** Settles once the full-page capture under way has put the page back. */
let pageBusy: Promise<void> = Promise.resolve();

/**
 * Scroll-and-stitch full-page PNG capture bounded by `maxHeight`, `maxTiles`,
 * `MAX_CANVAS_PIXELS`, `SCREENSHOT_BUDGET_BYTES` and 20 seconds. A longer page
 * is cut off there, and content inside a scroller of its own shows as it is
 * on screen.
 *
 * The page is scrolled while this runs: `position: sticky` elements are shown
 * in their own place in the page, and `position: fixed` ones on the first
 * tile only. The scroll position and every style changed are put back when it
 * ends, fails or is aborted. Privacy masking (`maskedCloneHooks` +
 * `screenshotCovers`) applies to every tile. One runs at a time: the next
 * waits for the page to be put back.
 */
export async function captureFullPage(options: CaptureFullPageOptions = {}): Promise<Blob> {
  const { signal } = options;
  const before = pageBusy;
  let free = () => {};
  pageBusy = new Promise((resolve) => {
    free = resolve;
  });
  try {
    await before;
    signal?.throwIfAborted();
    return await stitchPage(options, free);
  } finally {
    free();
  }
}

async function stitchPage(options: CaptureFullPageOptions, onRestored: () => void): Promise<Blob> {
  const { signal, exclude } = options;
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  const maxHeight = Math.max(vh, options.maxHeight ?? MAX_FULL_PAGE_HEIGHT);
  const maxTiles = Math.max(1, options.maxTiles ?? MAX_FULL_PAGE_TILES);
  const wantedHeight = () => {
    const rawHeight = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0, vh);
    return Math.min(rawHeight, maxHeight, vh * maxTiles);
  };

  // Single-viewport page: avoid scrolling or moving fixed chrome.
  if (wantedHeight() <= vh) {
    return captureViewport(options);
  }

  const origScrollX = window.scrollX;
  const origScrollY = window.scrollY;
  const captureId = newCaptureId();
  const deadline = performance.now() + FULL_PAGE_BUDGET_MS;
  const saved: SavedStyle[] = [];
  const unpinner = createUnpinner(saved, exclude);
  let useSource = Boolean(options.source);
  /** How much of the page is on the canvas, from its top. */
  let capturedTo = 0;
  /** How far the page has moved down since the first tile, by `landmark`. */
  let shift = 0;
  let landmark: Landmark | null = null;

  // Not `scrollTo(x, y)`: on a page with `scroll-behavior: smooth` that only
  // sets off for there.
  const scrollTo = (left: number, top: number) => window.scrollTo({ left, top, behavior: "instant" });
  // Nor may the user scroll it meanwhile.
  const holding = { capture: true, passive: false };
  const hold = (e: Event) => {
    if (e.cancelable) e.preventDefault();
  };
  window.addEventListener("wheel", hold, holding);
  window.addEventListener("touchmove", hold, holding);
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    window.removeEventListener("wheel", hold, holding);
    window.removeEventListener("touchmove", hold, holding);
    unpinner.disconnect();
    restoreStyles(saved);
    scrollTo(origScrollX, origScrollY);
    onRestored();
  };
  signal?.addEventListener("abort", restore, { once: true });

  try {
    // Scroll snapping would stop tiles somewhere else.
    for (const root of [document.documentElement, document.body]) {
      if (root) saved.push(pinStyle(root, { "scroll-snap-type": "none" }));
    }

    // Measured from the top: scrolled, a page can be shorter by a header that
    // has left its place.
    scrollTo(origScrollX, 0);
    await settle();
    signal?.throwIfAborted();
    const targetHeight = wantedHeight();
    const scale = fullPageScale(window.devicePixelRatio, vw, targetHeight, options.maxScale);
    const outWidth = Math.max(1, Math.floor(vw * scale));
    const outHeight = Math.max(1, Math.floor(targetHeight * scale));
    const out = document.createElement("canvas");
    out.width = outWidth;
    out.height = outHeight;
    const outCtx = out.getContext("2d");
    if (!outCtx) throw new Error("Canvas 2D context unavailable");

    for (let tileIndex = 0; tileIndex < maxTiles && capturedTo < targetHeight; tileIndex++) {
      if (tileIndex > 0 && performance.now() > deadline) break;
      const tileStart = capturedTo;

      let tile: Awaited<ReturnType<typeof captureTileCanvas>> | null = null;
      let top = 0;
      // Again if the page moved: a header that leaves the flow once it is
      // scrolled, or an image that loads above, shifts what comes after.
      for (let attempt = 0; attempt < 3; attempt++) {
        unpinner.unpin(tileIndex === 0);
        scrollTo(origScrollX, tileStart + shift);
        if (tileIndex > 0 || attempt > 0) await settle();
        signal?.throwIfAborted();
        // Again, for what the page pinned once it had scrolled.
        unpinner.unpin(tileIndex === 0);
        if (landmark?.el.isConnected) {
          const y = pageY(landmark.el);
          shift += y - landmark.y;
          landmark = { el: landmark.el, y };
        }
        const { scrollY } = window;
        top = scrollY - shift;
        const last = attempt === 2;
        if (top > tileStart + 1 && !last) continue;
        tile = await captureTileCanvas(options, { captureId, tileIndex }, useSource, scale);
        signal?.throwIfAborted();
        if (last || Math.abs(window.scrollY - scrollY) < 1) break;
      }
      if (!tile) break;
      if (tile.sourceFailed && tileIndex === 0) useSource = false;

      // Where the tile really is, which can be a fraction of a pixel off, or
      // well above where it was asked for at the page's end.
      const tileScale = tile.canvas.width / vw;
      const tileEnd = Math.min(targetHeight, top + tile.canvas.height / tileScale);
      // The page no longer scrolls this far, or won't stop where asked.
      if (tileEnd <= tileStart || top > tileStart + 1) break;
      landmark = landmarkAt(Math.min(window.innerHeight, tileEnd - top) - 2, exclude) ?? landmark;
      if (landmark) options.onLandmark?.({ el: landmark.el, y: landmark.y - shift });

      // Whole canvas pixels, from the one the last tile ended in, so no seam
      // shows between them.
      const dy = Math.floor(tileStart * scale);
      const dh = Math.min(outHeight, Math.ceil(tileEnd * scale)) - dy;
      const sy = Math.max(0, (dy / scale - top) * tileScale);
      const sh = Math.min(tile.canvas.height - sy, (dh / scale) * tileScale);
      if (dh > 0 && sh > 0) outCtx.drawImage(tile.canvas, 0, sy, tile.canvas.width, sh, 0, dy, outWidth, dh);
      capturedTo = tileEnd;
    }
    if (capturedTo === 0) throw new Error("The page could not be captured");
    restore();

    // If the page stopped scrolling early (e.g. overflow: hidden), trim unused height.
    let finalCanvas = out;
    const usedHeightPx = Math.max(1, Math.min(outHeight, Math.floor(capturedTo * scale)));
    if (usedHeightPx < outHeight) {
      const trimmed = document.createElement("canvas");
      trimmed.width = outWidth;
      trimmed.height = usedHeightPx;
      const tctx = trimmed.getContext("2d");
      if (tctx) {
        tctx.drawImage(out, 0, 0, outWidth, usedHeightPx, 0, 0, outWidth, usedHeightPx);
        finalCanvas = trimmed;
      }
    }

    return await encodeWithinBudget(finalCanvas, Math.min(outWidth, vw), options.maxBytes, true);
  } finally {
    signal?.removeEventListener("abort", restore);
    restore();
  }
}

export interface BakeOptions {
  /** Image pixels per mark unit. Default: the image's width over the
   *  viewport's, which is right for marks drawn in viewport CSS pixels over a
   *  `captureViewport()` shot. Use 1 for marks in the image's own pixels. */
  scale?: number;
  /** As for a screenshot: a result larger than this is redone at 1x
   *  (`width / scale`). Default 5 MB. */
  maxBytes?: number;
  /** The width of the page in a full-page shot, in CSS pixels, when the marks
   *  are drawn in the page's pixels: sets `scale` from it. The result is kept
   *  within `maxBytes` even below 1x, as the shot itself was. */
  pageWidth?: number;
  /** Optional crop rectangle in mark CSS pixels. Marks are translated by the
   *  crop offset and painted onto the cropped output canvas. Rejects when none
   *  of it is on the image: what was cropped away must not go out. */
  crop?: Box | null;
}

/**
 * Flatten marks (and optional crop) onto an image and return it as a PNG.
 * With no marks and no crop the image comes back as is.
 *
 * This runs once, on the way out of the markup step, rather than on every
 * stroke: the marks are vectors until here, so drawing stays instant and
 * undoable and nothing has to re-rasterise the page.
 */
export async function bakeMarks(
  shot: Blob,
  marks: Mark[],
  { scale: given, maxBytes, pageWidth, crop }: BakeOptions = {},
): Promise<Blob> {
  if (marks.length === 0 && !crop) return shot;

  const bitmap = await createImageBitmap(shot);
  const scale = given ?? bitmap.width / (pageWidth ?? window.innerWidth);
  const fullWidthCss = bitmap.width / scale;
  const fullHeightCss = bitmap.height / scale;

  let sx = 0;
  let sy = 0;
  let sw = bitmap.width;
  let sh = bitmap.height;

  if (crop) {
    const clampedX = Math.max(0, Math.min(fullWidthCss, crop.x));
    const clampedY = Math.max(0, Math.min(fullHeightCss, crop.y));
    const clampedRight = Math.max(clampedX, Math.min(fullWidthCss, crop.x + crop.width));
    const clampedBottom = Math.max(clampedY, Math.min(fullHeightCss, crop.y + crop.height));
    const cropW = clampedRight - clampedX;
    const cropH = clampedBottom - clampedY;
    if (!(cropW > 0 && cropH > 0)) {
      bitmap.close();
      throw new Error("The crop is outside the screenshot");
    }
    sx = Math.min(bitmap.width - 1, Math.floor(clampedX * scale));
    sy = Math.min(bitmap.height - 1, Math.floor(clampedY * scale));
    sw = Math.min(bitmap.width - sx, Math.max(1, Math.round(cropW * scale)));
    sh = Math.min(bitmap.height - sy, Math.max(1, Math.round(cropH * scale)));
  }

  const out = document.createElement("canvas");
  out.width = sw;
  out.height = sh;

  const ctx = out.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("Canvas 2D context unavailable");
  }
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
  bitmap.close();

  const offsetX = sx / scale;
  const offsetY = sy / scale;
  const translated = offsetX !== 0 || offsetY !== 0 ? marks.map((m) => translateMark(m, -offsetX, -offsetY)) : marks;
  const viewport = { width: out.width / scale, height: out.height / scale };

  if (translated.length > 0) {
    ctx.scale(scale, scale);
    paintMarks(ctx, translated, {
      pixelate: (box) => pixelateRegion(ctx, out, box, viewport),
    });
  }
  return encodeWithinBudget(out, Math.max(1, Math.round(viewport.width)), maxBytes, pageWidth !== undefined);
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
export async function pickScreenshot(pending: Promise<Blob> | null, settled: Blob | null): Promise<Blob | null> {
  if (!pending) return settled;
  return (await pending.catch(() => null)) ?? settled;
}

/** Encode `canvas`, redrawn `cssWidth` wide (1x) if it comes out over budget.
 *  When `allowFurtherDownscale` is true (full-page captures), continues scaling
 *  down if 1x still exceeds `maxBytes`. */
async function encodeWithinBudget(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  maxBytes = SCREENSHOT_BUDGET_BYTES,
  allowFurtherDownscale = false,
): Promise<Blob> {
  let blob = await toBlob(canvas);
  if (overBudget(blob.size, canvas.width, cssWidth, maxBytes)) {
    const small = document.createElement("canvas");
    small.width = cssWidth;
    small.height = Math.max(1, Math.round((canvas.height * cssWidth) / canvas.width));
    const ctx = small.getContext("2d");
    if (!ctx) return blob;
    ctx.drawImage(canvas, 0, 0, small.width, small.height);
    blob = await toBlob(small);
  }
  if (!allowFurtherDownscale || blob.size <= maxBytes) return blob;

  // A PNG's size roughly follows its pixels: aim a little under, and go again
  // if that falls short. Over budget, the server would turn the report away.
  let width = Math.min(canvas.width, cssWidth);
  for (let attempt = 0; attempt < 6 && blob.size > maxBytes && width > 1; attempt++) {
    width = Math.max(1, Math.floor(width * Math.min(0.9, Math.sqrt(maxBytes / blob.size) * 0.95)));
    const small = document.createElement("canvas");
    small.width = width;
    small.height = Math.max(1, Math.round((canvas.height * width) / canvas.width));
    const ctx = small.getContext("2d");
    if (!ctx) return blob;
    ctx.drawImage(canvas, 0, 0, small.width, small.height);
    blob = await toBlob(small);
  }
  return blob;
}

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Screenshot encoding failed"))), "image/png");
  });
}
