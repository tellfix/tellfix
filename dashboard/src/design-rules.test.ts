import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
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
      /\boutline-none\b|\boutline-0\b|\[outline:\s*none\]|\b(?:focus|focus-visible|focus-within):(?:ring-(?!0\b)|shadow-)/g,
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

  it("finds the source it checks", () => {
    expect(FILES.some((f) => f.name === "index.css")).toBe(true);
    expect(FILES.some((f) => f.name.startsWith("pages/"))).toBe(true);
  });

  it("maps interactive and error borders to Radix step 9 while keeping default hairline", () => {
    const tokens = FILES.find((f) => f.name === "styles/tokens.css")?.text ?? "";
    expect(tokens).toMatch(/--border-default:\s*var\(--gray-3\);/);
    expect(tokens).toMatch(/--border-interactive:\s*var\(--gray-a9\);/);
    expect(tokens).toMatch(/--border-error:\s*var\(--red-a9\);/);
  });
});
