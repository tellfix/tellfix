import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { blackA, gray, grayA, grayDark, grayDarkA, redA, redDarkA } from "@radix-ui/colors";
import { describe, expect, it } from "vitest";

// The design rules, held over the widget's own source.
// Tests are left out (they name what they ban) and so is src/dev/, the dev
// harness that stands in for a host page.

const SRC = fileURLToPath(new URL(".", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "dev" ? [] : sourceFiles(full);
    return /\.(tsx?|css)$/.test(name) && !name.includes(".test.") ? [full] : [];
  });
}

const FILES = sourceFiles(SRC).map((file) => ({
  name: relative(SRC, file),
  lines: readFileSync(file, "utf8").split("\n"),
}));

/** Every `file:line: text` where `pattern` matches. */
function offenders(pattern: RegExp, files = FILES): string[] {
  return files.flatMap(({ name, lines }) =>
    lines.flatMap((line, i) => (pattern.test(line) ? [`${name}:${i + 1}: ${line.trim()}`] : [])),
  );
}

/** Every `file:line: token` for a token `pattern` finds that `allowed` rejects. */
function badTokens(pattern: RegExp, allowed: (token: string) => boolean): string[] {
  return FILES.flatMap(({ name, lines }) =>
    lines.flatMap((line, i) =>
      Array.from(line.matchAll(pattern), (m) => m[0])
        .filter((token) => !allowed(token))
        .map((token) => `${name}:${i + 1}: ${token}`),
    ),
  );
}

// Focus hidden, or drawn as a box-shadow, both of which forced colors erase.
// (`focus-visible:ring-0` only clears a state ring so the focus outline shows.)
const FOCUS_HIDDEN =
  /\boutline-none\b|\boutline-0\b|\[outline:\s*none\]|\b(?:focus|focus-visible|focus-within):(?:ring-(?!0\b)|shadow-)/;

/** A braced JSX attribute: braces nest up to five deep. */
const BRACED = Array.from({ length: 4 }).reduce<string>(
  (inner) => String.raw`\{(?:[^{}]|${inner})*\}`,
  String.raw`\{[^{}]*\}`,
);
/** A JSX opening tag. Looked ahead for, so one inside another's attribute is found too. */
const OPENING_TAG = new RegExp(String.raw`(?=(<[A-Za-z][\w.]*(?=[\s>])(?:[^<>{}"]|"[^"]*"|${BRACED})*>))`, "g");
const CLASS_NAME = new RegExp(String.raw`\sclassName=("[^"]*"|${BRACED})`);

/** Every `<button>` that defines a `hover:` state must also define an `active:`
 *  pressed state, because `.bb-root` suppresses `-webkit-tap-highlight-color`. */
function pressedStateOffences(name: string, text: string): string[] {
  return [...text.matchAll(OPENING_TAG)].flatMap((match) => {
    const tag = match[1] ?? "";
    if (!/^<button\b/.test(tag) || text[match.index - 1] === "`" || /\sdisabled(?=[\s>])/.test(tag)) return [];
    const classes = CLASS_NAME.exec(tag)?.[1] ?? "";
    if (!/\bhover:/.test(classes) || /\bactive:/.test(classes)) return [];
    const newlines = text.slice(0, match.index).match(/\n/g)?.length ?? 0;
    return [`${name}:${newlines + 1}`];
  });
}

