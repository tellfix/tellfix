import type { Setup } from "./detect.ts";

// The change `tellfix init` makes to one file, worked out as text: the file
// as it is and as it will be. Each edit is small and anchored on something
// the framework puts there (`</body>`, `<App />`, the imports), and when the
// anchor isn't there the edit gives up and the snippet is printed instead:
// a guess would break the app.

export const CLOUD = "https://app.tellfix.app";

/** The project the widget reports to, and the server it reports to. */
export interface Widget {
  key: string;
  /** The Tellfix server, without a trailing slash. */
  server: string;
}

export type Snippet = "component" | "init" | "tag";

export type Change =
  | { ok: true; after: string; snippet: Snippet }
  | { ok: false; why: string; snippet: Snippet };

function attr(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
}

/** The endpoint, for a server other than Tellfix Cloud, which the SDK
 *  reports to by default. */
function endpoint(widget: Widget): string | null {
  return widget.server === CLOUD ? null : `${widget.server}/ingest`;
}

export function component(widget: Widget): string {
  const to = endpoint(widget);
  return `<Tellfix projectKey="${attr(widget.key)}"${to ? ` endpoint="${attr(to)}"` : ""} />`;
}

export function initCall(widget: Widget, quote = '"', semi = ";"): string {
  const string = (value: string) => `${quote}${value.replaceAll("\\", "\\\\").replaceAll(quote, `\\${quote}`)}${quote}`;
  const to = endpoint(widget);
  return `init({ projectKey: ${string(widget.key)}${to ? `, endpoint: ${string(to)}` : ""} })${semi}`;
}

export function scriptTag(widget: Widget): string {
  return `<script src="${attr(`${widget.server}/widget.js`)}" data-project="${attr(widget.key)}" data-endpoint="${attr(`${widget.server}/ingest`)}"></script>`;
}

/** What to paste by hand, for each kind of snippet. */
export function snippetLines(kind: Snippet, widget: Widget): string[] {
  if (kind === "tag") return [scriptTag(widget)];
  if (kind === "component") return ['import { Tellfix } from "@tellfix/web/react";', "", component(widget)];
  return ['import { init } from "@tellfix/web";', "", initCall(widget)];
}

/** Whether the file already loads the widget, so there is nothing to add. */
export function hasTellfix(text: string): boolean {
  return text.includes("@tellfix/web") || (/\bwidget\.js\b/.test(text) && text.includes("data-project"));
}

