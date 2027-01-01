import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { blackA, gray, grayA, grayDark, grayDarkA, red, redA, redDark, redDarkA } from "@radix-ui/colors";
import { describe, expect, it } from "vitest";

// The design rules, held over the dashboard's own
// source (tests left out: they may name a class to ban it). Each rule is a
// pattern that must not appear; a failure lists every file:line that breaks it.

const ROOT = fileURLToPath(new URL(".", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(tsx?|css)$/.test(name) && !name.includes(".test.") ? [full] : [];
  });
}

const FILES = sourceFiles(ROOT).map((file) => ({
  name: relative(ROOT, file),
  text: readFileSync(file, "utf8"),
}));

/** Every `file:line: match` where `pattern` (global) matches. */
function offences(pattern: RegExp, only?: (name: string) => boolean): string[] {
  return FILES.filter((f) => !only || only(f.name)).flatMap(({ name, text }) =>
    text.split("\n").flatMap((line, i) => [...line.matchAll(pattern)].map((m) => `${name}:${i + 1}: ${m[0]}`)),
  );
}

const css = (name: string) => name.endsWith(".css");

// One class string: the text between a pair of quotes or backticks on a line.
const inOneClass = (a: string, b: string) =>
  new RegExp(`(["'\`])[^"'\`\n]*(?:${a}[^"'\`\n]*${b}|${b}[^"'\`\n]*${a})[^"'\`\n]*\\1`, "g");

