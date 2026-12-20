// What a host can hold back from a report, beyond the defaults. Everything here
// is opt-in: with no `privacy` option a report is captured exactly as before.

/** Elements left out of recordings entirely (a placeholder of the same size). */
export const BLOCK_CLASS = "rr-block";
/** Elements whose text is masked in recordings. */
export const MASK_CLASS = "rr-mask";
/** Elements whose changes recordings ignore. */
export const IGNORE_CLASS = "rr-ignore";
/** Rich-text editors: whatever is typed into them is the user's input, the
 *  same as a text field's value, so recordings always mask their text. */
export const EDITABLE = '[contenteditable]:not([contenteditable="false"])';

export interface PrivacyOptions {
  /** Mask every piece of text on the page in session recordings, not only
   *  inside `.rr-mask`. Typed input values and rich-text editors are always
   *  masked. */
  maskAllText?: boolean;
  /** A CSS selector whose matches (and their descendants) have their text
   *  masked in session recordings, on top of `.rr-mask`. */
  maskTextSelector?: string;
  /** Apply the same rules to screenshots: `.rr-block` elements are boxed out,
   *  masked text and form field values are covered. Off by default, because
   *  some hosts block heavy elements from recordings only to keep them small. */
  maskScreenshots?: boolean;
}

/** The text-masking part of rrweb's `record()` options: rich-text editors
 *  always, plus what the host asks for. rrweb has no "mask all text" switch;
 *  it checks a node's ancestors against the selector, so `*` covers
 *  everything. */
export function recordMaskOptions(privacy: PrivacyOptions = {}): { maskTextSelector: string } {
  if (privacy.maskAllText) return { maskTextSelector: "*" };
  const selector = [EDITABLE, privacy.maskTextSelector].filter(Boolean).join(", ");
  return { maskTextSelector: selector };
}