// An import statement at the start of a line, up to its module's quoted
// name: named imports hold no quotes, so the first quoted string is it.
// `import.meta` and `import()` at the start of a line are not imports.
const IMPORT = /^import[\s{*][^;]*?["'][^"'\n]+["'][ \t]*;?/gm;
const DIRECTIVE = /^(?:\s*(["'])use [\w ]+\1;?[ \t]*\n)+/;

/** `statements` added after the file's last import, in the file's own quotes
 *  and semicolons. */
function afterImports(source: string, build: (quote: string, semi: string) => string[]): string {
  const imports = [...source.matchAll(IMPORT)];
  const last = imports.at(-1);
  if (!last) {
    const directive = DIRECTIVE.exec(source)?.[0] ?? "";
    const semi = /;\s*$/m.test(source) || source.trim() === "" ? ";" : "";
    const quote = source.includes("'") && !source.includes('"') ? "'" : '"';
    const rest = source.slice(directive.length);
    return `${directive}${build(quote, semi).join("\n")}\n${rest.startsWith("\n") ? "" : "\n"}${rest}`;
  }
  const text = last[0];
  const quote = text.trimEnd().replace(/;$/, "").endsWith("'") ? "'" : '"';
  const semi = text.trimEnd().endsWith(";") ? ";" : "";
  const at = (last.index ?? 0) + text.length;
  return `${source.slice(0, at)}\n${build(quote, semi).join("\n")}${source.slice(at)}`;
}

function importLine(names: string, from: string, quote: string, semi: string): string {
  return `import ${names} from ${quote}${from}${quote}${semi}`;
}

/** `line` put just before the last `</body>`, indented one step in from it. */
function beforeBodyEnd(source: string, line: string): string | null {
  const at = source.toLowerCase().lastIndexOf("</body>");
  if (at === -1) return null;
  const lineStart = source.lastIndexOf("\n", at - 1) + 1;
  const lead = source.slice(lineStart, at);
  if (/^[ \t]*$/.test(lead)) {
    // `</body>` on a line of its own: the new line goes above it.
    const step = lead.includes("\t") ? "\t" : "  ";
    return `${source.slice(0, lineStart)}${lead}${step}${line}\n${source.slice(lineStart)}`;
  }
  return `${source.slice(0, at)}${line}${source.slice(at)}`;
}

const APP_ELEMENT = /<App\s*\/>/;
const PAGE_COMPONENT = /<Component\s+\{\s*\.\.\.pageProps\s*\}\s*\/>/;

function nextAppFile(typescript: boolean, widget: Widget): string {
  return [
    ...(typescript ? ['import type { AppProps } from "next/app";'] : []),
    'import { Tellfix } from "@tellfix/web/react";',
    "",
    `export default function App({ Component, pageProps }${typescript ? ": AppProps" : ""}) {`,
    "  return (",
    "    <>",
    "      <Component {...pageProps} />",
    `      ${component(widget)}`,
    "    </>",
    "  );",
    "}",
    "",
  ].join("\n");
}

function withInit(source: string, widget: Widget): string {
  return afterImports(source, (quote, semi) => [
    importLine("{ init }", "@tellfix/web", quote, semi),
    "",
    initCall(widget, quote, semi),
  ]);
}

function withComponentImport(source: string): string {
  return afterImports(source, (quote, semi) => [importLine("{ Tellfix }", "@tellfix/web/react", quote, semi)]);
}

/** The file with the widget added, or why it can't be. `source` is null
 *  for a file that isn't there yet. */
export function editFor(setup: Exclude<Setup, { kind: "manual" }>, source: string | null, widget: Widget): Change {
  switch (setup.kind) {
    case "next-app": {
      if (source === null) return { ok: false, why: `${setup.file} is not there`, snippet: "component" };
      const body = beforeBodyEnd(source, component(widget));
      if (body === null) return { ok: false, why: `${setup.file} has no </body>`, snippet: "component" };
      return { ok: true, after: withComponentImport(body), snippet: "component" };
    }
    case "next-pages": {
      if (source === null) return { ok: true, after: nextAppFile(setup.typescript, widget), snippet: "component" };
      if (!PAGE_COMPONENT.test(source)) {
        return { ok: false, why: `${setup.file} does not render <Component {...pageProps} />`, snippet: "component" };
      }
      const wrapped = source.replace(PAGE_COMPONENT, (element) => `<>${element}${component(widget)}</>`);
      return { ok: true, after: withComponentImport(wrapped), snippet: "component" };
    }
    case "react": {
      if (source === null) return { ok: false, why: `${setup.file} is not there`, snippet: "component" };
      // Beside the app in a fragment, which is valid JSX wherever <App /> is.
      if (APP_ELEMENT.test(source)) {
        const wrapped = source.replace(APP_ELEMENT, (element) => `<>${element}${component(widget)}</>`);
        return { ok: true, after: withComponentImport(wrapped), snippet: "component" };
      }
      // A router or provider of its own instead: init() works in any app.
      return { ok: true, after: withInit(source, widget), snippet: "init" };
    }
    case "bundled": {
      if (source === null) return { ok: false, why: `${setup.file} is not there`, snippet: "init" };
      return { ok: true, after: withInit(source, widget), snippet: "init" };
    }
    case "html": {
      if (source === null) return { ok: false, why: `${setup.file} is not there`, snippet: "tag" };
      const after = beforeBodyEnd(source, scriptTag(widget));
      if (after === null) return { ok: false, why: `${setup.file} has no </body>`, snippet: "tag" };
      return { ok: true, after, snippet: "tag" };
    }
  }
}
