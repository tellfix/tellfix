import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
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

const FOCUS_RING_UTILITY = /\b(?:focus-ring|focus-ring-inset|forced-focus-ring|focus-ring-none)\b/;

function allTsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return allTsxFiles(full);
    return name.endsWith(".tsx") && !name.includes(".test.") ? [full] : [];
  });
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|(?<![:\\])\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, " "));
}

function readOpeningTag(text: string, start: number): string {
  let brace = 0;
  let quote: string | null = null;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && quote !== "`") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") brace++;
    else if (ch === "}") brace--;
    else if (ch === ">" && brace === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

function lineNumber(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text[i] === "\n") line++;
  return line;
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

  it("gives every native <button> a focus-ring utility", () => {
    const missing = allTsxFiles(SRC).flatMap((file) => {
      const name = relative(SRC, file);
      const cleaned = stripComments(readFileSync(file, "utf8"));
      const out: string[] = [];
      for (const m of cleaned.matchAll(/<button(?:\s|>)/g)) {
        const tag = readOpeningTag(cleaned, m.index);
        if (FOCUS_RING_UTILITY.test(tag)) continue;
        out.push(`${name}:${lineNumber(cleaned, m.index)}: <button> without focus-ring`);
      }
      return out;
    });
    expect(missing).toEqual([]);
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
});
