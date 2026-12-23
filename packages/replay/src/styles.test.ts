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

  it("give the player and every interactive control a :focus-visible outline and forced-colors Highlight", () => {
    const controls = [
      ".bb-replay",
      ".bb-replay__btn",
      ".bb-replay__text-btn",
      ".bb-replay__range",
      ".bb-replay__marker",
      ".bb-replay__retry",
    ];
    const focusRuleBlocks = [...css.matchAll(/([^{}@]+)\{([^{}]+)\}/g)]
      .filter(([, , body]) => /\boutline:\s*[^;]*(?:solid|auto)/i.test(body ?? ""))
      .map(([, selector]) => selector ?? "");
    const forcedBlocks = [...css.matchAll(/@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/g)].map(
      (m) => m[1] ?? "",
    );
    const forcedHighlightSelectors = forcedBlocks.flatMap((block) =>
      [...block.matchAll(/([^{}]+)\{([^{}]+)\}/g)]
        .filter(([, , body]) => /\boutline(?:-color)?:\s*[^;]*Highlight\b/.test(body ?? ""))
        .map(([, selector]) => selector ?? ""),
    );

    for (const control of controls) {
      const escaped = control.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const selectorPattern = new RegExp(`(?:^|[,\\s])${escaped}:focus-visible(?=[,\\s]|$)`);
      expect(
        focusRuleBlocks.some((sel) => selectorPattern.test(sel)),
        `${control}:focus-visible outline rule`,
      ).toBe(true);
      expect(
        forcedHighlightSelectors.some((sel) => selectorPattern.test(sel)),
        `${control}:focus-visible forced-colors Highlight rule`,
      ).toBe(true);
    }
  });

  it("make the text buttons at least 24px each way", () => {
    const rule = css.match(/\.bb-replay__text-btn\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toMatch(/min-width:\s*24px;/);
    expect(rule).toMatch(/min-height:\s*24px;/);
  });
});
