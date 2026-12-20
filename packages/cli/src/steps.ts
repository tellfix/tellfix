import { oneLine } from "./format.ts";

// A session replay is rrweb's event log: a snapshot of the page, then every
// change to it and everything the user did. That is a lot of JSON and no
// story, so this reads it into the story: what they opened, clicked, typed
// in and scrolled, and when. Only what the log holds: typed values are
// masked before they leave the browser, so a step says where they typed,
// never what.
//
// Nothing here needs Node: the backend's MCP server reads replays into steps
// with this same module (backend/src/mcp/steps.ts).

/** The most a session log may unpack to. The widget's 60-second cap makes a
 *  few MB; a report comes from anyone, so a small upload that unpacks to
 *  gigabytes stops here, not in this machine's memory. */
export const MAX_SESSION_BYTES = 200 * 1024 * 1024;

export class SessionTooBigError extends Error {
  constructor() {
    super(`the session log unpacks to more than ${MAX_SESSION_BYTES} bytes`);
    this.name = "SessionTooBigError";
  }
}

/** A session log's text: gzipped as the widget sends it, or plain. */
export async function sessionText(bytes: Uint8Array, limit = MAX_SESSION_BYTES): Promise<string> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    if (bytes.byteLength > limit) throw new SessionTooBigError();
    return new TextDecoder().decode(bytes);
  }
  const reader = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new SessionTooBigError();
    }
    chunks.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(whole);
}

/** The events in a session log's text: `{ v, events, audioOffsetMs }` as the
 *  widget sends it, or a bare array. */
export function sessionEvents(text: string): unknown[] {
  const parsed: unknown = JSON.parse(text);
  if (Array.isArray(parsed)) return parsed;
  if (typeof parsed === "object" && parsed !== null && "events" in parsed && Array.isArray(parsed.events)) {
    return parsed.events;
  }
  return [];
}

/** One thing the user did, `at` milliseconds into the recording. */
export interface Step {
  at: number;
  text: string;
}

// rrweb's numbers, as its log writes them.
const EVENT = { fullSnapshot: 2, incremental: 3, meta: 4 } as const;
const SOURCE = { mutation: 0, mouse: 2, scroll: 3, resize: 4, input: 5 } as const;
const MOUSE = { click: 2, contextMenu: 3, doubleClick: 4 } as const;
const NODE = { document: 0, element: 2, text: 3 } as const;

/** How deep a page's nodes go before the rest is left out: far past any
 *  real page, short of what would make reading it slow. */
const MAX_DEPTH = 1_000;

/** Scrolls closer together than this are one scroll. */
const SCROLL_GAP_MS = 1_500;

interface PageNode {
  type: number;
  tag: string;
  attributes: Map<string, string>;
  text: string;
  parent: number | undefined;
  children: number[];
}

type Json = Record<string, unknown>;

