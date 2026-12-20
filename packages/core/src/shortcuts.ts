// Single-character keyboard shortcut preference shared by the dashboard and widget.
//
// Satisfies WCAG 2.2 SC 2.1.4 Character Key Shortcuts (Level A) via Technique
// G217: users can keep single-character shortcuts ("single"), require the Alt /
// Option modifier ("alt"), or disable them completely ("off").
//
// No mode fires a shortcut while text is being typed: in an input, textarea,
// select or contenteditable on the page or inside the widget's shadow root
// (read off `composedPath()`, since a listener on `window` only sees the shadow
// host as the target), or mid-composition in an IME.
//
// In "alt" mode, macOS Option turns a letter into another character (Option+B
// is "∫", Option+E a dead key), so a key press is matched on `KeyboardEvent.code`
// unless `key` is already a plain letter, digit or `/` (Windows and Linux). `code`
// names a key by where it sits on a US keyboard, so where the browser can say
// what this layout prints on that key (`navigator.keyboard.getLayoutMap()`,
// Chromium) that is used instead: on a French AZERTY Mac, Option+Q is then "q".
// Without it (Safari, Firefox), Option+letter follows the US key positions, and
// a key reached with Shift on this layout (`/` on German) has no Alt shortcut.
// AltGr, which types `@` and the like on many layouts, never counts: Windows
// reports it as Ctrl+Alt, and Linux as AltGraph without Alt. Some Windows and
// Linux browsers keep Alt+letter for menu mnemonics, so "off" stays the
// reliable choice there.
//
// Where it is kept: the host page's localStorage, one value per scope. The
// widget's scope is the project key (`optInScope`), so two Tellfix projects on
// one site keep their own; the dashboard uses the unscoped key on its own
// origin. Nothing here needs React, so the script tag's thin loader can read
// it before the UI chunk arrives, and hands its store to the UI so a choice
// held only in memory (storage blocked) carries across.
//
// A host's own setting and the user's choice: off from either side wins. A
// host that turns the widget's shortcuts off keeps them off whatever the user
// picks, and a user who picks "off" also turns off any shortcut the widget
// listens for on the page, with a modifier or without, whatever the host asked
// for. Otherwise the user's mode applies. Editing keys in the markup step
// (Escape, Delete, Cmd/Ctrl+Z) aren't shortcuts and work in every mode.

import type { ShortcutMode } from "@tellfix/shared";

/** localStorage key remembering the user's shortcut mode; a scope is appended
 *  after a colon (`tellfix:shortcut-mode:pk_...`). */
export const SHORTCUT_MODE_KEY = "tellfix:shortcut-mode";

/** The storage key for `scope`: the widget passes its project key. */
export function shortcutModeKey(scope?: string): string {
  return scope ? `${SHORTCUT_MODE_KEY}:${scope}` : SHORTCUT_MODE_KEY;
}

/** All supported shortcut modes in display order. */
export const SHORTCUT_MODES: readonly ShortcutMode[] = ["single", "alt", "off"];

/** Human-readable labels for each shortcut mode. */
export const SHORTCUT_MODE_LABELS: Record<ShortcutMode, string> = {
  single: "Single keys",
  alt: "Alt + key",
  off: "Off",
};

/** Reactive shortcut mode preference for a given storage key. */
export interface ShortcutModePreference {
  get(): ShortcutMode;
  set(mode: ShortcutMode): void;
  subscribe(listener: () => void): () => void;
}

const SERVER_PREFERENCE: ShortcutModePreference = {
  get: () => "single",
  set: () => {},
  subscribe: () => () => {},
};

const stores = new Map<string, ShortcutModePreference>();

/** Type guard for persisted shortcut mode values. */
export function isShortcutMode(value: unknown): value is ShortcutMode {
  return (SHORTCUT_MODES as readonly unknown[]).includes(value);
}

function getStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    // Reading `window.localStorage` itself throws when storage is blocked.
    return null;
  }
}

/** Read the remembered shortcut mode for this origin, defaulting to `"single"`. */
export function loadShortcutMode(key: string = SHORTCUT_MODE_KEY): ShortcutMode {
  try {
    const value = getStorage()?.getItem(key);
    return isShortcutMode(value) ? value : "single";
  } catch {
    return "single";
  }
}

/** Persist the shortcut mode for this origin; ignores storage errors silently. */
export function saveShortcutMode(mode: ShortcutMode, key: string = SHORTCUT_MODE_KEY): void {
  try {
    getStorage()?.setItem(key, mode);
  } catch {
    // Private mode, full quota, or sandboxed iframe: keep in memory only.
  }
}

