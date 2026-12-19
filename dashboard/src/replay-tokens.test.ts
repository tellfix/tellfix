import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The replay player's stylesheet arrives with the report page's code, after
// index.css, and sets the same --bb-replay-* properties. Ours must outrank
// it by selector, since load order now favours it.

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

/** Selectors of the rule that sets --bb-replay-bg. */
function selectorsSettingBg(css: string): string[] {
  const rule = /([^{}]+)\{[^}]*--bb-replay-bg\s*:/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ""));
  if (!rule?.[1]) throw new Error("no rule sets --bb-replay-bg");
  // what precedes the rule may be an at-rule statement ending in ";"
  return (rule[1].split(";").pop() ?? "").split(",").map((s) => s.trim());
}

/** [ids, classes and pseudo-classes, types] for a simple selector list. */
function specificity(selector: string): [number, number, number] {
  const ids = selector.match(/#[\w-]+/g)?.length ?? 0;
  const classes = selector.match(/\.[\w-]+|:(?!:)[\w-]+|\[[^\]]+\]/g)?.length ?? 0;
  const types = selector.replace(/[#.:[][\w-]+\]?/g, " ").match(/\b[a-z][\w-]*/gi)?.length ?? 0;
  return [ids, classes, types];
}

const outranks = (a: [number, number, number], b: [number, number, number]) =>
  a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2];

describe("replay player tokens", () => {
  it("outrank the package's defaults whichever stylesheet loads last", () => {
    const ours = selectorsSettingBg(read("./index.css"));
    const theirs = selectorsSettingBg(read("../../packages/replay/src/styles.css"));
    expect(ours.length).toBeGreaterThan(0);
    for (const target of theirs) {
      const match = ours.find((s) => s.endsWith(target));
      expect(match, `nothing in index.css overrides ${target}`).toBeDefined();
      expect(outranks(specificity(match!), specificity(target)), `${match} vs ${target}`).toBe(true);
    }
  });
});
