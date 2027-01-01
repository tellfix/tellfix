import type { eventWithTime } from "rrweb";
import { MASK_CLASS, recordMaskOptions, type PrivacyOptions } from "./privacy.ts";
import { isSecretName, REDACTED, redactAssetUrl, redactSecrets, redactUrl } from "./redact.ts";
import { RECOVERY_WORDS, replaceRecoveryCodes } from "./secret-shape.ts";
import { closestAcross } from "./selector.ts";

// The last look at a recording's events before they are kept, in the
// customer's page. rrweb masks typed values and masked text, and leaves the
// rest as it found it: addresses with tokens in them, a masked button's
// `title`, a hidden field's value. All of that goes here, from the page's
// first snapshot and from every change after it.
//
// It runs on every event, so the common ones (the mouse moving, scrolling)
// cost one comparison, and an attribute that can't hold a secret one lookup.

/** rrweb's `EventType` and `IncrementalSource` numbers. A type-only import
 *  keeps rrweb out of the loader chunk, so they are written here. */
export const FULL_SNAPSHOT_EVENT = 2;
const INCREMENTAL_EVENT = 3;
export const META_EVENT = 4;
const MUTATION = 0;
const INPUT = 5;
const STYLE_DECLARATION = 13;
/** rrweb's `NodeType` numbers. */
const ELEMENT = 2;
const TEXT = 3;
const COMMENT = 5;

type Attributes = Record<string, unknown>;
/** A node as rrweb writes it down. */
interface Recorded {
  type: number;
  id: number;
  tagName?: string;
  attributes?: Attributes;
  childNodes?: Recorded[];
  textContent?: string;
}
interface Mutation {
  texts: { id: number; value: string | null }[];
  attributes: { id: number; attributes: Attributes }[];
  adds: { parentId: number; node: Recorded }[];
}

/** What an attribute holds, for those whose name says it. */
type Kind = "skip" | "url" | "srcset" | "style" | "words";
const KINDS = new Map<string, Kind>();
const kinds = (kind: Kind, names: string) => {
  for (const name of names.split(" ")) KINDS.set(name, kind);
};
// Drawing and layout, which can be long and never hold a secret.
kinds(
  "skip",
  "class id d points transform viewbox viewBox width height type rel role lang dir for name media sizes integrity fill stroke _cssText rr_dataURL rr_width rr_height data-rr-is-password",
);
kinds("url", "href src action formaction poster xlink:href data background cite ping longdesc rr_src manifest");
kinds("srcset", "srcset imagesrcset");
kinds("style", "style");
// Words a person reads or hears, as much as the page's text is.
kinds(
  "words",
  "title alt placeholder label summary aria-label aria-description aria-placeholder aria-roledescription aria-valuetext aria-braillelabel aria-brailleroledescription",
);
/** The same words where libraries keep them, often drawn by the stylesheet. */
const DATA_WORDS =
  /^data-(?:.+-)?(?:title|label|tooltip|tip|content|text|caption|placeholder|description|name|email|user)$/;
/** What a copy button copies. */
const COPIED = /clipboard|copy|code/;
/** Files the replay loads again. */
const LOADED_TAGS = new Set([
  "img",
  "source",
  "video",
  "audio",
  "track",
  "embed",
  "input",
  "image",
  "feimage",
  "use",
  "object",
]);
const LOADED_RELS = /stylesheet|icon|preload|prefetch|manifest/i;
/** `<meta>` names whose content sets how the page is drawn. */
const DRAWN_META = /^(?:viewport|color-scheme|theme-color|referrer|robots|generator)$/i;
/** How far around a code to look for what it is, and how much text a box of
 *  codes has at most. Never as far as the whole page: a link to "Backup codes"
 *  in its menu says nothing about the order numbers beside it. */
const NEARBY_LEVELS = 6;
const NEARBY_CHARS = 800;
const WHOLE_PAGE = /^(?:body|main|html)$/i;

const stars = (text: string): string => text.replace(/\S/g, "*");