describe("the widget's design rules", () => {
  it("finds the source it checks", () => {
    expect(FILES.map((f) => f.name)).toContain("components/Composer.tsx");
    expect(FILES.map((f) => f.name)).toContain("index.css");
  });

  it("uses Regular and Bold only", () => {
    expect(offenders(/\bfont-(thin|extralight|light|medium|semibold|extrabold|black)\b|\bfont-\[/)).toEqual([]);
    const weight = (t: string) => /\b(400|700|normal|bold|inherit)\b/.test(t);
    expect(badTokens(/font-weight:\s*[^;}]+/g, weight)).toEqual([]);
    expect(badTokens(/fontWeight[=:]\s*\{?[^,}\s]+/g, weight)).toEqual([]);
  });

  it("sets type at 12, 14 or 16 pixels only", () => {
    const sizes = /(?<![\w-])text-(xs|sm|base|lg|xl|\dxl|\[[^\]]+\])(?![\w-])/g;
    const allowed = new Set(["text-xs", "text-sm", "text-base", "text-[16px]", "text-[12px]", "text-[14px]"]);
    expect(badTokens(sizes, (t) => allowed.has(t))).toEqual([]);
    expect(badTokens(/font-size:\s*[^;}]+/g, (t) => /\b(12px|14px|16px|inherit)\b/.test(t))).toEqual([]);
  });

  it("colours text with the three text shades, never a raw gray or the placeholder", () => {
    expect(offenders(/\btext-gray-|\btext-placeholder\b/)).toEqual([]);
  });

  it("has no colour besides the neutrals and red", () => {
    const hue =
      /(?<![\w-])(?:[a-z]+:)*(text|bg|border|ring|fill|stroke|outline|decoration|from|via|to|accent|caret)-(blue|green|amber|yellow|info|success|warning|link)\b/;
    expect(offenders(hue)).toEqual([]);
  });

  it("takes its colours from the tokens, not raw white, black, blur or hex", () => {
    expect(offenders(/\btext-(?:white|black)\b|\bbackdrop-blur|-\[#|background:\s*"#/)).toEqual([]);
  });

  it("does not move: no keyframes, animations or transitions", () => {
    expect(offenders(/@keyframes|\banimate-|transition/i)).toEqual([]);
  });

  it("has no pills: nothing round all over with padding for words in it", () => {
    // A class string, quoted or templated, holding both. Templates can run
    // over several lines, so this one reads whole files.
    const pills = FILES.flatMap(({ name, lines }) =>
      Array.from(lines.join("\n").matchAll(/"[^"\n]*"|`[^`]*`/g), (m) => m[0])
        .filter((s) => /\brounded-full\b/.test(s) && /(?<![\w-])px-/.test(s))
        .map((s) => `${name}: ${s.replace(/\s+/g, " ")}`),
    );
    expect(pills).toEqual([]);
  });

  it("has no dividers between sections or rows", () => {
    expect(offenders(/\bdivide-[xy]\b|<hr\b|(?<![\w-])border-[tb](?![\w-])/)).toEqual([]);
  });

  it("has no em dashes, in copy or anywhere else", () => {
    expect(offenders(/—/)).toEqual([]);
  });

  it("sets type in the system face: no monospace, Inter, Geist or Instrument Serif", () => {
    expect(offenders(/\bfont-mono\b|monospace|\bInter\b|Geist|Instrument Serif/)).toEqual([]);
  });

  it("draws keyboard focus as a focus-ring outline, which forced-colors mode keeps", () => {
    // Hide the outline only with a focus-ring utility (styles/tokens.css), never
    // the bare class; a box-shadow focus ring vanishes under forced colors.
    expect(offenders(FOCUS_HIDDEN)).toEqual([]);
  });

  it("does not wash out disabled controls with low-opacity modifiers below 60%", () => {
    const allowedOpacity = (token: string): boolean => {
      const value = token.slice("disabled:opacity-".length);
      if (/^\d+$/.test(value)) return Number(value) >= 60;
      const pct = /^\[(\d+(?:\.\d+)?)%\]$/.exec(value);
      if (pct) return Number(pct[1]) >= 60;
      const dec = /^\[(\d*\.?\d+)\]$/.exec(value);
      if (dec) return Number(dec[1]) >= 0.6;
      return false;
    };
    expect(badTokens(/\bdisabled:opacity-(?:\d+|\[[^\]]+\])/g, allowedOpacity)).toEqual([]);
  });

  it("dims a disabled button that has no fill, since muted text alone looks enabled", () => {
    expect(offenders(/^(?!.*\bdisabled:opacity-).*\bdisabled:bg-transparent\b/)).toEqual([]);
  });

  it("keeps every focus outline in forced-colors mode, in the Highlight colour", () => {
    const text = (name: string) => FILES.find((f) => f.name === name)!.lines.join("\n");
    const forced = /@media \(forced-colors: ?active\) ?\{[^@]*outline(?:-color)?: ?[^;]*Highlight/;
    const tokens = text("styles/tokens.css");
    for (const utility of ["focus-ring", "focus-ring-within", "forced-focus-ring"]) {
      const block = tokens.match(new RegExp(`@utility ${utility} \\{[\\s\\S]*?\\n\\}`))?.[0];
      expect(block, utility).toMatch(forced);
    }
    expect(text("lib/launcher-css.ts")).toMatch(forced);
  });

  it("gives every hoverable button a semantic active: pressed state", () => {
    const found = FILES.filter((f) => f.name.endsWith(".tsx")).flatMap((f) =>
      pressedStateOffences(f.name, f.lines.join("\n")),
    );
    expect(found).toEqual([]);
  });

  it("finds a hoverable button missing an active: pressed state", () => {
    const sample = `
      <button type="button" className="hover:bg-interactive-hover">
      <button type="button" className="hover:bg-interactive-hover active:bg-interactive-hover">
      <button type="button" className={\`\${on ? "bg-brand" : "hover:text-emphasis"}\`}>
      <button type="button" className={\`\${on ? "bg-brand active:bg-brand-hover" : "hover:text-emphasis active:text-emphasis"}\`}>
      <button type="button" disabled className="hover:bg-interactive-hover">
      <button type="button" className="bg-transparent">`;
    expect(pressedStateOffences("s.tsx", sample)).toEqual(["s.tsx:2", "s.tsx:4"]);
  });

  it("gates hover: utilities to fine pointers and bans bare [@media(hover:hover)]", () => {
    const indexCss = FILES.find((f) => f.name === "index.css")!.lines.join("\n");
    expect(indexCss).toMatch(
      /@custom-variant hover\s*\{\s*@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*&:hover\s*\{\s*@slot;\s*\}\s*\}\s*\}/,
    );
    expect(offenders(/\[@media\s*\(\s*hover\s*:\s*hover\s*\)\]/)).toEqual([]);
  });

  it("wraps every :hover rule in launcher-css.ts with @media (hover: hover) and (pointer: fine)", () => {
    const launcher = FILES.find((f) => f.name === "lib/launcher-css.ts")!.lines.join("\n");
    const cssText = /export const launcherCss = `([\s\S]*?)`;/.exec(launcher)?.[1] ?? "";
    expect(cssText).toContain(":hover");
    expect(unguardedHoverRules(cssText)).toEqual([]);
  });

  it("rejects unguarded :hover rules in launcher CSS", () => {
    const sample = `
      [data-tellfix-launcher]:hover{background-color:var(--bg-brand-hover)}
      @media (hover: hover) and (pointer: fine){[data-tellfix-status] button:hover{color:var(--text-default)}}
      @media (hover:hover) and (pointer:fine){[data-tellfix-status] span:hover{color:var(--text-default)}}
      @media (hover: hover){[data-tellfix-status] a:hover{color:var(--text-emphasis)}}
    `;
    expect(unguardedHoverRules(sample)).toEqual(["[data-tellfix-launcher]:hover", "[data-tellfix-status] a:hover"]);
  });
});

/** Every CSS rule selector containing `:hover` that is not inside `@media (hover: hover) and (pointer: fine)`. */
function unguardedHoverRules(cssText: string): string[] {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const fineHoverMedia = /^@media\s*\(\s*hover\s*:\s*hover\s*\)\s*and\s*\(\s*pointer\s*:\s*fine\s*\)$/;
  const stack: boolean[] = [];
  const found: string[] = [];
  let header = "";

  for (const ch of stripped) {
    if (ch === "{") {
      const trimmed = header.trim();
      const inFineHover = stack.some(Boolean);
      if (!trimmed.startsWith("@") && trimmed.includes(":hover") && !inFineHover) {
        found.push(trimmed);
      }
      stack.push(fineHoverMedia.test(trimmed));
      header = "";
    } else if (ch === "}") {
      stack.pop();
      header = "";
    } else if (ch === ";") {
      header = "";
    } else {
      header += ch;
    }
  }
  return found;
}

type Theme = "light" | "dark";
type Rgba = { r: number; g: number; b: number; a: number };

function radixScaleVars(scales: Array<Record<string, string>>): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const scale of scales) {
    for (const [key, value] of Object.entries(scale)) {
      const alpha = /^([a-z]+)A(\d+)$/.exec(key);
      if (alpha) {
        vars[`--${alpha[1]}-a${alpha[2]}`] = value;
        continue;
      }
      const solid = /^([a-z]+)(\d+)$/.exec(key);
      if (solid) vars[`--${solid[1]}-${solid[2]}`] = value;
    }
  }
  return vars;
}