function record(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The page as the log has built it so far, by rrweb's node ids. */
class Page {
  private readonly nodes = new Map<number, PageNode>();

  reset(): void {
    this.nodes.clear();
  }

  /** A serialized node and everything under it, placed under `parent`
   *  before `next` (at the end when `next` isn't there). */
  add(serialized: unknown, parent: number | undefined, next?: number): void {
    // A loop, not recursion: a session comes from anyone, and a tree nested
    // deep enough would run out of stack. Past MAX_DEPTH nothing is placed.
    const queue: [unknown, number | undefined, number | undefined, number][] = [[serialized, parent, next, 0]];
    for (let item = queue.pop(); item; item = queue.pop()) {
      const [raw, under, before, depth] = item;
      const node = record(raw);
      const id = num(node?.id);
      if (!node || id === undefined || depth > MAX_DEPTH) continue;
      const attributes = new Map<string, string>();
      for (const [name, value] of Object.entries(record(node.attributes) ?? {})) {
        if (typeof value === "string") attributes.set(name, value);
        else if (typeof value === "number" || typeof value === "boolean") attributes.set(name, String(value));
      }
      this.nodes.set(id, {
        type: num(node.type) ?? -1,
        tag: (str(node.tagName) ?? "").toLowerCase(),
        attributes,
        text: str(node.textContent) ?? "",
        parent: under,
        children: [],
      });
      const siblings = under === undefined ? undefined : this.nodes.get(under)?.children;
      if (siblings) {
        const at = before === undefined ? -1 : siblings.indexOf(before);
        if (at === -1) siblings.push(id);
        else siblings.splice(at, 0, id);
      }
      // Pushed last first, so they come off the queue in order and append.
      const children = list(node.childNodes);
      for (let i = children.length - 1; i >= 0; i -= 1) queue.push([children[i], id, undefined, depth + 1]);
    }
  }

  remove(id: number): void {
    const node = this.nodes.get(id);
    if (!node) return;
    const siblings = node.parent === undefined ? undefined : this.nodes.get(node.parent)?.children;
    const at = siblings?.indexOf(id) ?? -1;
    if (siblings && at !== -1) siblings.splice(at, 1);
    this.forget(id);
  }

  /** A node and everything under it, gone from the page: nothing removed
   *  can name a control that's there now (a label for a reused id). */
  private forget(id: number): void {
    // A loop, as `add` is: every node it placed goes, however deep.
    const queue = [id];
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      const node = this.nodes.get(next);
      if (!node) continue;
      this.nodes.delete(next);
      for (const child of node.children) queue.push(child);
    }
  }

  setText(id: number, value: string): void {
    const node = this.nodes.get(id);
    if (node) node.text = value;
  }

  setAttribute(id: number, name: string, value: unknown): void {
    const node = this.nodes.get(id);
    if (!node) return;
    if (value === null) node.attributes.delete(name);
    else if (typeof value === "string") node.attributes.set(name, value);
  }

  get(id: number): PageNode | undefined {
    return this.nodes.get(id);
  }

  /** The words a person sees in a node: its text, top to bottom. */
  words(id: number, depth = 0): string {
    const node = this.nodes.get(id);
    if (!node || depth > 30) return "";
    if (node.type === NODE.text) return node.text;
    if (node.tag === "script" || node.tag === "style" || node.tag === "noscript") return "";
    const own = node.tag === "img" ? (node.attributes.get("alt") ?? "") : "";
    return [own, ...node.children.map((child) => this.words(child, depth + 1))].join(" ");
  }

  /** The text of a `<label for=id>`, for a field that has one. */
  labelFor(fieldId: string): string | undefined {
    for (const [id, node] of this.nodes) {
      if (node.tag === "label" && node.attributes.get("for") === fieldId) return this.words(id);
    }
    return undefined;
  }

  /** The node, or the control it is part of: a click on the icon in a button
   *  is a click on the button. */
  control(id: number): [number, PageNode] | undefined {
    let element: [number, PageNode] | undefined;
    let at: number | undefined = id;
    for (let depth = 0; at !== undefined && depth < 8; depth += 1) {
      const node = this.nodes.get(at);
      if (!node) break;
      if (interactive(node)) return [at, node];
      // Without a control around it, the element itself: a click lands on
      // text, but the text's element is what has a name.
      if (!element && node.type === NODE.element) element = [at, node];
      at = node.parent;
    }
    return element;
  }
}

const CONTROL_TAGS = new Set(["a", "button", "input", "select", "textarea", "summary", "option", "label"]);
const CONTROL_ROLES = new Set([
  "button",
  "link",
  "tab",
  "menuitem",
  "checkbox",
  "radio",
  "switch",
  "option",
  "combobox",
]);

function interactive(node: PageNode): boolean {
  return CONTROL_TAGS.has(node.tag) || CONTROL_ROLES.has(node.attributes.get("role") ?? "");
}

