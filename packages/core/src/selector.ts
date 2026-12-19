import type { ComponentInfo } from "@tellfix/shared";

/** The host-page element under a viewport point. `exclude` (the UI's own host
 *  element) and everything in it are skipped, so the answer is never the
 *  widget itself. The widget pins its host's `visibility` against the page's
 *  CSS, so hiding it for the lookup would not work; the stack under the point
 *  is read past it instead. */
export function elementAt(x: number, y: number, exclude?: HTMLElement): Element | null {
  if (!exclude) return document.elementFromPoint(x, y);
  if (typeof document.elementsFromPoint === "function") {
    return document.elementsFromPoint(x, y).find((el) => !exclude.contains(el)) ?? null;
  }
  // no elementsFromPoint (older engines, jsdom): hide it for the lookup
  const prev = exclude.style.visibility;
  exclude.style.visibility = "hidden";
  const el = document.elementFromPoint(x, y);
  exclude.style.visibility = prev;
  return el;
}

/** Best-effort CSS path to an element (id wins; else tag + :nth-of-type, depth ≤ 5). */
export function cssPath(el: Element | null): string | undefined {
  if (!el) return undefined;
  const parts: string[] = [];
  let node: Element | null = el;

  while (node && node.nodeType === 1 && parts.length < 5) {
    const current: Element = node;
    let sel = current.nodeName.toLowerCase();
    if (current.id) {
      const id = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(current.id) : current.id;
      parts.unshift(`${sel}#${id}`);
      break;
    }
    const parent: HTMLElement | null = current.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter((c) => c.nodeName === current.nodeName);
      if (siblings.length > 1) {
        sel += `:nth-of-type(${siblings.indexOf(current) + 1})`;
      }
    }
    parts.unshift(sel);
    node = parent;
  }

  return parts.join(" > ") || undefined;
}

// React keeps a "fiber" on every DOM node it renders. Its fields are React's
// internals, not an API: every one is optional here and checked before use,
// and anything unexpected means no component rather than an error.
interface Fiber {
  type?: unknown;
  return?: Fiber | null;
  /** The component that rendered this one in its JSX (dev builds). From
   *  React 19 it can also be a server component's info, with `name` and
   *  `owner`. */
  _debugOwner?: Fiber | null;
  owner?: Fiber | null;
  name?: unknown;
  /** Where the JSX is written: React 16 to 18 dev builds. */
  _debugSource?: { fileName?: unknown; lineNumber?: unknown; columnNumber?: unknown } | null;
  /** The stack where the JSX ran: React 19 dev builds. */
  _debugStack?: { stack?: unknown } | null;
}

/** Most component names kept, innermost first. */
const MAX_COMPONENTS = 6;
/** How far up the DOM to look for a node React rendered. */
const MAX_DOM_HOPS = 10;
/** A cap on any walk, in case React's links ever form a loop. */
const MAX_STEPS = 500;

function fiberOf(el: Element): Fiber | undefined {
  for (const key of Object.keys(el)) {
    // React 17 and later, then React 16.
    if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) {
      const fiber = (el as unknown as Record<string, unknown>)[key];
      return fiber && typeof fiber === "object" ? (fiber as Fiber) : undefined;
    }
  }
  return undefined;
}

/** A component's name, looking through `memo` and `forwardRef`; undefined
 *  for DOM elements, fragments, contexts and the like. */
function nameOf(type: unknown, depth = 0): string | undefined {
  if (depth > 3 || !type || (typeof type !== "function" && typeof type !== "object")) return undefined;
  const t = type as { displayName?: unknown; name?: unknown; render?: unknown; type?: unknown };
  if (typeof type === "object" && t.render === undefined && t.type === undefined) return undefined;
  if (typeof t.displayName === "string" && t.displayName) return t.displayName.slice(0, 100);
  if (typeof type === "function") return typeof t.name === "string" && t.name ? t.name.slice(0, 100) : undefined;
  return nameOf(t.render, depth + 1) ?? nameOf(t.type, depth + 1);
}