/** A box to paint over, in viewport CSS pixels. */
export interface Cover {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Inputs that show what was typed or picked. Buttons and toggles show nothing private. */
const VALUE_INPUT =
  'input:not([type="button"],[type="submit"],[type="reset"],[type="checkbox"],[type="radio"],[type="hidden"],[type="image"],[type="range"],[type="color"])';
const FIELDS = `${VALUE_INPUT}, textarea, select, ${EDITABLE}`;
/** Inputs whose label is their `value` attribute, not a text node: masked
 *  like text, since that is what they show. */
const LABEL_INPUT = 'input[type="button"], input[type="submit"], input[type="reset"]';

/** Everything a screenshot boxes out whole: blocked elements and form fields
 *  (a masked button's label is boxed too, see `screenshotPrivacy`). */
const BOXED = `.${BLOCK_CLASS}, ${FIELDS}`;

/** Subtrees whose text is already covered by a single box. */
const SKIP_SUBTREE = `.${BLOCK_CLASS}, textarea, select, ${EDITABLE}`;

/**
 * The element `node` is drawn inside: the slot it is assigned to, the shadow
 * host for the top level of a shadow root, otherwise its parent element. Null
 * at the top of a document.
 */
export function flatParent(node: Node): Element | null {
  const slot = (node as Element | Text).assignedSlot;
  if (slot) return slot;
  const parent = node.parentNode;
  if (!parent) return null;
  if (parent.nodeType === Node.ELEMENT_NODE) return parent as Element;
  if (parent.nodeType === Node.DOCUMENT_FRAGMENT_NODE) return (parent as ShadowRoot).host ?? null;
  return null;
}

/** How much of an element a screenshot may show. */
export const SHOWN = 0;
/** Its text is masked, line by line; everything else shows. */
export const MASKED = 1;
/** Nothing of it shows: a block, a form field, a masked button. */
export const HIDDEN = 2;
export type ScreenshotPrivacy = typeof SHOWN | typeof MASKED | typeof HIDDEN;

/**
 * Classify elements the way a session recording would treat them, for one
 * capture. Inherited down the rendered (flat) tree, so content in open shadow
 * roots, slotted content and same-origin frames follows the element it is
 * drawn inside. Memoised: build one per capture.
 */
export function screenshotPrivacy(privacy: PrivacyOptions = {}): (el: Element) => ScreenshotPrivacy {
  const masked = [`.${MASK_CLASS}`, privacy.maskTextSelector].filter(Boolean).join(", ");
  const memo = new Map<Element, ScreenshotPrivacy>();
  const of = (el: Element): ScreenshotPrivacy => {
    const known = memo.get(el);
    if (known !== undefined) return known;
    let parent = flatParent(el);
    // A same-origin frame's document is drawn inside the <iframe> element.
    if (!parent && el.ownerDocument !== document) {
      parent = el.ownerDocument.defaultView?.frameElement ?? null;
    }
    let kind: ScreenshotPrivacy = parent ? of(parent) : SHOWN;
    if (kind !== HIDDEN) {
      const text = kind === MASKED || !!privacy.maskAllText || el.matches(masked);
      if (el.matches(BOXED) || (text && el.matches(LABEL_INPUT))) kind = HIDDEN;
      else if (text) kind = MASKED;
    }
    memo.set(el, kind);
    return kind;
  };
  return of;
}

/** What is drawn inside `el`: its shadow root's content if it has one, what
 *  is assigned to a slot (or the slot's fallback), else its children. */
function renderedChildren(el: Element): Node[] {
  if (el.shadowRoot) return Array.from(el.shadowRoot.childNodes);
  if (el.tagName === "SLOT") {
    const assigned = (el as HTMLSlotElement).assignedNodes();
    if (assigned.length > 0) return assigned;
  }
  return Array.from(el.childNodes);
}

/** Every open shadow root on the page, outside `exclude`, nested ones included. */
function openShadowRoots(exclude?: HTMLElement): ShadowRoot[] {
  const roots: ShadowRoot[] = [];
  const visit = (root: Node) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (node) => (node === exclude ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const shadow = (node as Element).shadowRoot;
      if (shadow) {
        roots.push(shadow);
        visit(shadow);
      }
    }
  };
  visit(document.documentElement);
  return roots;
}

/**
 * What a screenshot has to cover to match the recording's rules: blocked
 * elements, form fields and rich-text editors, and the text of masked elements (every text node,
 * with `maskAllText`), in the page and in its open shadow roots. Read from the
 * live page in viewport coordinates, just before it is rasterised. Empty
 * unless `maskScreenshots` is on.
 *
 * Text is covered line by line rather than by its element's box, the way the
 * recording replaces characters rather than whole elements, so the layout
 * around it stays readable.
 *
 * Covers are drawn where things are on screen. A DOM render can place an
 * element elsewhere (sticky and fixed positioning, layout the clone does not
 * reproduce), so the render also hides private content inside the clone
 * itself (`maskClone`); these covers are what make it look covered.
 */
