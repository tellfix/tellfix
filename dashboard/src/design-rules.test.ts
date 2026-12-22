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

const TRUNCATE_CLASS = /\b(?:truncate|line-clamp-)/;
const TRUNCATE_ALLOW = "truncate-ok:";
const TAG_START = /^<([A-Za-z][A-Za-z0-9_.]*)(?=[\s/>])/;
const TAG_CLOSE = /^<\/([A-Za-z][A-Za-z0-9_.]*)\s*>/;

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text[i] === "\n") line++;
  }
  return line;
}

function skipString(text: string, start: number): number {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === quote) return i + 1;
    i++;
  }
  return i;
}

function skipBrace(text: string, start: number): number {
  let depth = 1;
  let i = start + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipString(text, i);
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    i++;
  }
  return i;
}

/** Find the closing `>` of a JSX opening/self-closing tag, or -1 if not a tag. */
function findTagEnd(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipString(text, i);
      continue;
    }
    if (ch === "{") {
      i = skipBrace(text, i);
      continue;
    }
    if (ch === ";") return -1;
    if (ch === ">") return i;
    i++;
  }
  return -1;
}

interface ParsedAttrs {
  hasTitle: boolean;
  classValue: string | null;
  classOffset: number;
  nestedExprs: Array<{ text: string; offset: number }>;
}

function parseTagAttrs(text: string, from: number, to: number): ParsedAttrs {
  let hasTitle = false;
  let classValue: string | null = null;
  let classOffset = from;
  const nestedExprs: Array<{ text: string; offset: number }> = [];
  let i = from;
  while (i < to) {
    if (/\s/.test(text[i] ?? "")) {
      i++;
      continue;
    }
    if (text[i] === "{") {
      const end = skipBrace(text, i);
      nestedExprs.push({ text: text.slice(i + 1, end - 1), offset: i + 1 });
      i = end;
      continue;
    }
    const nameMatch = /^([A-Za-z_][\w:-]*)/.exec(text.slice(i, to));
    const attr = nameMatch?.[1];
    if (!attr) {
      i++;
      continue;
    }
    const attrStart = i;
    i += attr.length;
    while (i < to && /\s/.test(text[i] ?? "")) i++;
    if (text[i] !== "=") continue;
    i++;
    while (i < to && /\s/.test(text[i] ?? "")) i++;
    const valStart = i;
    if (text[i] === '"' || text[i] === "'") {
      i = skipString(text, i);
    } else if (text[i] === "{") {
      i = skipBrace(text, i);
      if (attr !== "className") nestedExprs.push({ text: text.slice(valStart + 1, i - 1), offset: valStart + 1 });
    }
    if (attr === "title") hasTitle = true;
    if (attr === "className") {
      classValue = text.slice(valStart, i);
      classOffset = attrStart;
    }
  }
  return { hasTitle, classValue, classOffset, nestedExprs };
}

function hasTruncateAllowComment(lines: string[], tagLine: number, classEndLine: number): boolean {
  const from = Math.max(0, tagLine - 2);
  const to = Math.min(lines.length - 1, classEndLine - 1);
  for (let i = from; i <= to; i++) {
    if (lines[i]?.includes(TRUNCATE_ALLOW)) return true;
  }
  return false;
}

function popTag(stack: Array<{ tag: string; covered: boolean }>, closingTag: string) {
  for (let s = stack.length - 1; s >= 0; s--) {
    if (stack[s]?.tag === closingTag) {
      stack.length = s;
      return;
    }
  }
}

/**
 * Every `file:line: <tag>` in TSX source where an element applies `truncate` or
 * `line-clamp-` without a `title` attribute on itself or an ancestor, an
 * enclosing `<Tip>`, or an explicit `truncate-ok:` comment.
 */
