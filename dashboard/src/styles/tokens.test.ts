import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

const TOKENS_CSS = readFileSync(fileURLToPath(new URL("./tokens.css", import.meta.url)), "utf8");
const RADIX_GRAY_LIGHT = readFileSync(require.resolve("@radix-ui/colors/gray.css"), "utf8");
const RADIX_GRAY_DARK = readFileSync(require.resolve("@radix-ui/colors/gray-dark.css"), "utf8");

/** Strip comments and nested at-rule blocks (e.g. @supports/@media P3 overrides) to read top-level sRGB rules. */
function topLevelRules(css: string): Array<{ selectors: string[]; declarations: Map<string, string> }> {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Array<{ selectors: string[]; declarations: Map<string, string> }> = [];
  let i = 0;

  while (i < withoutComments.length) {
    const open = withoutComments.indexOf("{", i);
    if (open === -1) break;
    const header = withoutComments.slice(i, open).trim();

    // Find matching closing brace, tracking nesting depth.
    let depth = 1;
    let j = open + 1;
    while (j < withoutComments.length && depth > 0) {
      if (withoutComments[j] === "{") depth += 1;
      else if (withoutComments[j] === "}") depth -= 1;
      j += 1;
    }

    const body = withoutComments.slice(open + 1, j - 1);
    i = j;

    if (header.startsWith("@")) continue;

    const selectors = header
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const declarations = new Map<string, string>();
    for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      const name = match[1];
      const value = match[2];
      if (name && value) declarations.set(name, value.trim());
    }
    rules.push({ selectors, declarations });
  }

  return rules;
}

function collectTokens(cssFiles: string[], targetSelector: ":root" | ".dark"): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const css of cssFiles) {
    for (const rule of topLevelRules(css)) {
      const matches =
        targetSelector === ":root"
          ? rule.selectors.includes(":root")
          : rule.selectors.includes(":root") || rule.selectors.includes(".dark");
      if (!matches) continue;
      for (const [k, v] of rule.declarations) {
        tokens.set(k, v);
      }
    }
  }
  return tokens;
}

function resolveColor(tokens: Map<string, string>, name: string, seen = new Set<string>()): string {
  if (seen.has(name)) throw new Error(`Cycle resolving ${name}`);
  seen.add(name);
  const raw = tokens.get(name);
  if (!raw) throw new Error(`Missing token ${name}`);
  const ref = /^var\(\s*(--[\w-]+)\s*\)$/.exec(raw);
  if (ref?.[1]) return resolveColor(tokens, ref[1], seen);
  return raw;
}

function hexToRgb(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match?.[1]) throw new Error(`Expected 6-digit hex color, got ${hex}`);
  const int = Number.parseInt(match[1], 16);
  return [(int >> 16) & 0xff, (int >> 8) & 0xff, int & 0xff];
}

function linearizeChannel(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("dashboard semantic token contrast", () => {
  const lightTokens = collectTokens([RADIX_GRAY_LIGHT, TOKENS_CSS], ":root");
  const darkTokens = collectTokens([RADIX_GRAY_LIGHT, RADIX_GRAY_DARK, TOKENS_CSS], ".dark");

  it("meets WCAG 2.2 SC 1.4.3 (>= 4.5:1) for --text-muted on all light and dark surfaces", () => {
    const pairs: Array<{ theme: string; tokens: Map<string, string>; surface: string }> = [
      { theme: "light", tokens: lightTokens, surface: "--bg-background" },
      { theme: "light", tokens: lightTokens, surface: "--bg-elevated" },
      { theme: "dark", tokens: darkTokens, surface: "--bg-background" },
      { theme: "dark", tokens: darkTokens, surface: "--bg-elevated" },
    ];

    for (const { theme, tokens, surface } of pairs) {
      const fg = resolveColor(tokens, "--text-muted");
      const bg = resolveColor(tokens, surface);
      const ratio = contrastRatio(fg, bg);
      expect(ratio, `${theme} --text-muted (${fg}) on ${surface} (${bg})`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps --text-emphasis, --text-default, and --text-muted distinct in both themes", () => {
    const lightEmphasis = relativeLuminance(resolveColor(lightTokens, "--text-emphasis"));
    const lightDefault = relativeLuminance(resolveColor(lightTokens, "--text-default"));
    const lightMuted = relativeLuminance(resolveColor(lightTokens, "--text-muted"));
    expect(lightEmphasis).toBeLessThan(lightDefault);
    expect(lightDefault).toBeLessThan(lightMuted);

    const darkEmphasis = relativeLuminance(resolveColor(darkTokens, "--text-emphasis"));
    const darkDefault = relativeLuminance(resolveColor(darkTokens, "--text-default"));
    const darkMuted = relativeLuminance(resolveColor(darkTokens, "--text-muted"));
    expect(darkEmphasis).toBeGreaterThan(darkDefault);
    expect(darkDefault).toBeGreaterThan(darkMuted);
  });
});