export function screenshotCovers(privacy: PrivacyOptions = {}, exclude?: HTMLElement): Cover[] {
  if (!privacy.maskScreenshots) return [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const covers: Cover[] = [];
  const outside = (el: Element) => !exclude?.contains(el);
  // Covers off the viewport would be painted off the canvas.
  const add = (r: DOMRect) => {
    if (r.width > 0 && r.height > 0 && r.top + r.height > 0 && r.top < vh && r.left + r.width > 0 && r.left < vw) {
      covers.push({ x: r.left, y: r.top, width: r.width, height: r.height });
    }
  };
  const kindOf = screenshotPrivacy(privacy);
  const parentKind = (el: Element) => {
    const parent = flatParent(el);
    return parent ? kindOf(parent) : SHOWN;
  };

  const scopes: ParentNode[] = [document, ...openShadowRoots(exclude)];
  const masked = [`.${MASK_CLASS}`, privacy.maskTextSelector].filter(Boolean).join(", ");
  const textRoots: Element[] = [];
  for (const scope of scopes) {
    for (const el of Array.from(scope.querySelectorAll(`${BOXED}, ${LABEL_INPUT}`))) {
      if (outside(el) && kindOf(el) === HIDDEN && parentKind(el) !== HIDDEN) add(el.getBoundingClientRect());
    }
    if (privacy.maskAllText) continue;
    // Only the outermost masked elements: their walk reaches the rest.
    for (const el of Array.from(scope.querySelectorAll(masked))) {
      if (outside(el) && kindOf(el) === MASKED && parentKind(el) === SHOWN) textRoots.push(el);
    }
  }
  if (privacy.maskAllText && document.body) textRoots.push(document.body);

  // Every line of text drawn inside each root: through open shadow roots and
  // slots, as the page renders it, but not into boxed-out subtrees.
  const range = document.createRange();
  const coverText = (node: Node) => {
    if (!node.textContent?.trim()) return;
    range.selectNodeContents(node);
    for (const r of Array.from(range.getClientRects())) add(r);
  };
  for (const root of textRoots) {
    const stack: Node[] = [root];
    for (let node = stack.pop(); node; node = stack.pop()) {
      if (node.nodeType === Node.TEXT_NODE) {
        coverText(node);
        continue;
      }
      if (node.nodeType === Node.ELEMENT_NODE && (node === exclude || (node as Element).matches(SKIP_SUBTREE)))
        continue;
      const children =
        node.nodeType === Node.ELEMENT_NODE ? renderedChildren(node as Element) : Array.from(node.childNodes);
      for (const child of children) stack.push(child);
    }
  }
  return covers;
}

const TRANSPARENT_TEXT = [
  "color",
  "-webkit-text-fill-color",
  "-webkit-text-stroke-color",
  "text-decoration-color",
  "text-emphasis-color",
  "caret-color",
];
const SVG_TEXT = new Set(["text", "tspan", "textPath"]);

/**
 * Hide private content inside a cloned element before it is rasterised, as
 * `kind` (its source's `screenshotPrivacy`) asks: a `HIDDEN` element draws
 * nothing, a `MASKED` one draws no glyphs. Layout is untouched, so the rest
 * of the shot is unchanged, and nothing private is drawn even where the clone
 * lays out differently from the live page and a cover misses.
 */
export function maskClone(clone: Element, kind: ScreenshotPrivacy): void {
  const style = (clone as HTMLElement | SVGElement).style as CSSStyleDeclaration | undefined;
  if (kind === SHOWN || !style) return;
  if (kind === HIDDEN) {
    style.setProperty("visibility", "hidden", "important");
    return;
  }
  for (const prop of TRANSPARENT_TEXT) style.setProperty(prop, "transparent", "important");
  style.setProperty("text-shadow", "none", "important");
  // A background clipped to the text draws the glyphs' shapes.
  const clip = `${style.getPropertyValue("background-clip")} ${style.getPropertyValue("-webkit-background-clip")}`;
  if (clip.includes("text") || clone.classList.contains("______background-clip--text")) {
    style.setProperty("background-image", "none", "important");
    style.setProperty("background-color", "transparent", "important");
  }
  if (SVG_TEXT.has(clone.localName)) {
    style.setProperty("fill", "transparent", "important");
    style.setProperty("stroke", "transparent", "important");
  }
}

/** Paint `covers` onto a viewport shot taken at `scale`. */
export function paintCovers(ctx: CanvasRenderingContext2D, covers: Cover[], scale: number): void {
  if (covers.length === 0) return;
  ctx.save();
  ctx.fillStyle = "#8b8d98";
  for (const c of covers) {
    // Whole pixels, rounded outward: a cover edge on a fractional pixel is
    // antialiased, and a half-covered row lets the content under it bleed through.
    const left = Math.floor(c.x * scale);
    const top = Math.floor(c.y * scale);
    ctx.fillRect(left, top, Math.ceil((c.x + c.width) * scale) - left, Math.ceil((c.y + c.height) * scale) - top);
  }
  ctx.restore();
}