const RADIX_PRIMITIVES: Record<Theme, Record<string, string>> = {
  light: radixScaleVars([gray, grayA, redA, blackA]),
  dark: radixScaleVars([grayDark, grayDarkA, redDarkA, blackA]),
};

function parseTokenVars(cssText: string, theme: Theme): Record<string, string> {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const vars: Record<string, string> = {};
  for (const [, selectorText, body] of stripped.matchAll(/([^{}@]+)\{([^{}]+)\}/g)) {
    if (!selectorText || !body) continue;
    const selectors = selectorText.split(",").map((s) => s.trim());
    const applies =
      theme === "light" ? selectors.includes(":root") : selectors.includes(":root") || selectors.includes(".dark");
    if (!applies) continue;
    for (const [, prop, val] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      if (prop && val) vars[prop] = val.trim();
    }
  }
  return vars;
}

function resolveVar(
  name: string,
  tokens: Record<string, string>,
  primitives: Record<string, string>,
  depth = 0,
): string {
  if (depth > 10) throw new Error(`Circular CSS variable reference: ${name}`);
  const raw = tokens[name] ?? primitives[name];
  if (!raw) throw new Error(`Unknown CSS variable: ${name}`);
  const ref = /^var\(\s*(--[\w-]+)\s*\)$/.exec(raw)?.[1];
  return ref ? resolveVar(ref, tokens, primitives, depth + 1) : raw;
}

