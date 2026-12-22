import type { ComponentInfo } from "@tellfix/shared";

/** Tellfix's own UI, and the host's buttons that open it. */
const OWN_UI = "[data-tellfix],[data-tellfix-host],[data-tellfix-root],[data-tellfix-highlight]";

/** Whether `el` is in Tellfix's own UI. The widget renders in a shadow root,
 *  which `closest()` doesn't leave, so the walk goes on from each root's
 *  host. */
export function ownUi(el: Element): boolean {
  return closestAcross(el, OWN_UI) !== null;
}

/** The element whose shadow root `el` is in, if it is in one. */
export function shadowHost(el: Element): Element | null {
  const root = el.getRootNode();
  return typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot ? root.host : null;
}

/** `el.closest(selector)`, going on from each shadow root's host. */
export function closestAcross(el: Element, selector: string): Element | null {
  for (let node: Element | null = el; node; node = shadowHost(node)) {
    const found = node.closest(selector);
    if (found) return found;
  }
  return null;
}

/** The host-page element under a viewport point. `exclude` (the UI's own host
 *  element) and everything in it are skipped, so the answer is never the
 *  widget itself. The widget pins its host's `visibility` against the page's
 *  CSS, so hiding it for the lookup would not work; the stack under the point
 *  is read past it instead. */
export function elementAt(x: number, y: number, exclude?: HTMLElement): Element | null {
  if (!exclude) return document.elementFromPoint(x, y);
  if (typeof document.elementsFromPoint === "function") {
    return document.elementsFromPoint(x, y).find((el) => !exclude.contains(el)) ?? null;
  }
  // no elementsFromPoint (older engines, jsdom): hide it for the lookup
  const prev = exclude.style.visibility;
  exclude.style.visibility = "hidden";
  const el = document.elementFromPoint(x, y);
  exclude.style.visibility = prev;
  return el;
}

/** A viewport rectangle: a drawn mark's bounds, or an element's client rect. */
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How much of an element has to lie inside a drawn box for the box to be
 *  "around" it. Not all of it: a box drawn in a hurry clips the edges of what
 *  it means to circle. Well over half, so a neighbour the box only grazes
 *  doesn't drag the answer up to a common ancestor. */
const ENCLOSED = 0.75;

/** Share of `r`'s area that lies inside `box`; 0 for an empty `r`. */
function insideShare(r: Rect, box: Rect): number {
  const area = r.width * r.height;
  if (area <= 0) return 0;
  const w = Math.min(r.x + r.width, box.x + box.width) - Math.max(r.x, box.x);
  const h = Math.min(r.y + r.height, box.y + box.height) - Math.max(r.y, box.y);
  return w > 0 && h > 0 ? (w * h) / area : 0;
}

/** Whether `r` covers all of `box`. */
function covers(r: Rect, box: Rect): boolean {
  return r.x <= box.x && r.y <= box.y && r.x + r.width >= box.x + box.width && r.y + r.height >= box.y + box.height;
}

function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/** Whether the user can see `el`, where the browser can tell us. */
function shown(el: Element): boolean {
  return el.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ?? true;
}

/** Most viewport points sampled inside a drawn box so lookup stays O(1) in DOM size. */
const MAX_GRID_SAMPLES = 64;
/** Target spacing between sample points on small boxes so inline controls are hit. */
const MIN_GRID_STEP = 16;

/** Adaptive grid dimensions covering `width × height` with at most `MAX_GRID_SAMPLES` points. */
function gridDimensions(width: number, height: number): [cols: number, rows: number] {
  const rawCols = Math.max(1, Math.ceil(width / MIN_GRID_STEP));
  const rawRows = Math.max(1, Math.ceil(height / MIN_GRID_STEP));
  if (rawCols * rawRows <= MAX_GRID_SAMPLES) return [rawCols, rawRows];
  const scale = Math.sqrt(MAX_GRID_SAMPLES / (rawCols * rawRows));
  const cols = Math.max(1, Math.min(rawCols, MAX_GRID_SAMPLES, Math.floor(rawCols * scale)));
  const rows = Math.max(1, Math.min(rawRows, Math.floor(MAX_GRID_SAMPLES / cols)));
  return [cols, rows];
}

/** Whether `el` is what the user sees where it sits: the point at its centre
 *  lands on it or on something inside it, not on a layer drawn over it (a
 *  fixed header, a modal) or on what shows where a box clipping it (a
 *  collapsed panel, a scroller, an off-screen skip link) cuts it off. Its
 *  rectangle alone says neither. */
function onTop(el: Element, r: Rect, exclude?: HTMLElement): boolean {
  const hit = elementAt(r.x + r.width / 2, r.y + r.height / 2, exclude);
  return hit !== null && (hit === el || el.contains(hit));
}

/** The deepest element that contains every one of `els`. */
function commonAncestor(els: Element[]): Element | null {
  let common: Element | null = els[0] ?? null;
  for (const el of els.slice(1)) {
    while (common && !common.contains(el)) common = common.parentElement;
  }
  return common;
}

