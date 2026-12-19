import { stringify } from "./stringify.ts";

// Errors from before Tellfix's code is on the page.
//
// The widget hears the console from the moment its code runs; an app that
// fails while it starts up often logs its error before that. `EARLY_SNIPPET`
// is a few lines a host pastes at the top of <head> that keep those errors in
// a small buffer on `window` until the widget arrives and takes them.
//
// What the snippet may do to the host page is the same as the trail's
// wrappers (trail.ts): it only watches. `console.error` still calls the
// original with the same arguments and returns what it returned, recording
// can't throw, and the buffer stops at `EARLY_MAX` entries, so a page without
// the widget (or with an older one that never drains it) loses nothing but a
// little memory. Two event listeners, never removed, do nothing once drained.

/** Where the snippet keeps its buffer. */
export const EARLY_KEY = "__tellfixEarly";
/** The most entries the snippet keeps; later ones are dropped. */
export const EARLY_MAX = 50;

/** The inline script, without its <script> tag. ES5, so any browser the host
 *  supports parses it. Entries are `[at, kind, value]`: kind `c` holds a
 *  `console.error` call's arguments, `e` an uncaught error's message, `r` an
 *  unhandled rejection's reason. `off` stops it; `error` and `patch` are the
 *  console's own function and the snippet's wrapper, to put back. */
export const EARLY_SNIPPET =
  `!function(w,c){if(w.${EARLY_KEY})return;var q=w.${EARLY_KEY}=[],o=c.error,` +
  `a=function(k,v){q.off||q.length>=${EARLY_MAX}||q.push([Date.now(),k,v])};` +
  `q.error=o;c.error=q.patch=function(){try{a("c",[].slice.call(arguments))}catch(e){}return o.apply(c,arguments)};` +
  `w.addEventListener("error",function(e){a("e",e.message)});` +
  `w.addEventListener("unhandledrejection",function(e){a("r",e.reason)})}(window,console)`;

/** The snippet's SHA-256, as a Content Security Policy source: a page whose
 *  `script-src` blocks inline scripts allows the snippet by adding this, if
 *  the snippet is pasted exactly as given. early.test.ts holds it to the
 *  snippet. */
export const EARLY_SNIPPET_HASH = "'sha256-twWabJucWBJ8AVtzLisRFZuoZep72m8pFWf91TQbbMk='";

/** One error from before the widget, as the trail would have kept it. */
export interface EarlyError {
  at: number;
  text: string;
}

interface EarlyBuffer extends Array<unknown> {
  off?: unknown;
  error?: unknown;
  patch?: unknown;
}

let taken: readonly EarlyError[] | null = null;

/** The errors the snippet kept, oldest first, read once per page: the first
 *  call turns the snippet off and puts `console.error` back the way it found
 *  it (unless something wrapped it since), so what follows is heard live and
 *  nothing is heard twice. Later calls return the same list. Empty without
 *  the snippet. */
export function earlyErrors(): readonly EarlyError[] {
  if (taken) return taken;
  const errors: EarlyError[] = [];
  taken = errors;
  if (typeof window === "undefined") return errors;
  try {
    const buffer: unknown = Reflect.get(window, EARLY_KEY);
    if (!Array.isArray(buffer)) return errors;
    const q = buffer as EarlyBuffer;
    q.off = true;
    if (typeof q.error === "function" && console.error === q.patch) console.error = q.error as typeof console.error;
    for (const entry of q.splice(0)) {
      const read = readEntry(entry);
      if (read) errors.push(read);
    }
  } catch {
    // A buffer we can't read is errors we missed, not a broken page.
  }
  return errors;
}

/** One `[at, kind, value]` as the text the live trail gives the same error,
 *  or null for anything else on that window property. */
function readEntry(entry: unknown): EarlyError | null {
  if (!Array.isArray(entry)) return null;
  const [at, kind, value] = entry as unknown[];
  if (typeof at !== "number") return null;
  try {
    if (kind === "c" && Array.isArray(value)) return { at, text: value.map(stringify).join(" ") };
    if (kind === "e") return { at, text: String(value) };
    if (kind === "r") return { at, text: `Unhandled rejection: ${stringify(value)}` };
  } catch {
    // unreadable: skipped
  }
  return null;
}

/** Forget what was read, for tests that load a page again. */
export function resetEarlyErrors(): void {
  taken = null;
}
