import { detectRasterImageMime } from "@tellfix/server";

/** Maximum uploaded logo size in bytes (256 KB). */
export const LOGO_MAX_BYTES = 256 * 1024;

export type LogoMime = "image/png" | "image/webp" | "image/svg+xml";

export const LOGO_EXT: Record<LogoMime, string> = {
  "image/png": "png",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

export interface ValidatedLogo {
  bytes: Uint8Array;
  mime: LogoMime;
  ext: string;
}

/**
 * Validates and sanitizes an uploaded project logo (PNG, WebP, or SVG) up to
 * 256 KB. Raster images are verified by magic bytes; SVG documents are
 * sanitized to strip scripts, event handlers, foreign objects, animations, and
 * external/active URL references. Returns an error message on failure.
 */
export function validateAndSanitizeLogo(
  bytes: Uint8Array,
  declaredMime?: string,
): { ok: true; logo: ValidatedLogo } | { ok: false; error: string } {
  if (bytes.byteLength === 0) {
    return { ok: false, error: "Logo file is empty." };
  }
  if (bytes.byteLength > LOGO_MAX_BYTES) {
    return { ok: false, error: "Logo must be 256 KB or smaller." };
  }

  const raster = detectRasterImageMime(bytes);
  if (raster === "image/png" || raster === "image/webp") {
    return {
      ok: true,
      logo: { bytes, mime: raster, ext: LOGO_EXT[raster] },
    };
  }
  if (raster !== null) {
    return { ok: false, error: "Logo must be a PNG, WebP, or SVG image." };
  }

  const normalizedDeclared = declaredMime?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  // Sniff SVG only when the declared MIME is SVG/XML/empty/octet-stream so
  // unrelated binary formats are rejected quickly.
  const mayBeSvg =
    normalizedDeclared === "" ||
    normalizedDeclared === "image/svg+xml" ||
    normalizedDeclared === "application/octet-stream" ||
    normalizedDeclared === "text/xml" ||
    normalizedDeclared === "application/xml";

  if (!mayBeSvg) {
    return { ok: false, error: "Logo must be a PNG, WebP, or SVG image." };
  }

  const sanitized = sanitizeSvgBytes(bytes);
  if (!sanitized) {
    return { ok: false, error: "Logo must be a valid PNG, WebP, or SVG image." };
  }

  return {
    ok: true,
    logo: { bytes: sanitized, mime: "image/svg+xml", ext: "svg" },
  };
}

/** Elements that can execute script, load external content, or embed non-SVG
 *  markup. Removed with all of their children. */
const DANGEROUS_ELEMENTS = [
  "script",
  "foreignObject",
  "iframe",
  "object",
  "embed",
  "applet",
  "audio",
  "video",
  "canvas",
  "image",
  "feImage",
  "handler",
  "listener",
  "animate",
  "animateMotion",
  "animateTransform",
  "set",
];

/**
 * Strips scripts, external references, event handlers, and dangerous elements
 * from an SVG document. Returns sanitized UTF-8 bytes or null if the input is
 * not a valid SVG document.
 */
export function sanitizeSvgBytes(bytes: Uint8Array): Uint8Array | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }

  // Strip BOM, XML declarations, comments and the DOCTYPE. An upload is up to
  // 256 KB of someone else's text, so every step here is linear in its length.
  let svg = stripBetween(text.replace(/^\uFEFF/, ""), "<?", "?>");
  svg = stripBetween(svg, "<!--", "-->").trim();
  svg = svg.replace(/^<!DOCTYPE[^>[]*(?:\[[^\]]*\]\s*)?>/i, "").trim();

  // Must be one <svg> document in the SVG namespace, or browsers draw nothing
  // for it in an <img>.
  if (!/^<svg\s[^>]*\bxmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/i.test(svg)) return null;
  if (!/(?:<\/svg>|\/>)$/i.test(svg)) return null;
  // Leftover declarations, or entities the DOCTYPE defined, no longer parse.
  if (/<!(?!\[CDATA\[)|&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i.test(svg)) return null;

  for (const tag of DANGEROUS_ELEMENTS) svg = replaceElements(svg, tag, () => "");

  // Sanitize inline <style> blocks: remove @import, external url(...), expression(...), behavior:.
  svg = replaceElements(svg, "style", (attrs, css) => {
    const safeCss = sanitizeCss(css);
    return safeCss ? `<style${sanitizeAttributes(attrs)}>${safeCss}</style>` : "";
  });

  // Sanitize attributes on all remaining opening/self-closing tags.
  svg = svg.replace(/<([a-zA-Z][\w:-]*)(\s[^>]*?)?(\/?)>/g, (_match, tag: string, rawAttrs = "", slash = "") => {
    const cleanAttrs = sanitizeAttributes(rawAttrs);
    return `<${tag}${cleanAttrs}${slash}>`;
  });

  // Reject if a dangerous protocol, script tag or event handler somehow
  // survived. A handler is a whole name: contentStyleType is not one.
  if (/<script\b|javascript\s*:|vbscript\s*:|(?<![\w:.-])on[a-z]+\s*=/i.test(svg)) {
    return null;
  }

  const out = new TextEncoder().encode(svg);
  if (out.byteLength === 0 || out.byteLength > LOGO_MAX_BYTES) return null;
  return out;
}

/** Removes every `open`…`close` span; an unclosed one is left as it is. */
function stripBetween(text: string, open: string, close: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf(open, at);
    const end = start < 0 ? -1 : text.indexOf(close, start + open.length);
    if (end < 0) return out + text.slice(at);
    out += text.slice(at, start);
    at = end + close.length;
  }
}