/**
 * The host-page element a box drawn over the viewport is about.
 *
 * The elements the box encloses decide it: their deepest common ancestor, so
 * a box around one link names the link and a box around a card's title and
 * button names the card. Only what the user can see counts: an element hidden
 * under another layer or clipped away is not inside the box, whatever its
 * rectangle says. Only when it encloses nothing (a box drawn inside an image,
 * or over part of a paragraph with no word of it marked up on its own) does
 * the point under its middle count, climbed to the smallest element that
 * covers the whole box.
 *
 * The middle alone can't be trusted: a box drawn around a small inline link
 * usually has its middle a few pixels off the link's glyphs, on whatever
 * holds it - on a sparse page, `<body>`. `exclude` (the UI's own host
 * element) is never an answer.
 */
export function elementIn(box: Rect, exclude?: HTMLElement): Element | null {
  const top = document.body;
  const root = document.documentElement;
  const seen = new Set<Element>();
  const rects = new Map<Element, Rect>();
  const enclosed: Element[] = [];

  const cachedRect = (el: Element): Rect => {
    let r = rects.get(el);
    if (!r) {
      r = rectOf(el);
      rects.set(el, r);
    }
    return r;
  };

  // When elementsFromPoint is unavailable, hide `exclude` once around the
  // entire pass rather than toggling visibility per sample point.
  const hideExclude = Boolean(exclude && typeof document.elementsFromPoint !== "function");
  const prevVisibility = hideExclude && exclude ? exclude.style.visibility : "";
  if (hideExclude && exclude) exclude.style.visibility = "hidden";
  const probeExclude = hideExclude ? undefined : exclude;

  const inspectAncestors = (hit: Element | null) => {
    for (let cur = hit; cur && cur !== top && cur !== root; cur = cur.parentElement) {
      if (seen.has(cur)) break;
      seen.add(cur);
      if (exclude?.contains(cur)) continue;
      const r = cachedRect(cur);
      if (insideShare(r, box) >= ENCLOSED && shown(cur) && onTop(cur, r, probeExclude)) {
        enclosed.push(cur);
      }
    }
  };

  try {
    const vw = typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : Infinity;
    const vh = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : Infinity;
    const x0 = Math.max(0, box.x);
    const y0 = Math.max(0, box.y);
    const x1 = Math.min(box.x + box.width, vw);
    const y1 = Math.min(box.y + box.height, vh);

    if (x1 > x0 && y1 > y0) {
      const w = x1 - x0;
      const h = y1 - y0;
      const [cols, rows] = gridDimensions(w, h);
      for (let row = 0; row < rows; row++) {
        const py = y0 + ((row + 0.5) * h) / rows;
        for (let col = 0; col < cols; col++) {
          const px = x0 + ((col + 0.5) * w) / cols;
          inspectAncestors(elementAt(px, py, probeExclude));
        }
      }
    }

    if (enclosed.length > 0) return commonAncestor(enclosed);

    let el = elementAt(box.x + box.width / 2, box.y + box.height / 2, probeExclude);
    if (el && exclude?.contains(el)) return null;
    while (el && el !== top && el !== root && !covers(cachedRect(el), box)) {
      el = el.parentElement;
    }
    return el && exclude?.contains(el) ? null : el;
  } finally {
    if (hideExclude && exclude) exclude.style.visibility = prevVisibility;
  }
}

/** Best-effort CSS path to an element (id wins; else tag + :nth-of-type, depth ≤ 5). */
export function cssPath(el: Element | null): string | undefined {
  if (!el) return undefined;
  const parts: string[] = [];
  let node: Element | null = el;

  while (node && node.nodeType === 1 && parts.length < 5) {
    const current: Element = node;
    let sel = current.nodeName.toLowerCase();
    if (current.id) {
      const id = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(current.id) : current.id;
      parts.unshift(`${sel}#${id}`);
      break;
    }
    const parent: HTMLElement | null = current.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter((c) => c.nodeName === current.nodeName);
      if (siblings.length > 1) {
        sel += `:nth-of-type(${siblings.indexOf(current) + 1})`;
      }
    }
    parts.unshift(sel);
    node = parent;
  }

  return parts.join(" > ") || undefined;
}

// React keeps a "fiber" on every DOM node it renders. Its fields are React's
// internals, not an API: every one is optional here and checked before use,
// and anything unexpected means no component rather than an error.
interface Fiber {
  type?: unknown;
  return?: Fiber | null;
  /** The component that rendered this one in its JSX (dev builds). From
   *  React 19 it can also be a server component's info, with `name` and
   *  `owner`. */
  _debugOwner?: Fiber | null;
  owner?: Fiber | null;
  name?: unknown;
  /** Where the JSX is written: React 16 to 18 dev builds. */
  _debugSource?: { fileName?: unknown; lineNumber?: unknown; columnNumber?: unknown } | null;
  /** The stack where the JSX ran: React 19 dev builds. */
  _debugStack?: { stack?: unknown } | null;
}

/** Most component names kept, innermost first. */
const MAX_COMPONENTS = 6;
/** How far up the DOM to look for a node React rendered. */
const MAX_DOM_HOPS = 10;
/** A cap on any walk, in case React's links ever form a loop. */
const MAX_STEPS = 500;

