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

  it("size timeline markers and text controls to at least 24x24px hit areas", () => {
    const markerRule = css.match(/\.bb-replay__marker\s*\{[^}]*\}/)?.[0] ?? "";
    expect(markerRule).toMatch(/width:\s*24px;/);
    expect(markerRule).toMatch(/height:\s*24px;/);
    expect(markerRule).toMatch(/background:\s*transparent;/);

    const markerAfterRule = css.match(/\.bb-replay__marker::after\s*\{[^}]*\}/)?.[0] ?? "";
    expect(markerAfterRule).toMatch(/width:\s*2px;/);
    expect(markerAfterRule).toMatch(/height:\s*14px;/);

    const errorAfterRule = css.match(/\.bb-replay__marker--error::after\s*\{[^}]*\}/)?.[0] ?? "";
    expect(errorAfterRule).toMatch(/background:\s*var\(--bb-replay-error-fg\);/);

    const textBtnRule = css.match(/\.bb-replay__text-btn\s*\{[^}]*\}/)?.[0] ?? "";
    expect(textBtnRule).toMatch(/min-width:\s*24px;/);
    expect(textBtnRule).toMatch(/min-height:\s*24px;/);
    expect(textBtnRule).toMatch(/padding:\s*6px 6px;/);
  });
});