function truncationOffences(name: string, text: string): string[] {
  const lines = text.split("\n");
  const found: string[] = [];

  function checkTag(
    source: string,
    baseOffset: number,
    start: number,
    openMatch: RegExpExecArray,
    stack: Array<{ tag: string; covered: boolean }>,
    initialCovered: boolean,
  ): number {
    const tag = openMatch[1];
    if (!tag) return start + 1;
    const end = findTagEnd(source, start + openMatch[0].length);
    if (end === -1) return start + 1;

    const selfClosing = source[end - 1] === "/";
    const attrEnd = selfClosing ? end - 1 : end;
    const attrs = parseTagAttrs(source, start + openMatch[0].length, attrEnd);
    const parentCovered = stack.length > 0 ? Boolean(stack[stack.length - 1]?.covered) : initialCovered;
    const uncovered = attrs.classValue && TRUNCATE_CLASS.test(attrs.classValue) && !parentCovered && !attrs.hasTitle;
    if (uncovered) {
      const tagLine = lineAt(text, baseOffset + start);
      const classLine = lineAt(text, baseOffset + attrs.classOffset);
      const classEndLine = lineAt(text, baseOffset + attrEnd);
      if (!hasTruncateAllowComment(lines, tagLine, classEndLine)) {
        found.push(`${name}:${classLine}: <${tag}>`);
      }
    }
    for (const expr of attrs.nestedExprs) {
      scan(expr.text, baseOffset + expr.offset, parentCovered);
    }
    if (!selfClosing) {
      stack.push({ tag, covered: parentCovered || tag === "Tip" || attrs.hasTitle });
    }
    return end + 1;
  }

  function scan(source: string, baseOffset: number, initialCovered: boolean) {
    const stack: Array<{ tag: string; covered: boolean }> = [];
    let i = 0;
    while (i < source.length) {
      const ch = source[i];
      if (ch === "/" && source[i + 1] === "/") {
        const nl = source.indexOf("\n", i + 2);
        i = nl === -1 ? source.length : nl + 1;
        continue;
      }
      if (ch === "/" && source[i + 1] === "*") {
        const end = source.indexOf("*/", i + 2);
        i = end === -1 ? source.length : end + 2;
        continue;
      }
      if (ch !== "<") {
        i++;
        continue;
      }
      const closeMatch = TAG_CLOSE.exec(source.slice(i));
      if (closeMatch?.[1]) {
        popTag(stack, closeMatch[1]);
        i += closeMatch[0].length;
        continue;
      }
      const openMatch = TAG_START.exec(source.slice(i));
      i = openMatch ? checkTag(source, baseOffset, i, openMatch, stack, initialCovered) : i + 1;
    }
  }

  scan(text, 0, false);
  return found;
}

describe("design rules", () => {
  it.each(RULES)("$rule", ({ pattern, only }) => {
    expect(offences(pattern, only)).toEqual([]);
  });

  it("truncated text exposes full value via title or Tip", () => {
    const found = FILES.filter((f) => f.name.endsWith(".tsx")).flatMap(({ name, text }) =>
      truncationOffences(name, text),
    );
    expect(found).toEqual([]);
  });

  it("flags unrecoverable truncate and line-clamp elements while allowing title, Tip, and allowlist", () => {
    const sample = `
      function Sample({ text }: { text: string }) {
        return (
          <div>
            <span className="truncate">{text}</span>
            <h1 className="line-clamp-2">{text}</h1>
            <span className="truncate" title={text}>{text}</span>
            <a href="/" title={text}><span className="truncate">{text}</span></a>
            <Tip label={text}><span className="truncate">{text}</span></Tip>
            {/* truncate-ok: static chrome */}
            <span className="truncate">Static</span>
          </div>
        );
      }
    `;
    expect(truncationOffences("sample.tsx", sample)).toEqual(["sample.tsx:5: <span>", "sample.tsx:6: <h1>"]);
  });

  it("finds the source it checks", () => {
    expect(FILES.some((f) => f.name === "index.css")).toBe(true);
    expect(FILES.some((f) => f.name.startsWith("pages/"))).toBe(true);
  });
});