/** Replaces each `<tag …>…</tag>`, `<tag …/>` or unclosed `<tag …>`. */
function replaceElements(svg: string, tag: string, replace: (attrs: string, body: string) => string): string {
  const open = new RegExp(`<${tag}(?![\\w:.-])([^>]*)>`, "gi");
  const close = new RegExp(`</${tag}\\s*>`, "gi");
  let out = "";
  let at = 0;
  let closes = true;
  for (let match = open.exec(svg); match; match = open.exec(svg)) {
    const attrs = match[1] ?? "";
    out += svg.slice(at, match.index);
    at = open.lastIndex;
    let body = "";
    if (closes && !attrs.endsWith("/")) {
      close.lastIndex = at;
      const end = close.exec(svg);
      // With no closing tag after this one there is none after a later one.
      if (end) {
        body = svg.slice(at, end.index);
        at = close.lastIndex;
      } else closes = false;
    }
    out += replace(attrs.replace(/\/$/, ""), body);
    open.lastIndex = at;
  }
  return out + svg.slice(at);
}

/** `url(#gradient)`, quoted or not: a reference inside the same document. */
const LOCAL_URL = /^\s*(?:["']|&quot;|&apos;)?#[\w.:-]+(?:["']|&quot;|&apos;)?\s*$/;

function sanitizeCss(css: string): string {
  return css
    .replace(/@import\b[^;]*;?/gi, "")
    .replace(/url\s*\(([^()]*)\)/gi, (match, target: string) => (LOCAL_URL.test(target) ? match : "none"))
    .replace(/expression\s*\([^()]*\)/gi, "")
    .replace(/behavior\s*:[^;"]*;?/gi, "")
    .replace(/-moz-binding\s*:[^;"]*;?/gi, "")
    .trim();
}

function sanitizeAttributes(rawAttrs: string): string {
  if (!rawAttrs) return "";
  const kept: string[] = [];
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of rawAttrs.matchAll(attrRe)) {
    const name = match[1];
    if (!name) continue;
    const lower = name.toLowerCase();

    // Block all event handlers (onload, onclick, onerror, etc.)
    if (lower.startsWith("on")) continue;

    const rawValue = match[2] ?? match[3] ?? match[4] ?? "";
    const decoded = rawValue
      .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => fromCharRef(Number.parseInt(h, 16)))
      .replace(/&#(\d+);?/g, (_, d: string) => fromCharRef(Number(d)))
      .trim();

    // Block external or active URLs in href, xlink:href, src, action, formaction, etc.
    if (lower === "href" || lower === "xlink:href" || lower === "src" || lower === "action" || lower === "formaction") {
      // Allow only same-document fragment references (#id) on href/xlink:href.
      if ((lower === "href" || lower === "xlink:href") && /^#[A-Za-z_][\w.-]*$/.test(decoded)) {
        kept.push(`${name}="${escapeAttr(decoded)}"`);
      }
      continue;
    }

    // Block dangerous protocols in any attribute value (e.g. javascript:, data:, http:, //)
    if (/(?:javascript|vbscript|data)\s*:/i.test(decoded)) continue;
    if (/url\s*\(\s*['"]?\s*(?:https?:|\/\/|data:|javascript:)/i.test(decoded)) continue;

    if (lower === "style") {
      const safeStyle = sanitizeCss(rawValue);
      if (safeStyle) kept.push(`style="${escapeAttr(safeStyle)}"`);
      continue;
    }

    // Keep safe attribute with double-quoted value.
    if (match[2] !== undefined || match[3] !== undefined || match[4] !== undefined) {
      kept.push(`${name}="${escapeAttr(rawValue)}"`);
    }
  }
  return kept.length > 0 ? ` ${kept.join(" ")}` : "";
}

function fromCharRef(code: number): string {
  return code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD";
}

function escapeAttr(value: string): string {
  return value.replace(/"/g, "&quot;");
}
