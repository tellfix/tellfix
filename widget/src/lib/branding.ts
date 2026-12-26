import type { WidgetLauncherStyle } from "@tellfix/shared";

/** Strict 6-digit hex color pattern (`#RRGGBB`). */
export const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

/** Default accessible label for the floating launcher. */
export const DEFAULT_LAUNCHER_LABEL = "Send feedback";

/** Maximum length of a custom launcher label. */
export const LAUNCHER_LABEL_MAX = 24;

export interface WidgetVisualBranding {
  color?: string;
  launcherStyle?: WidgetLauncherStyle;
  launcherLabel?: string;
  logoUrl?: string;
}

export interface BrandPalette {
  bg: string;
  hover: string;
  text: string;
  contrast: number;
}

function parseHex(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const ch = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${ch(r)}${ch(g)}${ch(b)}`.toUpperCase();
}

function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Computes WCAG AA (>= 4.5:1) foreground text color (`#FFFFFF` or `#000000`)
 * and an accessible hover shade from a 6-digit `#RRGGBB` accent color.
 * Returns `null` if `hex` is not a valid 6-digit hex color.
 */
export function computeBrandPalette(hex: string): BrandPalette | null {
  if (!HEX_COLOR_RE.test(hex)) return null;
  const [r, g, b] = parseHex(hex);
  const lum = relativeLuminance(r, g, b);
  const onWhite = contrastRatio(1, lum);
  const onBlack = contrastRatio(lum, 0);
  const useLightText = onWhite >= onBlack;
  const text = useLightText ? "#FFFFFF" : "#000000";
  const contrast = useLightText ? onWhite : onBlack;

  let hr: number;
  let hg: number;
  let hb: number;
  if (useLightText) {
    if (lum < 0.06) {
      // Very dark accent: lift slightly on hover so hover state is visible.
      hr = r + (255 - r) * 0.14;
      hg = g + (255 - g) * 0.14;
      hb = b + (255 - b) * 0.14;
    } else {
      hr = r * 0.88;
      hg = g * 0.88;
      hb = b * 0.88;
    }
  } else {
    // Light accent with dark text: darken slightly unless contrast would drop below 4.5:1.
    const dr = r * 0.9;
    const dg = g * 0.9;
    const db = b * 0.9;
    if (contrastRatio(relativeLuminance(dr, dg, db), 0) >= 4.5) {
      hr = dr;
      hg = dg;
      hb = db;
    } else {
      hr = r + (255 - r) * 0.14;
      hg = g + (255 - g) * 0.14;
      hb = b + (255 - b) * 0.14;
    }
  }

  return {
    bg: hex.toUpperCase(),
    hover: toHex(hr, hg, hb),
    text,
    contrast,
  };
}

const BRAND_STYLE_ATTR = "data-tellfix-brand-style";

/**
 * Applies custom brand color tokens via an internal `<style>` element inside
 * the shadow root rather than inline styles on `container`, so host-page
 * `[data-tellfix-host]::part(root)` overrides always retain higher cascade
 * precedence. Passing `undefined`/`null` removes the override stylesheet and
 * restores default monochrome light/dark tokens.
 */
export function applyBrandTokens(container: HTMLElement, color: string | null | undefined): void {
  const root = container.getRootNode();
  const target: ParentNode = root instanceof ShadowRoot ? root : container;
  const existing = target.querySelector<HTMLStyleElement>(`style[${BRAND_STYLE_ATTR}]`);
  const palette = color ? computeBrandPalette(color) : null;
  if (!palette) {
    existing?.remove();
    return;
  }
  const css = `.bb-root,.bb-root.dark{--bg-brand:${palette.bg};--bg-brand-hover:${palette.hover};--text-on-brand:${palette.text}}`;
  if (existing) {
    if (existing.textContent !== css) existing.textContent = css;
    return;
  }
  const style = document.createElement("style");
  style.setAttribute(BRAND_STYLE_ATTR, "");
  style.textContent = css;
  target.appendChild(style);
}