const redactStyleUrls = (css: string): string =>
  css.includes("url(")
    ? css.replace(/url\((\s*["']?)([^"')]+)/g, (_, open: string, url: string) => `url(${open}${redactAssetUrl(url)}`)
    : css;

const redactSrcset = (srcset: string): string =>
  srcset.replace(/\S+/g, (part) => (/[/?]/.test(part) ? redactAssetUrl(part) : part));

/** The text in `el`, stopping once it is past `max` characters. */
function textUpTo(el: Node, max: number): string {
  let text = "";
  const walker = (el.ownerDocument ?? document).createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && text.length <= max; node = walker.nextNode()) text += `${node.nodeValue} `;
  return text;
}

/**
 * Takes the secrets out of a recording's events, in place, and masks what
 * rrweb leaves readable in masked elements. `nodeOf` finds the live element
 * behind an id in the recording (`record.mirror.getNode`): an event says
 * what changed, and only the page says what that was inside.
 */
export function eventScrubber(
  privacy: PrivacyOptions = {},
  nodeOf: (id: number) => Node | null = () => null,
): (event: eventWithTime) => void {
  const maskAll = !!privacy.maskAllText;
  const maskSelector = `.${MASK_CLASS}, ${recordMaskOptions(privacy).maskTextSelector}`;
  /** Whether an element is about recovery codes, for one event: a list of
   *  them asks about the same few elements every time. */
  let about = new Map<Node, boolean | null>();

  const elementOf = (id: number): Element | null => {
    const node = nodeOf(id);
    return node?.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);
  };

  /** Whether `el` is in a masked element, through shadow roots and out of
   *  same-origin frames. A selector the host mistyped masks everything. */
  const inMasked = (from: Element | null): boolean => {
    try {
      for (let el = from; el; el = el.ownerDocument.defaultView?.frameElement ?? null) {
        if (closestAcross(el, maskSelector)) return true;
      }
      return false;
    } catch {
      return true;
    }
  };

  /** Whether the text around `node` says it is about recovery codes. */
  const aboutRecovery = (node: Node | null): boolean => {
    let el = node;
    for (let level = 0; el && level < NEARBY_LEVELS; level++, el = el.parentNode) {
      if (WHOLE_PAGE.test(el.nodeName)) return false;
      let known = about.get(el);
      if (known === undefined) {
        const text = textUpTo(el, NEARBY_CHARS);
        // null: more text than a box of codes has, and so has all around it
        known = text.length > NEARBY_CHARS ? null : RECOVERY_WORDS.test(text);
        about.set(el, known);
      }
      if (known !== false) return known === true;
    }
    return false;
  };

  const scrubText = (text: string, id: number): string => {
    if (text.length < 8) return text;
    const out = redactSecrets(text);
    if (!/\d|[A-Z]{3}-[A-Z]{3}/.test(out)) return out;
    const hidden = replaceRecoveryCodes(out, REDACTED);
    return hidden !== out && (RECOVERY_WORDS.test(out) || aboutRecovery(nodeOf(id))) ? hidden : out;
  };

  const scrubAttributes = (tag: string, attrs: Attributes, id: number, inherited: boolean): void => {
    let masked: boolean | undefined = inherited || undefined;
    const isMasked = () => (masked ??= inMasked(elementOf(id)));
    /** Another attribute of the element; a change brings only its own. */
    const other = (name: string): string => {
      const value = attrs[name] ?? elementOf(id)?.getAttribute(name);
      return typeof value === "string" ? value : "";
    };
    for (const name of Object.keys(attrs)) {
      const value = attrs[name];
      const kind = KINDS.get(name);
      if (kind === "skip" || !value) continue;
      if (typeof value !== "string") {
        if (kind === "style" && typeof value === "object") scrubStyle(value as Attributes);
        continue;
      }
      if (kind === "url") {
        if (/^(?:mailto|tel|sms):/i.test(value)) {
          // the address or number the masked words spell out
          if (isMasked()) attrs[name] = value.replace(/:.*/s, `:${REDACTED}`);
          continue;
        }
        const loaded =
          tag === "link"
            ? LOADED_RELS.test(other("rel"))
            : LOADED_TAGS.has(tag) || name === "poster" || name === "background";
        attrs[name] = loaded ? redactAssetUrl(value) : redactUrl(value);
      } else if (kind === "srcset") attrs[name] = redactSrcset(value);
      else if (kind === "style") attrs[name] = redactStyleUrls(value);
      else if (kind === "words") attrs[name] = isMasked() ? stars(value) : scrubText(value, id);
      else if (name === "srcdoc") {
        // the frame's page is in the recording on its own, scrubbed like this one
        attrs[name] = "";
      } else if (name === "value") {
        if (tag === "input") {
          const type = other("type").toLowerCase();
          // rrweb's "all inputs" leaves these two out
          if (type === "hidden" || type === "file") attrs[name] = stars(value);
          else if (/^(?:button|submit|reset)$/.test(type) && isMasked()) attrs[name] = stars(value);
        } else if ((tag === "option" || tag === "button") && isMasked()) attrs[name] = stars(value);
        else attrs[name] = redactSecrets(value);
      } else if (name === "content" && tag === "meta") {
        const key = other("name") || other("property");
        if (isSecretName(key)) attrs[name] = REDACTED;
        else if (/^(?:https?:\/)?\/\S*$/.test(value)) attrs[name] = redactUrl(value);
        else if (key && !DRAWN_META.test(key) && isMasked()) attrs[name] = stars(value);
        else attrs[name] = redactSecrets(value);
      } else if (value.length > 5 && isSecretName(name)) attrs[name] = REDACTED;
      else if (DATA_WORDS.test(name) && isMasked()) attrs[name] = stars(value);
      else if (/^(?:https?:\/)?\/\S*$/.test(value)) {
        attrs[name] = name.includes("src") ? redactAssetUrl(value) : redactUrl(value);
      } else if (COPIED.test(name)) attrs[name] = scrubText(value, id);
      else attrs[name] = redactSecrets(value);
    }
  };

  /** A style as its changed properties: `{ color: "red" }`, or
   *  `["red", "important"]`, or false for one taken away. */
  const scrubStyle = (style: Attributes): void => {
    for (const name of Object.keys(style)) {
      const value = style[name];
      if (typeof value === "string") style[name] = redactStyleUrls(value);
      else if (Array.isArray(value) && typeof value[0] === "string") value[0] = redactStyleUrls(value[0]);
    }
  };

  /** `masked`: the node is inside a masked element, as far as the recording
   *  itself tells; the page is asked about the rest. */
  const scrubNode = (node: Recorded, parentTag: string, inherited: boolean): void => {
    let masked = inherited;
    let tag = "";
    if (node.type === ELEMENT) {
      tag = (node.tagName ?? "").toLowerCase();
      const attrs = node.attributes;
      if (attrs) {
        const classes = attrs.class;
        masked ||=
          typeof classes === "string" && classes.includes(MASK_CLASS) && classes.split(/\s+/).includes(MASK_CLASS);
        scrubAttributes(tag, attrs, node.id, masked);
      }
    } else if ((node.type === TEXT || node.type === COMMENT) && node.textContent && parentTag !== "style") {
      node.textContent = masked ? stars(node.textContent) : scrubText(node.textContent, node.id);
    }
    if (node.childNodes) for (const child of node.childNodes) scrubNode(child, tag, masked);
  };

  /** Whether text that changed is masked where rrweb doesn't look: it stops
   *  at a shadow root, and at a frame's document. */
  const maskedAcross = (id: number): boolean => {
    const node = nodeOf(id);
    const root = node?.getRootNode();
    return !!node && root !== document && inMasked(node.parentElement ?? (root as ShadowRoot).host ?? null);
  };

  const scrubMutation = (change: Mutation): void => {
    for (const { node, parentId } of change.adds) {
      const text = node.type === TEXT;
      scrubNode(node, text ? (elementOf(parentId)?.localName ?? "") : "", maskAll || (text && maskedAcross(node.id)));
    }
    for (const text of change.texts) {
      if (!text.value || elementOf(text.id)?.localName === "style") continue;
      text.value = maskAll || maskedAcross(text.id) ? stars(text.value) : scrubText(text.value, text.id);
    }
    for (const { id, attributes } of change.attributes) {
      scrubAttributes(elementOf(id)?.localName.toLowerCase() ?? "", attributes, id, maskAll);
    }
  };

  return (event) => {
    const type = event.type as number;
    if (!event.data) return;
    if (type === INCREMENTAL_EVENT) {
      const data = event.data as { source: number; id?: number; text?: string; set?: Attributes };
      if (data.source === MUTATION) scrubMutation(event.data as unknown as Mutation);
      else if (data.source === INPUT && data.text && data.id !== undefined) {
        const el = elementOf(data.id);
        const kind = el?.localName === "input" ? el.getAttribute("type")?.toLowerCase() : undefined;
        if (kind === "hidden" || kind === "file") data.text = stars(data.text);
      } else if (data.source === STYLE_DECLARATION && data.set) scrubStyle(data.set);
    } else if (type === FULL_SNAPSHOT_EVENT) {
      const { node } = event.data as unknown as { node?: Recorded };
      if (node) scrubNode(node, "", maskAll);
    } else if (type === META_EVENT) {
      // the same scrub as the report's own URL
      const data = event.data as { href?: unknown };
      if (typeof data.href === "string") data.href = redactUrl(data.href);
    } else return;
    if (about.size > 0) about = new Map();
  };
}
