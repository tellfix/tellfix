import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The design rules, held over the player's stylesheet:
// it sits in the dashboard and in other people's admin pages, and follows the
// same rules as the rest of Tellfix.

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
/** Every declaration of `property`, as `property: value`. */
const declarations = (property: string) =>
  [...css.matchAll(new RegExp(`(?<![\\w-])${property}:\\s*([^;]+);`, "g"))].map((m) => `${property}: ${m[1]?.trim()}`);

/** [r, g, b] of a #rgb, #rrggbb or rgb()/rgba() colour. */
function channels(colour: string): number[] {
  if (colour.startsWith("#")) {
    const hex =
      colour.length === 4
        ? colour
            .slice(1)
            .split("")
            .map((c) => c + c)
            .join("")
        : colour.slice(1);
    return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  }
  return colour
    .replace(/rgba?\(|\)/g, "")
    .split(",")
    .slice(0, 3)
    .map((c) => Number(c.trim()));
}

/** Alpha channel (0..1) of a #rgb, #rrggbb or rgb()/rgba() colour. */
function alpha(colour: string): number {
  if (colour.startsWith("#")) return 1;
  const parts = colour.replace(/rgba?\(|\)/g, "").split(",");
  return parts[3] === undefined ? 1 : Number(parts[3].trim());
}

/** sRGB composite of `fg` over an opaque [r, g, b] backdrop. */
function compositeOver(fg: string, bg: number[]): number[] {
  const [fr = 0, fgCh = 0, fb = 0] = channels(fg);
  const [br = 0, bgCh = 0, bb = 0] = bg;
  const a = alpha(fg);
  return [fr * a + br * (1 - a), fgCh * a + bgCh * (1 - a), fb * a + bb * (1 - a)];
}

/** WCAG 2.2 relative luminance of an [r, g, b] triple (0..255). */
function luminance(rgb: number[]): number {
  const [r = 0, g = 0, b = 0] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg: number[], bg: number[]): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("replay styles", () => {
  it("set type in the host's system face: no monospace, Inter, Geist or Instrument Serif", () => {
    expect(css).not.toMatch(/monospace|\bInter\b|Geist|Instrument Serif/);
  });

  it("do not move: no keyframes, transitions, animations or press scale", () => {
    expect(css).not.toMatch(/@keyframes/);
    expect(declarations("transition").filter((d) => d !== "transition: none")).toEqual([]);
    expect(declarations("animation").filter((d) => d !== "animation: none")).toEqual([]);
    expect(declarations("scale")).toEqual([]);
  });

  it("use the dashboard's sizes and Regular or Bold", () => {
    for (const size of declarations("font-size")) expect(size).toMatch(/: (12|14|18|24)px$/);
    for (const weight of declarations("font-weight")) expect(weight).toMatch(/: (400|700|normal|bold)$/);
  });

  it("draw no borders, rules or dividers of their own", () => {
    const borders = ["border", "border-top", "border-bottom", "border-left", "border-right"].flatMap(declarations);
    expect(borders.filter((b) => !/: (0|none)$/.test(b))).toEqual([]);
  });

  it("are neutral, with red only for an error", () => {
    const lines = css.split("\n");
    const coloured = lines.flatMap((line) =>
      [...line.matchAll(/#[0-9a-f]{3,6}\b|rgba?\([^)]*\)/gi)]
        .filter((m) => new Set(channels(m[0])).size > 1)
        .map((m) => ({ line: line.trim(), colour: m[0] })),
    );
    expect(coloured.filter(({ line }) => !line.includes("error"))).toEqual([]);
  });

  it("outline the player and each control under keyboard focus, in the Highlight colour in forced colors", () => {
    const [normal = "", forced = ""] = css.split("@media (forced-colors: active)");
    for (const control of ["", "__btn", "__text-btn", "__range", "__marker", "__retry"]) {
      const focused = `\\.bb-replay${control}:focus-visible[^{}]*\\{[^}]*`;
      expect(normal).toMatch(new RegExp(`${focused}outline: 2px solid`));
      expect(forced).toMatch(new RegExp(`${focused}outline-color: Highlight`));
    }
  });

  it("give every interactive button a pressed state while excluding disabled controls", () => {
    for (const button of ["__btn", "__btn--primary", "__text-btn", "__marker", "__retry"]) {
      const rule = css.match(new RegExp(`\\.bb-replay${button}:active:not\\(:disabled\\)\\s*\\{([^}]*)\\}`))?.[1];
      expect(rule).toBeDefined();
      expect(rule?.trim().length).toBeGreaterThan(0);
    }
  });

  it("make the text buttons at least 24px each way", () => {
    const rule = css.match(/\.bb-replay__text-btn\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toMatch(/min-width:\s*24px;/);
    expect(rule).toMatch(/min-height:\s*24px;/);
  });

  it("expand all interactive controls to at least 44px on coarse pointers", () => {
    const coarse = css.split("@media (pointer: coarse)")[1]?.split("@media (forced-colors: active)")[0] ?? "";
    expect(coarse).not.toBe("");

    const rule = (selector: string) =>
      coarse.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{[^}]*\\}`))?.[0] ?? "";

    expect(rule(".bb-replay__bar")).toMatch(/flex-wrap:\s*wrap;/);
    expect(rule(".bb-replay__bar")).toMatch(/gap:\s*4px 8px;/);
    expect(rule(".bb-replay__bar--markers")).toMatch(/padding-top:\s*8px;/);

    expect(rule(".bb-replay__btn")).toMatch(/min-width:\s*44px;/);
    expect(rule(".bb-replay__btn")).toMatch(/min-height:\s*44px;/);

    expect(rule(".bb-replay__text-btn")).toMatch(/min-width:\s*44px;/);
    expect(rule(".bb-replay__text-btn")).toMatch(/min-height:\s*44px;/);
    expect(rule(".bb-replay__text-btn")).toMatch(/padding:\s*10px;/);

    expect(rule(".bb-replay__range")).toMatch(/min-height:\s*44px;/);

    expect(rule(".bb-replay__markers")).toMatch(/position:\s*relative;/);
    expect(rule(".bb-replay__markers")).toMatch(/inset:\s*auto;/);
    expect(rule(".bb-replay__markers")).toMatch(/height:\s*44px;/);

    expect(rule(".bb-replay__marker")).toMatch(/height:\s*44px;/);

    expect(rule(".bb-replay__retry")).toMatch(/min-width:\s*44px;/);
    expect(rule(".bb-replay__retry")).toMatch(/min-height:\s*44px;/);
    expect(rule(".bb-replay__retry")).toMatch(/padding:\s*10px 16px;/);
  });

  it("keep error text at or above 4.5:1 contrast over both light and dark host pages", () => {
    const bg = declarations("--bb-replay-error-bg")[0]?.split(":").slice(1).join(":").trim() ?? "";
    const fg = declarations("--bb-replay-error-fg")[0]?.split(":").slice(1).join(":").trim() ?? "";
    expect(bg).not.toBe("");
    expect(fg).not.toBe("");
    for (const host of ["#ffffff", "#0a0a0a"]) {
      const surface = compositeOver(bg, channels(host));
      const text = compositeOver(fg, surface);
      expect(contrastRatio(text, surface)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
