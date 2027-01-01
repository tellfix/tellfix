import type { PageComment, Region } from "@tellfix/shared";
import { BLOCK_CLASS, EDITABLE, MASK_CLASS, type PrivacyOptions } from "./privacy.ts";
import { redactSecrets } from "./redact.ts";
import { closestAcross, cssPath } from "./selector.ts";

/** What a comment on the live page is about: an element the user clicked, or
 *  page text they selected. */
export type CommentTarget = Element | Range;

/** The longest quote a comment carries; the rest is cut with an ellipsis. */
export const QUOTE_MAX = 500;
/** The most of an element's own text its name carries. */
const NAME_TEXT_MAX = 40;

/** Form fields and editors: what is in them is the user's input, which
 *  reports never carry as text. */
const FIELD = `input, textarea, select, ${EDITABLE}`;

/** Elements whose text is code, not words on the page. */
const UNSEEN = "script, style, noscript, template";

/** Where the comment points, as a report carries it. */
export interface Pointed {
  /** The element: the one clicked, or the one holding the selection. */
  element: Element;
  /** Its box in viewport coordinates, and its CSS path. */
  region: Region;
  comment: PageComment;
}

/**
 * Whether the page's text inside `el` is held back from reports by the same
 * rules recordings and masked screenshots follow: `.rr-mask` and `.rr-block`,
 * the host's `maskTextSelector` (or `maskAllText`), and form fields and
 * editors, always. A mask on a web component covers its shadow root. A
 * selector the host mistyped hides everything rather than nothing.
 */
export function textHidden(el: Element, privacy: PrivacyOptions = {}): boolean {
  if (privacy.maskAllText) return true;
  const masked = [`.${MASK_CLASS}`, `.${BLOCK_CLASS}`, FIELD, privacy.maskTextSelector].filter(Boolean).join(", ");
  try {
    return closestAcross(el, masked) !== null;
  } catch {
    return true;
  }
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** The start of `el`'s text, at least `max` characters of it when it has
 *  that many, leaving out every part that is hidden. Stops reading there, so
 *  naming a big container doesn't walk the whole page. */
function shownText(el: Element, privacy: PrivacyOptions, max: number): string {
  let text = "";
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && text.length <= max; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent && !parent.closest(UNSEEN) && !textHidden(parent, privacy))
      text = squash(`${text} ${node.textContent ?? ""}`);
  }
  return text;
}

/** What an element says, at least `max` characters of it when it has that
 *  many: its label, or else its text, without the secrets a recording hides
 *  too. Empty when that is hidden. */
export function elementWords(el: Element, privacy: PrivacyOptions, max: number): string {
  if (textHidden(el, privacy)) return "";
  return redactSecrets(
    squash(el.getAttribute("aria-label") ?? "") ||
      squash(el.getAttribute("alt") ?? "") ||
      squash(el.getAttribute("title") ?? "") ||
      shownText(el, privacy, max),
  );
}

/** A short name for an element that a person, or an agent, can find it by:
 *  its tag (and role), and what it says unless that is hidden. */
export function elementName(el: Element, privacy: PrivacyOptions = {}): string {
  const tag = el.tagName.toLowerCase();
  const role = el.getAttribute("role");
  const head = role && role !== tag ? `${tag}[role=${role}]` : tag;
  const said = elementWords(el, privacy, NAME_TEXT_MAX);
  return said ? `${head} "${clip(said, NAME_TEXT_MAX)}"` : head;
}

/** Whether any part of the selection runs through hidden text or a field. */
function rangeHidden(range: Range, root: Element, privacy: PrivacyOptions): boolean {
  if (textHidden(root, privacy)) return true;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    if (el && textHidden(el, privacy)) return true;
  }
  return false;
}

const isRange = (target: CommentTarget): target is Range => !("nodeType" in target);

/**
 * What a comment on `target` is about: the element, its box and CSS path,
 * its name, and for a selection the text selected. Text the masking rules
 * hold back is never quoted or named. Null for a selection with no element
 * around it.
 */
export function pointAt(target: CommentTarget, privacy: PrivacyOptions = {}): Pointed | null {
  let element: Element | null;
  let quote: string | undefined;
  if (isRange(target)) {
    const common = target.commonAncestorContainer;
    element = common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement;
    if (!element) return null;
    const said = squash(target.toString());
    if (said && !rangeHidden(target, element, privacy)) quote = clip(redactSecrets(said), QUOTE_MAX);
  } else {
    element = target;
  }
  // jsdom has no layout for a Range; a browser always does.
  const r =
    typeof target.getBoundingClientRect === "function"
      ? target.getBoundingClientRect()
      : element.getBoundingClientRect();
  return {
    element,
    region: {
      x: r.left,
      y: r.top,
      width: r.width,
      height: r.height,
      selector: cssPath(element),
    },
    comment: { ...(quote && { quote }), element: elementName(element, privacy) },
  };
}
