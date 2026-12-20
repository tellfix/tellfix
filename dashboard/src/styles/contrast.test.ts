import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// WCAG 2.2 SC 1.4.11 Non-text Contrast (>= 3.0:1) for semantic border,
// control thumb, selected indicator, and focus ring tokens in light and dark themes.
const read = (path: string) => readFileSync(path, "utf8");
const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const radix = (file: string) => read(createRequire(import.meta.url).resolve(`@radix-ui/colors/${file}`));

function parseVars(css: string, matchSelector: (selector: string) => boolean): Record<string, string> {
  const vars: Record<string, string> = {};
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "").split("@supports")[0] ?? "";
  for (const match of stripped.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? "").split(",").map((s) => s.trim());
    if (!selectors.some(matchSelector)) continue;
    for (const decl of (match[2] ?? "").matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
      const name = decl[1];
      const value = decl[2]?.trim();
      if (name && value) vars[name] = value;
    }
  }
  return vars;
}

function resolveColor(vars: Record<string, string>, name: string, depth = 0): string {
  if (depth > 8) throw new Error(`cyclic CSS var --${name}`);
  const raw = vars[name];
  if (!raw) throw new Error(`missing CSS var --${name}`);
  const ref = /^var\(--([\w-]+)\)$/.exec(raw);
  if (ref?.[1]) return resolveColor(vars, ref[1], depth + 1);
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(raw)) return raw;
  throw new Error(`unsupported color value for --${name}: ${raw}`);
}

function rgba(hex: string) {
  const byte = (i: number) => Number.parseInt(hex.slice(1 + i, 3 + i), 16);
  return { r: byte(0), g: byte(2), b: byte(4), a: hex.length === 9 ? byte(6) / 255 : 1 };
}

/** Composite a translucent hex color over an opaque hex background. */
function over(top: string, under: string): string {
  const t = rgba(top);
  if (t.a >= 1) return top;
  const u = rgba(under);
  const mix = (a: number, b: number) => Math.round(a * t.a + b * (1 - t.a));
  return `#${[mix(t.r, u.r), mix(t.g, u.g), mix(t.b, u.b)].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

function luminance(hex: string): number {
  const { r, g, b } = rgba(hex);
  const lin = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(fg: string, bg: string): number {
  const effectiveFg = over(fg, bg);
  const [la, lb] = [luminance(effectiveFg), luminance(bg)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const TOKENS = read(local("./tokens.css"));

const LIGHT_VARS: Record<string, string> = {
  ...parseVars(radix("gray.css"), (s) => s === ":root"),
  ...parseVars(radix("gray-alpha.css"), (s) => s === ":root"),
  ...parseVars(radix("red-alpha.css"), (s) => s === ":root"),
  ...parseVars(TOKENS, (s) => s === ":root"),
};

const DARK_VARS: Record<string, string> = {
  ...parseVars(radix("gray-dark.css"), (s) => s === ".dark"),
  ...parseVars(radix("gray-dark-alpha.css"), (s) => s === ".dark"),
  ...parseVars(radix("red-dark-alpha.css"), (s) => s === ".dark"),
  ...parseVars(TOKENS, (s) => s === ":root"),
  ...parseVars(TOKENS, (s) => s === ".dark"),
};

const INTERACTIVE_TOKENS = [
  "border-interactive",
  "border-error",
  "bg-control-thumb",
  "border-selected",
  "ring-focus",
] as const;

const SURFACES = ["bg-background", "bg-elevated"] as const;

describe("dashboard semantic token contrast", () => {
  it.each([
    ["light", LIGHT_VARS],
    ["dark", DARK_VARS],
  ] as const)("keeps interactive boundary, state, and focus tokens >= 3:1 in %s theme", (theme, vars) => {
    for (const surface of SURFACES) {
      const bg = resolveColor(vars, surface);
      for (const token of INTERACTIVE_TOKENS) {
        const fg = resolveColor(vars, token);
        expect(contrast(fg, bg), `${theme} --${token} on --${surface}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