/** Names innermost first: the JSX owners in a dev build, else the
 *  components above the node in the tree. */
function componentNames(host: Fiber): string[] {
  const names: string[] = [];
  const add = (name: string | undefined) => {
    if (name && names.at(-1) !== name) names.push(name);
  };
  let owner = host._debugOwner;
  if (owner) {
    for (let i = 0; owner && i < MAX_STEPS && names.length < MAX_COMPONENTS; i++) {
      add(nameOf(owner.type) ?? (typeof owner.name === "string" ? owner.name.slice(0, 100) : undefined));
      owner = owner._debugOwner ?? owner.owner;
    }
    return names;
  }
  let fiber = host.return;
  for (let i = 0; fiber && i < MAX_STEPS && names.length < MAX_COMPONENTS; i++) {
    add(nameOf(fiber.type));
    fiber = fiber.return;
  }
  return names;
}

/** A file as the dev server serves it, without origin, query or the
 *  developer's own folders: `src/billing/Card.tsx`. */
function cleanFile(raw: string): string {
  let file = raw
    .replace(/[?#].*$/, "")
    .replace(/^[a-z][\w+.-]*:\/\/[^/]*/i, "") // origin, or webpack-internal://
    .replace(/^\/\([^)]*\)/, "") // webpack's (app-pages-browser) layer
    .replaceAll("\\", "/");
  const root = file.search(/\/(?:src|app|pages)\//);
  if (root >= 0) file = file.slice(root + 1);
  else
    file = file
      .split("/")
      .filter((part) => part && part !== ".")
      .slice(-3)
      .join("/");
  return file.replace(/^\.\//, "").slice(0, 300);
}

/** The first frame of a stack that is the app's own code, not React's. */
function sourceFromStack(stack: string): ComponentInfo["source"] {
  for (const frame of stack.split("\n").slice(0, 30)) {
    const text = frame.trim();
    // V8: `at Name (url:1:2)` or `at url:1:2`; Firefox and Safari: `Name@url:1:2`.
    const open = text.indexOf(" (");
    const where = text.startsWith("at ")
      ? open >= 0 && text.endsWith(")")
        ? text.slice(open + 2, -1)
        : text.slice(3)
      : text.slice(text.indexOf("@") + 1);
    const [, url, line, column] = /^(.+):(\d+):(\d+)$/.exec(where) ?? [];
    if (!url || /node_modules|react-(?:dom|jsx)|jsx-(?:dev-)?runtime|\breact\.(?:development|production)/.test(url)) {
      continue;
    }
    return { file: cleanFile(url), line: Number(line), column: Number(column) };
  }
  return undefined;
}

function sourceOf(host: Fiber): ComponentInfo["source"] {
  const s = host._debugSource;
  if (s && typeof s.fileName === "string" && typeof s.lineNumber === "number") {
    return {
      file: cleanFile(s.fileName),
      line: s.lineNumber,
      ...(typeof s.columnNumber === "number" && { column: s.columnNumber }),
    };
  }
  const stack = host._debugStack?.stack;
  return typeof stack === "string" ? sourceFromStack(stack) : undefined;
}

/** The React component an element belongs to, outermost name first, and in a
 *  development build where its JSX is written. Undefined on a page React
 *  didn't render, and never throws: it reads React's internals, which no
 *  release promises to keep. */
export function componentPath(el: Element | null): ComponentInfo | undefined {
  try {
    let host: Fiber | undefined;
    let node = el;
    for (let hops = 0; node && !host && hops < MAX_DOM_HOPS; hops++) {
      host = fiberOf(node);
      node = node.parentElement;
    }
    if (!host) return undefined;
    const stack = componentNames(host).reverse();
    const source = sourceOf(host);
    if (stack.length === 0 && !source) return undefined;
    return { stack, ...(source && { source }) };
  } catch {
    return undefined;
  }
}