function fiberOf(el: Element): Fiber | undefined {
  for (const key of Object.keys(el)) {
    // React 17 and later, then React 16.
    if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) {
      const fiber = (el as unknown as Record<string, unknown>)[key];
      return fiber && typeof fiber === "object" ? (fiber as Fiber) : undefined;
    }
  }
  return undefined;
}

/** A component's name, looking through `memo` and `forwardRef`; undefined
 *  for DOM elements, fragments, contexts and the like. */
function nameOf(type: unknown, depth = 0): string | undefined {
  if (depth > 3 || !type || (typeof type !== "function" && typeof type !== "object")) return undefined;
  const t = type as { displayName?: unknown; name?: unknown; render?: unknown; type?: unknown };
  if (typeof type === "object" && t.render === undefined && t.type === undefined) return undefined;
  if (typeof t.displayName === "string" && t.displayName) return t.displayName.slice(0, 100);
  if (typeof type === "function") return typeof t.name === "string" && t.name ? t.name.slice(0, 100) : undefined;
  return nameOf(t.render, depth + 1) ?? nameOf(t.type, depth + 1);
}

/** Names innermost first: the JSX owners in a dev build, else the
 *  components above the node in the tree. */
function componentNames(host: Fiber): string[] {
  const names: string[] = [];
  const add = (name: string | undefined) => {
    if (name && names.at(-1) !== name) names.push(name);
  };
  let owner = host._debugOwner;
  if (owner) {
    for (let i = 0; owner && i < MAX_STEPS && names.length < MAX_COMPONENTS; i++) {
      add(nameOf(owner.type) ?? (typeof owner.name === "string" ? owner.name.slice(0, 100) : undefined));
      owner = owner._debugOwner ?? owner.owner;
    }
    return names;
  }
  let fiber = host.return;
  for (let i = 0; fiber && i < MAX_STEPS && names.length < MAX_COMPONENTS; i++) {
    add(nameOf(fiber.type));
    fiber = fiber.return;
  }
  return names;
}

/** A file as the dev server serves it, without origin, query or the
 *  developer's own folders: `src/billing/Card.tsx`. */
function cleanFile(raw: string): string {
  let file = raw
    .replace(/[?#].*$/, "")
    .replace(/^[a-z][\w+.-]*:\/\/[^/]*/i, "") // origin, or webpack-internal://
    .replace(/^\/\([^)]*\)/, "") // webpack's (app-pages-browser) layer
    .replaceAll("\\", "/");
  const root = file.search(/\/(?:src|app|pages)\//);
  if (root >= 0) file = file.slice(root + 1);
  else
    file = file
      .split("/")
      .filter((part) => part && part !== ".")
      .slice(-3)
      .join("/");
  return file.replace(/^\.\//, "").slice(0, 300);
}

/** The first frame of a stack that is the app's own code, not React's. */
function sourceFromStack(stack: string): ComponentInfo["source"] {
  for (const frame of stack.split("\n").slice(0, 30)) {
    const text = frame.trim();
    // V8: `at Name (url:1:2)` or `at url:1:2`; Firefox and Safari: `Name@url:1:2`.
    const open = text.indexOf(" (");
    const where = text.startsWith("at ")
      ? open >= 0 && text.endsWith(")")
        ? text.slice(open + 2, -1)
        : text.slice(3)
      : text.slice(text.indexOf("@") + 1);
    const [, url, line, column] = /^(.+):(\d+):(\d+)$/.exec(where) ?? [];
    if (!url || /node_modules|react-(?:dom|jsx)|jsx-(?:dev-)?runtime|\breact\.(?:development|production)/.test(url)) {
      continue;
    }
    return { file: cleanFile(url), line: Number(line), column: Number(column) };
  }
  return undefined;
}

function sourceOf(host: Fiber): ComponentInfo["source"] {
  const s = host._debugSource;
  if (s && typeof s.fileName === "string" && typeof s.lineNumber === "number") {
    return {
      file: cleanFile(s.fileName),
      line: s.lineNumber,
      ...(typeof s.columnNumber === "number" && { column: s.columnNumber }),
    };
  }
  const stack = host._debugStack?.stack;
  return typeof stack === "string" ? sourceFromStack(stack) : undefined;
}

/** The React component an element belongs to, outermost name first, and in a
 *  development build where its JSX is written. Undefined on a page React
 *  didn't render, and never throws: it reads React's internals, which no
 *  release promises to keep. */
export function componentPath(el: Element | null): ComponentInfo | undefined {
  try {
    let host: Fiber | undefined;
    let node = el;
    for (let hops = 0; node && !host && hops < MAX_DOM_HOPS; hops++) {
      host = fiberOf(node);
      node = node.parentElement;
    }
    if (!host) return undefined;
    const stack = componentNames(host).reverse();
    const source = sourceOf(host);
    if (stack.length === 0 && !source) return undefined;
    return { stack, ...(source && { source }) };
  } catch {
    return undefined;
  }
}