/** What a control is called on screen: `the "Pay now" button`. */
function named(page: Page, id: number): string {
  const found = page.control(id);
  if (!found) return "something the replay doesn't name";
  const [at, node] = found;
  const attr = (name: string) => node.attributes.get(name)?.trim() || undefined;
  const role = attr("role");
  const type = (attr("type") ?? "text").toLowerCase();
  const wrapping = (() => {
    let up = node.parent;
    for (let depth = 0; up !== undefined && depth < 4; depth += 1) {
      const parent = page.get(up);
      if (parent?.tag === "label") return page.words(up);
      up = parent?.parent;
    }
    return undefined;
  })();
  const fieldId = attr("id");
  const words = oneLine(page.words(at), 60) || undefined;
  const pressable = node.tag === "input" && ["button", "submit", "reset", "image"].includes(type);
  const field = (node.tag === "input" && !pressable) || node.tag === "select" || node.tag === "textarea";
  const label = oneLine(
    attr("aria-label") ??
      (field
        ? (fieldId && page.labelFor(fieldId)) || wrapping || attr("placeholder") || attr("name") || ""
        : (words ?? attr("title") ?? attr("alt") ?? attr("value") ?? "")),
    60,
  );

  let kind: string | undefined;
  if (node.tag === "a" || role === "link") kind = "link";
  else if (node.tag === "button" || role === "button" || pressable) kind = "button";
  else if ((node.tag === "input" && type === "checkbox") || role === "checkbox" || role === "switch") kind = "checkbox";
  else if ((node.tag === "input" && type === "radio") || role === "radio") kind = "option";
  else if (node.tag === "select" || role === "combobox") kind = "menu";
  else if (node.tag === "textarea") kind = "text box";
  else if (node.tag === "input") kind = "field";
  else if (role === "tab") kind = "tab";
  else if (role === "menuitem" || node.tag === "option" || role === "option") kind = "menu item";

  if (kind && label) return `the "${label}" ${kind}`;
  if (kind) return `a ${kind}${fieldId ? ` (#${fieldId})` : ""}`;
  const tag = node.tag || "element";
  const name = fieldId ? `${tag}#${fieldId}` : attr("class") ? `${tag}.${attr("class")?.split(/\s+/)[0] ?? ""}` : tag;
  return label ? `"${label}" (${name})` : name;
}

function path(href: string): string {
  try {
    const url = new URL(href);
    return `${url.origin}${url.pathname}${url.search}`;
  } catch {
    return href;
  }
}

/** When the recording began: its first event's timestamp, in epoch ms. The
 *  steps count from here, and the page's trail is lined up against it. */
export function sessionStart(events: readonly unknown[]): number | undefined {
  return num(record(events[0])?.timestamp);
}

/** The steps in a session's events, in order. */
export function sessionSteps(events: readonly unknown[]): Step[] {
  const steps: Step[] = [];
  const page = new Page();
  const start = sessionStart(events) ?? 0;
  let end = start;
  let href: string | undefined;
  let documentId: number | undefined;
  // The last step that can grow: typing goes on in one field, a scroll goes on.
  let typing: { id: number; step: Step } | undefined;
  let scrolling: { id: number; step: Step; last: number } | undefined;

  const push = (at: number, text: string): Step => {
    const step = { at: Math.max(0, at - start), text };
    steps.push(step);
    return step;
  };

  for (const raw of events) {
    const event = record(raw);
    const at = num(event?.timestamp);
    if (!event || at === undefined) continue;
    end = Math.max(end, at);
    const data = record(event.data) ?? {};

    if (event.type === EVENT.meta) {
      const next = str(data.href);
      const size = num(data.width) && num(data.height) ? ` (${num(data.width)}x${num(data.height)})` : "";
      if (next && next !== href) push(at, `${href ? "went to" : "opened"} ${path(next)}${href ? "" : size}`);
      href = next ?? href;
      continue;
    }
    if (event.type === EVENT.fullSnapshot) {
      page.reset();
      const root = record(data.node);
      documentId = num(root?.id);
      page.add(root, undefined);
      typing = undefined;
      continue;
    }
    if (event.type !== EVENT.incremental) continue;

    const source = num(data.source);
    if (source === SOURCE.mutation) {
      for (const removed of list(data.removes)) {
        const id = num(record(removed)?.id);
        if (id !== undefined) page.remove(id);
      }
      for (const added of list(data.adds)) {
        const add = record(added);
        page.add(add?.node, num(add?.parentId), num(add?.nextId));
      }
      for (const changed of list(data.texts)) {
        const text = record(changed);
        const id = num(text?.id);
        if (id !== undefined) page.setText(id, str(text?.value) ?? "");
      }
      for (const changed of list(data.attributes)) {
        const change = record(changed);
        const id = num(change?.id);
        if (id === undefined) continue;
        for (const [name, value] of Object.entries(record(change?.attributes) ?? {}))
          page.setAttribute(id, name, value);
      }
    } else if (source === SOURCE.mouse) {
      const id = num(data.id);
      const kind = num(data.type);
      if (id === undefined) continue;
      if (kind === MOUSE.click) push(at, `clicked ${named(page, id)}`);
      else if (kind === MOUSE.doubleClick) push(at, `double-clicked ${named(page, id)}`);
      else if (kind === MOUSE.contextMenu) push(at, `right-clicked ${named(page, id)}`);
      else continue;
      typing = undefined;
    } else if (source === SOURCE.input) {
      const id = num(data.id);
      if (id === undefined) continue;
      const node = page.get(id);
      const type = node?.attributes.get("type")?.toLowerCase();
      if (typeof data.isChecked === "boolean" && (type === "checkbox" || type === "radio")) {
        // A radio button's neighbours report going off; only the one turned on is a step.
        if (type === "radio" && !data.isChecked) continue;
        push(at, `${type === "radio" ? "picked" : data.isChecked ? "ticked" : "unticked"} ${named(page, id)}`);
        typing = undefined;
      } else if (node?.tag === "select") {
        push(at, `chose from ${named(page, id)}`);
        typing = undefined;
      } else if (typing?.id !== id || steps.at(-1) !== typing.step) {
        // Typing goes on only while nothing else happened in between.
        typing = { id, step: push(at, `typed in ${named(page, id)}`) };
      }
    } else if (source === SOURCE.scroll) {
      const id = num(data.id);
      const y = num(data.y);
      if (id === undefined || y === undefined) continue;
      const onPage = id === documentId || ["html", "body"].includes(page.get(id)?.tag ?? "");
      const text = `scrolled ${onPage ? "the page" : named(page, id)} to ${Math.round(y)} px from the top`;
      // Only the latest step grows: a scroll after a click is a new step.
      if (scrolling?.id === id && steps.at(-1) === scrolling.step && at - scrolling.last < SCROLL_GAP_MS) {
        scrolling.step.text = text;
        scrolling.last = at;
      } else {
        scrolling = { id, step: push(at, text), last: at };
      }
    } else if (source === SOURCE.resize) {
      const width = num(data.width);
      const height = num(data.height);
      if (width && height) push(at, `resized the window to ${width}x${height}`);
    }
  }

  if (steps.length > 0) push(end, "the recording ends");
  return steps;
}

/** `m:ss`, as a video player counts. */
export function clock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function stepLines(steps: readonly Step[]): string[] {
  return steps.map((step) => `${clock(step.at)}  ${step.text}`);
}

// A native app sends its steps already named (the `events` part, an
// `AppEventLog`): screens, taps, typing, scrolls, the app going to the
// background, network changes and the host's own log lines. This reads them
// into the same steps a session replay gives, so steps.txt, `issue view`,
// the MCP server and tickets show an app report as they show a web one.

/** How long an app's log line may run as a step. */
const APP_LOG_MAX = 300;
/** How long a label from an app may run. */
const APP_LABEL_MAX = 60;

/** The events in an app's `events` part: `{ v, events }`, or a bare array. */
export function appEvents(text: string): unknown[] {
  return sessionEvents(text);
}

/** A crash to place among an app's steps: when, and what kind. */
export interface StepCrash {
  kind: "crash" | "anr" | "hang";
  /** Milliseconds before the report, as an event's `at`. */
  at: number;
}

function quoted(value: unknown): string | undefined {
  const text = str(value) && oneLine(str(value) ?? "", APP_LABEL_MAX);
  return text ? `"${text}"` : undefined;
}

/** What a tapped element is called: `the "Pay now" button`. */
function tapped(event: Json): string {
  const label = quoted(event.label);
  const element = str(event.element) && oneLine(str(event.element) ?? "", 30).toLowerCase();
  const id = str(event.id) && oneLine(str(event.id) ?? "", APP_LABEL_MAX);
  if (label && element) return `the ${label} ${element}`;
  if (label) return label;
  if (id) return element ? `the ${element} ${id}` : id;
  if (element) return `a ${element}`;
  const x = num(event.x);
  const y = num(event.y);
  return x !== undefined && y !== undefined ? `the screen at ${Math.round(x)}, ${Math.round(y)}` : "the screen";
}

const CRASH_STEP: Record<StepCrash["kind"], string> = {
  crash: "the app crashed",
  anr: "the app stopped responding and was closed (ANR)",
  hang: "the app hung",
};

/** The step `appSteps` places a crash of this kind as. */
export function crashStepText(kind: StepCrash["kind"]): string {
  return CRASH_STEP[kind];
}

/**
 * The steps in an app's events, oldest first. `at` counts from the first
 * event (an event's own `at` is time before the report, counting down), and
 * the last step is the report being started. A crash, when the report has
 * one, is placed among them by its time. Events of a type this doesn't know
 * are left out.
 */
export function appSteps(events: readonly unknown[], crash?: StepCrash): Step[] {
  const timed = events
    .map((raw, order) => ({ event: record(raw), order }))
    .filter(
      (item): item is { event: Json; order: number } =>
        num(item.event?.at) !== undefined && (num(item.event?.at) ?? -1) >= 0,
    )
    .sort((a, b) => (num(b.event.at) ?? 0) - (num(a.event.at) ?? 0) || a.order - b.order);
  const first = Math.max(num(timed[0]?.event.at) ?? 0, crash?.at ?? 0);
  const steps: Step[] = [];
  let typing: { field: string; step: Step } | undefined;
  let scrolling: { key: string; step: Step; last: number } | undefined;
  let crashed = crash === undefined;

  const push = (ago: number, text: string): Step => {
    // The crash goes before anything that happened after it.
    if (!crashed && crash && crash.at > ago) {
      crashed = true;
      steps.push({ at: first - crash.at, text: CRASH_STEP[crash.kind] });
    }
    const step = { at: first - ago, text };
    steps.push(step);
    return step;
  };

  for (const { event } of timed) {
    const ago = num(event.at) ?? 0;
    const type = str(event.type);
    if (type === "launch") {
      push(ago, "the app started");
    } else if (type === "screen") {
      const name = quoted(event.name) ?? quoted(event.class);
      push(ago, name ? `opened the ${name} screen` : "opened a screen");
    } else if (type === "tap") {
      push(ago, `tapped ${tapped(event)}`);
    } else if (type === "input") {
      const field = quoted(event.field);
      const name = field ? `the ${field} field` : "a field";
      // Typing goes on only while nothing else happened in between.
      if (typing?.field !== name || steps.at(-1) !== typing.step) {
        typing = { field: name, step: push(ago, `typed in ${name}`) };
      }
    } else if (type === "scroll") {
      const target = quoted(event.target);
      const direction = str(event.direction);
      const way = direction && ["up", "down", "left", "right"].includes(direction) ? ` ${direction}` : "";
      const text = `scrolled${way}${target ? ` in ${target}` : ""}`;
      const key = `${target ?? ""}|${way}`;
      if (scrolling?.key === key && steps.at(-1) === scrolling.step && scrolling.last - ago < SCROLL_GAP_MS) {
        scrolling.last = ago;
      } else {
        scrolling = { key, step: push(ago, text), last: ago };
      }
    } else if (type === "app") {
      const state = str(event.state);
      if (state === "background") push(ago, "left the app (it went to the background)");
      else if (state === "foreground") push(ago, "came back to the app");
    } else if (type === "network") {
      const status = str(event.status);
      if (status === "offline") push(ago, "lost the network");
      else if (status) push(ago, `the network changed to ${oneLine(status, 20)}`);
    } else if (type === "log") {
      const message = str(event.message);
      if (!message) continue;
      const level = str(event.level);
      const known = level && ["debug", "info", "warn", "error"].includes(level) ? level : "info";
      push(ago, `log.${known}: ${oneLine(message, APP_LOG_MAX)}`);
    }
  }

  if (steps.length === 0 && !crash) return [];
  push(0, "started the report");
  return steps;
}

/** The heading over a report's steps: where they came from, how long they
 *  run, and what they never hold. `trail`: a replay's steps have the page's
 *  requests and console messages merged in. */
export function stepsHeading(steps: readonly Step[], from: "session" | "app", trail = false): string {
  const length = clock(Math.max(0, ...steps.map((step) => step.at)));
  if (from === "app")
    return `Steps (from the app, the last ${length} before the report; typed text is never recorded):`;
  const also = trail ? ", with the page's requests and console messages" : "";
  return `Steps (from the session replay, ${length} long${also}; typed text is masked):`;
}