function parseColor(value: string): Rgba {
  const digits = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim())?.[1];
  if (digits) {
    if (digits.length === 3) {
      const [r, g, b] = digits;
      return {
        r: Number.parseInt(`${r}${r}`, 16),
        g: Number.parseInt(`${g}${g}`, 16),
        b: Number.parseInt(`${b}${b}`, 16),
        a: 1,
      };
    }
    return {
      r: Number.parseInt(digits.slice(0, 2), 16),
      g: Number.parseInt(digits.slice(2, 4), 16),
      b: Number.parseInt(digits.slice(4, 6), 16),
      a: digits.length === 8 ? Number.parseInt(digits.slice(6, 8), 16) / 255 : 1,
    };
  }
  const rgba =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/.exec(
      value.trim(),
    );
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] === undefined ? 1 : Number(rgba[4]),
    };
  }
  throw new Error(`Unsupported color format: ${value}`);
}

function composite(fg: Rgba, bg: Rgba): Rgba {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  };
}

function relativeLuminance({ r, g, b }: Rgba): number {
  const linear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(fg: Rgba, bg: Rgba): number {
  const opaqueFg = fg.a < 1 ? composite(fg, bg) : fg;
  const l1 = relativeLuminance(opaqueFg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const TOKENS_CSS = FILES.find((f) => f.name === "styles/tokens.css")!.lines.join("\n");

const CONTRAST_PAIRS: Array<{ fg: string; bg: string; base?: string }> = [
  // Neutral text hierarchy on opaque and interactive surfaces
  ...["--text-emphasis", "--text-default", "--text-muted"].flatMap((fg) => [
    { fg, bg: "--bg-background" },
    { fg, bg: "--bg-canvas" },
    { fg, bg: "--bg-subtle" },
    { fg, bg: "--bg-elevated" },
    { fg, bg: "--bg-interactive", base: "--bg-background" },
    { fg, bg: "--bg-interactive", base: "--bg-elevated" },
    { fg, bg: "--bg-interactive-hover", base: "--bg-background" },
    { fg, bg: "--bg-interactive-hover", base: "--bg-elevated" },
  ]),
  // Error text on neutral and tinted error surfaces (including DiscardStrip)
  { fg: "--text-error", bg: "--bg-background" },
  { fg: "--text-error", bg: "--bg-elevated" },
  { fg: "--text-error", bg: "--bg-error", base: "--bg-background" },
  { fg: "--text-error", bg: "--bg-error", base: "--bg-elevated" },
  { fg: "--text-error", bg: "--bg-error-hover", base: "--bg-background" },
  { fg: "--text-error", bg: "--bg-error-hover", base: "--bg-elevated" },
  // Brand text on primary buttons
  { fg: "--text-on-brand", bg: "--bg-brand" },
  { fg: "--text-on-brand", bg: "--bg-brand-hover", base: "--bg-background" },
  { fg: "--text-on-brand", bg: "--bg-brand-hover", base: "--bg-elevated" },
];

const CONTRAST_CASES: Array<[label: string, theme: Theme, fg: string, bg: string, base: string | undefined]> = (
  ["light", "dark"] as const
).flatMap((theme) =>
  CONTRAST_PAIRS.map((pair): [string, Theme, string, string, string | undefined] => [
    pair.base ? `${theme}: ${pair.fg} on ${pair.bg} (over ${pair.base})` : `${theme}: ${pair.fg} on ${pair.bg}`,
    theme,
    pair.fg,
    pair.bg,
    pair.base,
  ]),
);

describe("semantic token contrast (WCAG 2.2 AA)", () => {
  it.each(CONTRAST_CASES)("%s >= 4.5:1", (_label, theme, fg, bg, base) => {
    const tokens = parseTokenVars(TOKENS_CSS, theme);
    const primitives = RADIX_PRIMITIVES[theme];
    const colorOf = (name: string) => parseColor(resolveVar(name, tokens, primitives));
    const rawBg = colorOf(bg);
    const resolvedBg = rawBg.a < 1 ? composite(rawBg, colorOf(base ?? "--bg-background")) : rawBg;
    const ratio = contrastRatio(colorOf(fg), resolvedBg);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  // The border of a control, or of a field in error, needs 3:1 (SC 1.4.11).
  // --border-default is the hairline of panels, which carries nothing.
  it.each(
    (["light", "dark"] as const).flatMap((theme) =>
      [
        ["--border-interactive", "--bg-background"],
        ["--border-interactive", "--bg-canvas"],
        ["--border-interactive", "--bg-subtle"],
        ["--border-interactive", "--bg-elevated"],
        ["--border-error", "--bg-background"],
        ["--border-error", "--bg-canvas"],
        ["--border-error", "--bg-subtle"],
        ["--border-error", "--bg-elevated"],
      ].map(([fg, bg]) => [theme, fg!, bg!] as const),
    ),
  )("%s: %s on %s >= 3:1", (theme, fg, bg) => {
    const tokens = parseTokenVars(TOKENS_CSS, theme);
    const colorOf = (name: string) => parseColor(resolveVar(name, tokens, RADIX_PRIMITIVES[theme]));
    expect(contrastRatio(colorOf(fg), colorOf(bg))).toBeGreaterThanOrEqual(3);
  });
});

// The launcher and its status panel (lib/launcher-css.ts) paint before the full
// stylesheet loads, from a hand-copied set of token values. Keep each copy equal
// to what styles/tokens.css resolves to, so the two cannot drift apart.
describe("launcher token copies", () => {
  const launcher = FILES.find((f) => f.name === "lib/launcher-css.ts")!.lines.join("\n");
  const launcherVars = (selector: string): Record<string, string> => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const body = new RegExp(`(?:^|\\n|\`)${escaped}\\{([^}]*)\\}`).exec(launcher)?.[1] ?? "";
    const vars: Record<string, string> = {};
    for (const [, prop, val] of body.matchAll(/(--[\w-]+):([^;]+)(?:;|$)/g)) {
      if (prop && val && prop.startsWith("--") && !prop.startsWith("--shadow") && prop !== "--font-sans") {
        vars[prop] = val.trim();
      }
    }
    return vars;
  };
  const scopes: Array<[Theme, Record<string, string>]> = [
    ["light", launcherVars(":host,.dark")],
    ["dark", { ...launcherVars(":host,.dark"), ...launcherVars(".dark") }],
  ];

  it("reads the colour tokens in both themes", () => {
    for (const [, vars] of scopes) expect(Object.keys(vars)).toContain("--text-muted");
  });

  it.each(scopes)("%s: each copied colour equals styles/tokens.css", (theme, vars) => {
    const tokens = parseTokenVars(TOKENS_CSS, theme);
    const primitives = RADIX_PRIMITIVES[theme];
    for (const [name, value] of Object.entries(vars)) {
      expect(parseColor(value), `${theme} ${name}`).toEqual(parseColor(resolveVar(name, tokens, primitives)));
    }
  });
});