function createStore(key: string): ShortcutModePreference {
  let mode: ShortcutMode = loadShortcutMode(key);
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== key) return;
    const next = loadShortcutMode(key);
    if (next === mode) return;
    mode = next;
    notify();
  });

  if (mode === "alt") warmLayout();

  return {
    get: () => mode,
    set(next: ShortcutMode) {
      saveShortcutMode(next, key);
      if (next === "alt") warmLayout();
      if (next === mode) return;
      mode = next;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The remembered shortcut mode for `scope` (the widget passes its project
 * key), created on first use: one per scope, so everything on the page reads
 * and changes the same value. Safe to import with no side effects; attaches
 * its cross-tab `storage` listener only on first call.
 */
export function shortcutModePreference(scope?: string): ShortcutModePreference {
  if (typeof window === "undefined") return SERVER_PREFERENCE;
  const key = shortcutModeKey(scope);
  let store = stores.get(key);
  if (!store) {
    store = createStore(key);
    stores.set(key, store);
  }
  return store;
}

/** Input types that take no typed text: a focused tick box isn't typing. */
const NOT_TEXT = new Set(["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"]);

/**
 * Whether a key press is text being typed: mid-composition in an IME, or in an
 * input, textarea, select or contenteditable, on the page or in a shadow root.
 */
export function isTyping(e: KeyboardEvent): boolean {
  // 229 is what browsers send for a key the IME has taken
  if (e.isComposing || e.keyCode === 229) return true;
  const path = typeof e.composedPath === "function" ? e.composedPath() : [];
  const target = path[0] ?? e.target;
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return !NOT_TEXT.has(target.type);
  // jsdom has no isContentEditable
  return target.isContentEditable || target.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

/** What this keyboard layout prints on each key, by `code`, where the
 *  browser can say (Chromium); null until it has answered, or for good. */
let layout: ReadonlyMap<string, string> | null = null;
let layoutAsked = false;

interface KeyboardLayoutApi {
  getLayoutMap(): Promise<ReadonlyMap<string, string>>;
}

/** Ask once for the layout map, so Alt mode names keys as this layout does. */
function warmLayout(): void {
  if (layoutAsked || typeof navigator === "undefined") return;
  layoutAsked = true;
  try {
    const keyboard = (navigator as Navigator & { keyboard?: Partial<KeyboardLayoutApi> }).keyboard;
    // rejects in a frame the page hasn't allowed `keyboard-map`
    keyboard?.getLayoutMap?.().then(
      (map) => {
        layout = map;
      },
      () => {},
    );
  } catch {
    // no layout map: the US key positions below
  }
}

/** Test only: forget the layout map, so the next Alt press asks again. */
export function resetShortcutLayout(): void {
  layout = null;
  layoutAsked = false;
}

const SHORTCUT_CHAR = /^[a-z0-9/]$/;

/** The shortcut a key names by its position: this layout's character on it
 *  where known, else its US-keyboard name. */
function codeToKey(code: string): string | null {
  if (layout?.has(code)) {
    const printed = layout.get(code)?.toLowerCase() ?? "";
    return SHORTCUT_CHAR.test(printed) ? printed : null;
  }
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (code === "Slash") return "/";
  return null;
}

/**
 * Returns the normalized shortcut key (lowercase letter, digit, or `/`) when
 * `e` satisfies `mode`'s modifier requirement, or `null` if the event should
 * not trigger a character-key shortcut, as while text is being typed.
 */
export function shortcutEventKey(e: KeyboardEvent, mode: ShortcutMode): string | null {
  if (mode === "off") return null;
  // Ctrl+Alt is also Windows' AltGr
  if (e.metaKey || e.ctrlKey || e.defaultPrevented || isTyping(e)) return null;

  if (mode === "single") {
    // AltGr on Linux comes without Alt: a character being typed, not a shortcut
    if (e.altKey || e.getModifierState?.("AltGraph")) return null;
    return e.key.toLowerCase();
  }

  // `mode === "alt"`
  if (!e.altKey) return null;
  warmLayout();
  const typed = e.key.toLowerCase();
  if (SHORTCUT_CHAR.test(typed)) return typed;
  return codeToKey(e.code);
}

/** What a page-wide capture shortcut does: open the chooser, take a
 *  screenshot, or start a recording. */
export type CaptureShortcut = "open" | "screenshot" | "record";

const CAPTURE_KEYS: Record<string, CaptureShortcut> = { f: "open", s: "screenshot", r: "record" };

/**
 * The widget's page-wide capture shortcut `e` presses, or null: Alt+Shift+F
 * (open), Alt+Shift+S (screenshot), Alt+Shift+R (record). They always need
 * Alt+Shift, so "single" and "alt" mode both allow them, and "off" turns them
 * off. Matched like an Alt shortcut (Option's characters, the layout map,
 * AltGr never), so never while typing, and never once the page has handled
 * the key itself.
 */
export function captureShortcut(e: KeyboardEvent, mode: ShortcutMode): CaptureShortcut | null {
  if (mode === "off" || !e.shiftKey) return null;
  const key = shortcutEventKey(e, "alt");
  return (key && CAPTURE_KEYS[key]) || null;
}

/**
 * Format a visible shortcut hint for `key` under `mode`.
 * Returns `undefined` when shortcuts are `"off"`.
 */
export function formatShortcutHint(key: string, mode: ShortcutMode): string | undefined {
  if (mode === "off") return undefined;
  if (mode === "alt") {
    const display = key.length === 1 ? key.toUpperCase() : key;
    return `Alt+${display}`;
  }
  return key;
}

/**
 * Format an ARIA `aria-keyshortcuts` attribute value for `key` under `mode`.
 * Returns `undefined` when shortcuts are `"off"` so the attribute is omitted.
 */
export function formatAriaKeyShortcuts(key: string, mode: ShortcutMode): string | undefined {
  return formatShortcutHint(key, mode);
}