const RULES: Array<{ rule: string; pattern: RegExp; only?: (name: string) => boolean }> = [
  // Regular and Bold only
  {
    rule: "weights are font-normal and font-bold",
    pattern: /\bfont-(?:thin|extralight|light|medium|semibold|extrabold|black)\b|\bfont-\[/g,
  },
  { rule: "CSS weights are 400 and 700", pattern: /font-weight:(?!\s*(?:400|700|normal|bold)\b)[^;]+/g, only: css },
  // text-xs 12, text-sm 14, text-lg 18, text-2xl 24
  { rule: "sizes are text-xs, text-sm, text-lg and text-2xl", pattern: /\btext-(?:base|xl|[3-9]xl|\[\d[^\]]*\])/g },
  {
    rule: "CSS sizes are 12, 14, 18 and 24px",
    pattern: /font-size:(?!\s*(?:(?:12|14|18|24)px|inherit)\b)[^;]+/g,
    only: css,
  },
  // neutral and red, red only for errors; links are text-emphasis, underlined
  {
    rule: "colours are neutral and red",
    pattern:
      /\b(?:text|bg|border|ring|fill|stroke|decoration|outline|from|via|to|shadow|accent|caret)-(?:blue|green|amber|yellow|orange|purple|violet|indigo|sky|emerald|teal|cyan|pink|rose|lime|info|success|warning|link)\b|\b(?:text|bg|border|fill|stroke)-\[(?:#|rgb|hsl|oklch)|(?:fill|stroke)="#(?!(?:4285F4|34A853|FBBC05|EA4335)")|gradient/g,
  },
  // three text shades, three surfaces
  {
    rule: "text is text-emphasis, text-default or text-muted",
    pattern: /\btext-(?:gray|black|white|neutral|zinc|slate|red)-|\btext-(?:placeholder|white|black)\b/g,
  },
  {
    rule: "surfaces are bg-background, bg-elevated or bg-interactive-hover",
    pattern:
      /\bbg-(?:gray|black|white|neutral|zinc|slate|red)-|\bbg-(?:subtle|canvas|white|black)\b|\bbg-interactive(?!-hover)\b/g,
  },
  { rule: "no em dashes", pattern: /—|&mdash;/g },
  { rule: "no pills", pattern: inOneClass("\\brounded-full\\b", "\\bpx-") },
  // a 2px tab underline marks the current tab; a bare border-t/-b is a rule
  { rule: "no dividers", pattern: /\bdivide-[xy]\b|<hr\b|\bSeparator\b|\bborder-[tby](?![\w-])/g },
  { rule: "no bordered cards", pattern: inOneClass("\\brounded-(?:xl|2xl)\\b", "\\bborder(?![\\w-])") },
  { rule: "no uppercase tracked labels", pattern: /\buppercase\b|\btracking-(?:wide|wider|widest)\b/g },
  // no animation, no transitions, no motion in JS
  {
    rule: "no animation",
    pattern:
      /@keyframes|\banimate-|(?<![\w-])(?:fade|zoom|slide|spin)-(?:in|out)\b|\bmotion-(?:safe|reduce):|behavior:\s*["']smooth["']|\.animate\(/g,
  },
  { rule: "CSS animates nothing", pattern: /\banimation(?:-name)?:(?!\s*none\b)[^;]*/g, only: css },
  {
    rule: "no transitions",
    pattern: /\btransition\b(?!:\s*none\b)|\btransition-|\bduration-\d|\bease-(?:in|out|linear|\[)/g,
  },
  { rule: "no press scale", pattern: /@utility press|\bpress-scale|\bscale-\d|\bactive:scale|\bscale:/g },
  // only what styles/tokens.css defines
  { rule: "no retired tokens", pattern: /\bborder-(?:subtle|error-subtle)\b/g },
  // keyboard focus survives forced-colors mode: hide the outline only with a
  // focus-ring utility (styles/tokens.css), never the bare class, and draw focus
  // as an outline, not a box-shadow ring, which forced colors drop
  {
    rule: "focus is a focus-ring outline",
    pattern:
      /\boutline-none\b|\boutline-0\b|\[outline:\s*none\]|\b(?:focus|focus-visible|focus-within):(?:ring-(?!0\b)|shadow-)|\bdata-\[state=open\]:ring-(?!0\b)/g,
  },
  // the widget's floor too: a disabled control stays readable
  {
    rule: "disabled controls dim to 60% at the lowest",
    pattern: /(?<![\w-])(?:disabled|aria-disabled|data-\[disabled\]):opacity-(?!(?:[6-9]\d|100)(?![\w.%-]))[^\s"'`]*/g,
  },
  // muted text alone is a shade off a control that rests muted or default
  // (nothing in light), so it would look ready to press
  {
    rule: "a disabled control with no fill, or that rests muted, dims too",
    pattern:
      /^(?!.*disabled\]?:opacity-)(?:.*(?:disabled:bg-transparent|data-\[disabled\]:text-muted)|(?=.*(?<![\w:\]-])text-(?:muted|default)(?![\w-])).*disabled:text-muted).*/g,
  },
  // hover-only media queries must also require a fine pointer so touch devices
  // that claim (hover: hover) do not get sticky hover states or hidden controls
  {
    rule: "hover media queries also require (pointer: fine)",
    pattern: /\[@media\s*\(\s*hover\s*:\s*hover\s*\)\]/g,
  },
];

/** A braced JSX attribute: braces nest up to five deep. */
const BRACED = Array.from({ length: 4 }).reduce<string>(
  (inner) => String.raw`\{(?:[^{}]|${inner})*\}`,
  String.raw`\{[^{}]*\}`,
);
/** A JSX opening tag. Looked ahead for, so one inside another's attribute is found too. */
const OPENING_TAG = new RegExp(String.raw`(?=(<[A-Za-z][\w.]*(?=[\s>])(?:[^<>{}"]|"[^"]*"|${BRACED})*>))`, "g");
const CLASS_NAME = new RegExp(String.raw`\sclassName=("[^"]*"|${BRACED})`);

/** Every element whose text can be cut off with no way to read the rest: it needs
 *  a `title` of its own, or a `truncate-ok:` comment just above saying what does it. */
function truncationOffences(name: string, text: string): string[] {
  return [...text.matchAll(OPENING_TAG)].flatMap((match) => {
    const tag = match[1] ?? "";
    if (!/\b(?:truncate|line-clamp-\d)/.test(CLASS_NAME.exec(tag)?.[1] ?? "") || /\stitle=/.test(tag)) return [];
    const before = text.slice(0, match.index).split("\n");
    return before.at(-2)?.includes("truncate-ok:") ? [] : [`${name}:${before.length}`];
  });
}

/** Every `<button>` that doesn't say how it shows keyboard focus. One that is
 *  always `disabled` never has it. */
function focusOffences(name: string, text: string): string[] {
  const shown = /(?<![\w-])(?:forced-focus-ring|focus-ring(?:-none)?)(?![\w-])/;
  return [...text.matchAll(OPENING_TAG)].flatMap((match) => {
    const tag = match[1] ?? "";
    // One in backticks is only named in a comment.
    if (!/^<button\b/.test(tag) || text[match.index - 1] === "`" || /\sdisabled(?=[\s>])/.test(tag) || shown.test(tag))
      return [];
    const newlines = text.slice(0, match.index).match(/\n/g)?.length ?? 0;
    return [`${name}:${newlines + 1}`];
  });
}

/** Every `role="switch"` using a 20px (`h-5`) track must expand its vertical
 *  hit area to at least 24px via `hit-target-y-sm`, `hit-target-y`, or `min-h-6`. */
function switchTargetOffences(name: string, text: string): string[] {
  const expanded = /\b(?:hit-target-y-sm|hit-target-y|min-h-6)\b/;
  return [...text.matchAll(OPENING_TAG)].flatMap((match) => {
    const tag = match[1] ?? "";
    if (text[match.index - 1] === "`" || !/\srole="switch"/.test(tag)) return [];
    const classes = CLASS_NAME.exec(tag)?.[1] ?? "";
    if (!/\bh-5\b/.test(classes) || expanded.test(classes)) return [];
    const newlines = text.slice(0, match.index).match(/\n/g)?.length ?? 0;
    return [`${name}:${newlines + 1}`];
  });
}

/** Every `TabsTrigger` that overrides the default `h-7` with `h-auto` must keep
 *  a >= 24px vertical pointer target via `min-h-6`+, `before:-inset-y-*`,
 *  vertical padding (`py-1.5`+ / `pb-2`+), or `border-b-2` + `pb-1.5`. */
function tabsTriggerTargetOffences(name: string, text: string): string[] {
  const hasFloor = (classes: string) =>
    /\bmin-h-(?:6|7|8|9|10|\[(?:2[4-9]|[3-9]\d)px\])\b/.test(classes) ||
    /\bbefore:-inset-y-/.test(classes) ||
    /\bpy-(?:1\.5|[2-9])\b/.test(classes) ||
    /\bpb-(?:2|[3-9])\b/.test(classes) ||
    (/\bborder-b-2\b/.test(classes) && /\bpb-1\.5\b/.test(classes));
  return [...text.matchAll(OPENING_TAG)].flatMap((match) => {
    const tag = match[1] ?? "";
    if (!/^<TabsTrigger\b/.test(tag) || text[match.index - 1] === "`") return [];
    const classes = CLASS_NAME.exec(tag)?.[1] ?? "";
    if (!/\bh-auto\b/.test(classes) || hasFloor(classes)) return [];
    const newlines = text.slice(0, match.index).match(/\n/g)?.length ?? 0;
    return [`${name}:${newlines + 1}`];
  });
}

/** Every desktop `lg:overflow-y-auto` scroll pane must reserve its scrollbar
 *  gutter with `lg:scrollbar-gutter-stable` so centered content does not shift
 *  horizontally when vertical scrollbars toggle. */
const scrollbarGutterOffences = (name: string, text: string) =>
  scrollPaneOffences(name, text, /(?<![\w:-])lg:scrollbar-gutter-stable(?![\w-])/);

/** It must also be `relative`: `sr-only` text is absolute, so in a pane that is
 *  not positioned it escapes to the document and stretches it past the window. */
const scrollPanePositionOffences = (name: string, text: string) =>
  scrollPaneOffences(name, text, /(?<![\w:-])relative(?![\w-])/);

/** The desktop scroll panes without the class `required` matches. */
function scrollPaneOffences(name: string, text: string, required: RegExp): string[] {
  const scrollPane = /(?<![\w:-])lg:overflow-y-auto(?![\w-])/;
  return [...text.matchAll(OPENING_TAG)].flatMap((match) => {
    const tag = match[1] ?? "";
    if (text[match.index - 1] === "`") return [];
    const classes = CLASS_NAME.exec(tag)?.[1] ?? "";
    if (!scrollPane.test(classes) || required.test(classes)) return [];
    const newlines = text.slice(0, match.index).match(/\n/g)?.length ?? 0;
    return [`${name}:${newlines + 1}`];
  });
}

/** `index.css` must not set `scrollbar-gutter` on `html`: ProjectLayout locks
 *  root overflow with `lg:overflow-hidden`, so a root gutter leaves a permanent
 *  dead strip beside the inner scroll panes. */
function rootScrollbarGutterOffences(cssText: string): string[] {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...stripped.matchAll(/(?:^|[},;\s])(html\b[^{}]*)\{([^{}]*)\}/g)].flatMap((match) => {
    const body = match[2] ?? "";
    return /\bscrollbar-gutter\b/.test(body) ? [`${(match[1] ?? "html").trim()} sets scrollbar-gutter`] : [];
  });
}

/** Extract the combined contents of every `@layer base { ... }` block in a CSS file. */
function baseLayerCss(cssText: string): string {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks: string[] = [];
  for (const match of stripped.matchAll(/@layer\s+base\s*\{/g)) {
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (i < stripped.length && depth > 0) {
      if (stripped[i] === "{") depth += 1;
      else if (stripped[i] === "}") depth -= 1;
      i += 1;
    }
    if (depth === 0) blocks.push(stripped.slice(start, i - 1));
  }
  return blocks.join("\n");
}

function hasBaseLinkFocusRing(cssText: string): boolean {
  const base = baseLayerCss(cssText);
  const hasFocusOutline =
    /a:focus-visible\s*\{[^{}]*outline\s*:[^;]*var\(--ring-focus\)/s.test(base) &&
    /a:focus-visible\s*\{[^{}]*outline-offset\s*:[^;]*var\(--focus-ring-offset/s.test(base);
  const hasForcedColors =
    /@media\s*\(\s*forced-colors\s*:\s*active\s*\)\s*\{[\s\S]*?a:focus-visible\s*\{[^{}]*outline-color\s*:\s*Highlight\b/s.test(
      base,
    );
  return hasFocusOutline && hasForcedColors;
}

describe("design rules", () => {
  it.each(RULES)("$rule", ({ pattern, only }) => {
    expect(offences(pattern, only)).toEqual([]);
  });

  it("text that can be cut off has its full value in a title", () => {
    const found = FILES.filter((f) => f.name.endsWith(".tsx")).flatMap((f) => truncationOffences(f.name, f.text));
    expect(found).toEqual([]);
  });

  it("finds text cut off without a title", () => {
    const sample = `
      <span className="truncate">{text}</span>
      <h1
        className={cn("line-clamp-2", wide && { a: "b" })}
        onClick={() => pick({ id })}
      >
      <SettingsPage title="Team"><span className="truncate">{text}</span></SettingsPage>
      <Menu className="w-52" trigger={<><span className="truncate">{text}</span></>}>
      <span className="truncate" title={text}>{text}</span>
      {/* truncate-ok: the row has the title */}
      <span className="truncate">{text}</span>
      <p className="line-clamp-none">{text}</p>`;
    expect(truncationOffences("s.tsx", sample)).toEqual(["s.tsx:2", "s.tsx:3", "s.tsx:7", "s.tsx:8"]);
  });

  it("every button of our own has a focus ring", () => {
    const found = FILES.filter((f) => f.name.endsWith(".tsx")).flatMap((f) => focusOffences(f.name, f.text));
    expect(found).toEqual([]);
  });

  it("finds a button without a focus ring", () => {
    const sample = `
      <button type="button" onClick={() => pick({ id })}>
      <button className={cn("text-xs", on && "focus-ring-inset")}>
      <button className={cn("text-xs focus-ring", on && "focus-ring-inset")}>
      <button className="forced-focus-ring">
      <button type="button" disabled className="opacity-40">
      <button disabled={busy} className="opacity-40">
      <Button onClick={save}>`;
    expect(focusOffences("s.tsx", sample)).toEqual(["s.tsx:2", "s.tsx:3", "s.tsx:7"]);
  });

  it("every h-5 switch expands its hit target to at least 24px", () => {
    const found = FILES.filter((f) => f.name.endsWith(".tsx")).flatMap((f) => switchTargetOffences(f.name, f.text));
    expect(found).toEqual([]);
  });

  it("finds an h-5 switch without hit-target expansion", () => {
    const sample = `
      <button type="button" role="switch" className="flex h-5 w-9 items-center">
      <button type="button" role="switch" className="hit-target-y-sm flex h-5 w-9 items-center">
      <button type="button" role="switch" className={cn("flex h-5 w-9 min-h-6")}>
      <button type="button" role="switch" className="flex h-6 w-10 items-center">`;
    expect(switchTargetOffences("s.tsx", sample)).toEqual(["s.tsx:2"]);
  });

  it("every h-auto TabsTrigger keeps at least a 24px vertical hit target", () => {
    const found = FILES.filter((f) => f.name.endsWith(".tsx")).flatMap((f) =>
      tabsTriggerTargetOffences(f.name, f.text),
    );
    expect(found).toEqual([]);
  });

  it("finds an h-auto TabsTrigger without a 24px target floor", () => {
    const sample = `
      <TabsTrigger value="a" className="h-auto px-0 pb-1 border-b-2 text-xs">
      <TabsTrigger value="b" className="relative h-auto px-0 pb-1 border-b-2 text-xs before:absolute before:-inset-y-0.5 before:inset-x-0 before:content-['']">
      <TabsTrigger value="c" className="h-auto px-2.5 py-1.5 border-b-2 text-sm">
      <TabsTrigger value="d" className="h-auto px-0 pb-1.5 border-b-2 text-xs">
      <TabsTrigger value="e" className="h-auto min-h-6 text-xs">
      <TabsTrigger value="f" className="h-auto px-0 text-xs">
      <TabsTrigger value="g">`;
    expect(tabsTriggerTargetOffences("s.tsx", sample)).toEqual(["s.tsx:2", "s.tsx:7"]);
  });

  it("every desktop lg:overflow-y-auto pane declares lg:scrollbar-gutter-stable", () => {
    const found = FILES.filter((f) => f.name.endsWith(".tsx")).flatMap((f) => scrollbarGutterOffences(f.name, f.text));
    expect(found).toEqual([]);
  });

  it("finds a desktop lg:overflow-y-auto pane without lg:scrollbar-gutter-stable", () => {
    const sample = `
      <div className="min-h-0 flex-1 lg:overflow-y-auto">
      <div className={cn("min-h-0 flex-1", "lg:overflow-y-auto")}>
      <div className="min-h-0 flex-1 lg:overflow-y-auto lg:scrollbar-gutter-stable">
      <div className={cn("min-h-0 flex-1 lg:overflow-y-auto", "lg:scrollbar-gutter-stable")}>
      <div className="max-h-60 overflow-y-auto">`;
    expect(scrollbarGutterOffences("s.tsx", sample)).toEqual(["s.tsx:2", "s.tsx:3"]);
  });

  it("every desktop lg:overflow-y-auto pane is relative", () => {
    const found = FILES.filter((f) => f.name.endsWith(".tsx")).flatMap((f) =>
      scrollPanePositionOffences(f.name, f.text),
    );
    expect(found).toEqual([]);
  });

  it("finds a desktop lg:overflow-y-auto pane that is not relative", () => {
    const sample = `
      <div className="min-h-0 flex-1 lg:overflow-y-auto">
      <div className={cn("min-h-0 flex-1", "lg:overflow-y-auto")}>
      <div className="relative min-h-0 flex-1 lg:overflow-y-auto">
      <div className="max-h-60 overflow-y-auto">`;
    expect(scrollPanePositionOffences("s.tsx", sample)).toEqual(["s.tsx:2", "s.tsx:3"]);
  });

  it("index.css does not set scrollbar-gutter on html", () => {
    const indexCss = FILES.find((f) => f.name === "index.css")?.text ?? "";
    expect(indexCss).not.toBe("");
    expect(rootScrollbarGutterOffences(indexCss)).toEqual([]);
  });

  it("finds scrollbar-gutter on html in CSS", () => {
    const sample = `
      @layer base {
        html {
          overflow-x: hidden;
          scrollbar-gutter: stable;
        }
        body {
          overflow-x: hidden;
        }
      }
      html, body { scrollbar-gutter: stable both-edges; }`;
    expect(rootScrollbarGutterOffences(sample)).toEqual([
      "html sets scrollbar-gutter",
      "html, body sets scrollbar-gutter",
    ]);
  });

  it("links inherit the focus ring from @layer base in index.css", () => {
    const indexCss = FILES.find((f) => f.name === "index.css")!.text;
    expect(hasBaseLinkFocusRing(indexCss)).toBe(true);
    // Placing the rule outside @layer base would outrank @layer utilities.
    expect(
      hasBaseLinkFocusRing(
        "a:focus-visible { outline: 3px solid var(--ring-focus); outline-offset: var(--focus-ring-offset, 0px); } @media (forced-colors: active) { a:focus-visible { outline-color: Highlight; } }",
      ),
    ).toBe(false);
  });

  it("gates hover: utilities to fine pointers", () => {
    const indexCss = FILES.find((f) => f.name === "index.css")!.text;
    expect(indexCss).toMatch(
      /@custom-variant hover\s*\{\s*@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*&:hover\s*\{\s*@slot;\s*\}\s*\}\s*\}/,
    );
  });

  it("finds the source it checks", () => {
    expect(FILES.some((f) => f.name === "index.css")).toBe(true);
    expect(FILES.some((f) => f.name.startsWith("pages/"))).toBe(true);
  });
});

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
  light: radixScaleVars([gray, grayA, red, redA, blackA]),
  dark: radixScaleVars([grayDark, grayDarkA, redDark, redDarkA, blackA]),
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

const TOKENS_CSS = FILES.find((f) => f.name === "styles/tokens.css")!.text;

const CONTRAST_PAIRS: Array<{ fg: string; bg: string; base?: string }> = [
  // Neutral text hierarchy on opaque and interactive surfaces
  ...["--text-emphasis", "--text-default", "--text-muted"].flatMap((fg) => [
    { fg, bg: "--bg-background" },
    { fg, bg: "--bg-elevated" },
    { fg, bg: "--bg-interactive-hover", base: "--bg-background" },
    { fg, bg: "--bg-interactive-hover", base: "--bg-elevated" },
  ]),
  // Error text on neutral and tinted error surfaces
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

  // A control's own shape needs 3:1 (SC 1.4.11): the off switch's track on what
  // it sits on, its thumb on the track, and the border of a control or a field
  // in error. --border-default is the hairline of panels, which carries nothing.
  it.each(
    (["light", "dark"] as const).flatMap((theme) =>
      [
        ["--bg-control-off", "--bg-background"],
        ["--bg-control-off", "--bg-elevated"],
        ["--bg-background", "--bg-control-off"],
        ["--border-interactive", "--bg-background"],
        ["--border-interactive", "--bg-elevated"],
        ["--border-error", "--bg-background"],
        ["--border-error", "--bg-elevated"],
      ].map(([fg, bg]) => [theme, fg!, bg!] as const),
    ),
  )("%s: %s on %s >= 3:1", (theme, fg, bg) => {
    const tokens = parseTokenVars(TOKENS_CSS, theme);
    const colorOf = (name: string) => parseColor(resolveVar(name, tokens, RADIX_PRIMITIVES[theme]));
    expect(contrastRatio(colorOf(fg), colorOf(bg))).toBeGreaterThanOrEqual(3);
  });
});
