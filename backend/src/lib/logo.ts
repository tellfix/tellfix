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

  // Strip BOM and leading whitespace, XML declarations, DOCTYPE, and comments.
  let svg = text
    .replace(/^\uFEFF/, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[\s\S]*?(?:\[[\s\S]*?\]\s*)?>/gi, "")
    .replace(/<!ENTITY[\s\S]*?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();

  // Must start with <svg and end with </svg> (or self-closing <svg .../>).
  if (!/^<svg(?:\s|>|\/)/i.test(svg) || !/(?:<\/svg>|\/>)$/i.test(svg)) {
    return null;
  }

  // Remove dangerous elements (paired tags and self-closing tags).
  for (const tag of DANGEROUS_ELEMENTS) {
    const paired = new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}\\s*>`, "gi");
    const selfClosing = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    svg = svg.replace(paired, "").replace(selfClosing, "");
  }

  // Sanitize inline <style> blocks: remove @import, url(...), expression(...), behavior:.
  svg = svg.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_match, attrs: string, css: string) => {
    const safeCss = sanitizeCss(css);
    return safeCss ? `<style${sanitizeAttributes(attrs)}>${safeCss}</style>` : "";
  });

  // Sanitize attributes on all remaining opening/self-closing tags.
  svg = svg.replace(/<([a-zA-Z][\w:-]*)(\s[^>]*?)?(\/?)>/g, (_match, tag: string, rawAttrs = "", slash = "") => {
    const cleanAttrs = sanitizeAttributes(rawAttrs);
    return `<${tag}${cleanAttrs}${slash}>`;
  });

  // Reject if a dangerous protocol or script tag somehow survived.
  if (/<script\b|javascript\s*:|vbscript\s*:|on[a-z]+\s*=/i.test(svg)) {
    return null;
  }

  const out = new TextEncoder().encode(svg);
  if (out.byteLength === 0 || out.byteLength > LOGO_MAX_BYTES) return null;
  return out;
}

function sanitizeCss(css: string): string {
  return css
    .replace(/@import\b[^;]*;?/gi, "")
    .replace(/url\s*\([^)]*\)/gi, "none")
    .replace(/expression\s*\([^)]*\)/gi, "")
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
      .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
      .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Math.trunc(Number(d))))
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

function escapeAttr(value: string): string {
  return value.replace(/"/g, "&quot;");
}
