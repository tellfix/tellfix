// Single-character keyboard shortcut preference shared by the dashboard and widget.
//
// Satisfies WCAG 2.2 SC 2.1.4 Character Key Shortcuts (Level A) via Technique
// G217: users can keep single-character shortcuts ("single"), require the Alt /
// Option modifier ("alt"), or disable them completely ("off").
//
// Note on browser/OS compatibility: in "alt" mode, keys are matched using plain
// ASCII `KeyboardEvent.key` when available and fall back to `KeyboardEvent.code`
// so macOS Option dead keys (e.g. Option+E -> "Dead") and special characters
// (e.g. Option+A -> "å", Option+/ -> "÷") still trigger the intended shortcut.
// Some Windows and Linux browsers reserve specific Alt+letter combinations for
// menu mnemonics, so "off" mode remains the reliable fallback.

import type { ShortcutMode } from "@tellfix/shared";

/** Per-origin localStorage key remembering the user's shortcut mode. */
export const SHORTCUT_MODE_KEY = "tellfix:shortcut-mode";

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
  return value === "single" || value === "alt" || value === "off";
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

  return {
    get: () => mode,
    set(next: ShortcutMode) {
      saveShortcutMode(next, key);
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
 * Lazily created per-origin shortcut preference store. Safe to import with no
 * side effects; attaches its cross-tab `storage` listener only on first call.
 */
export function shortcutModePreference(key: string = SHORTCUT_MODE_KEY): ShortcutModePreference {
  if (typeof window === "undefined") return SERVER_PREFERENCE;
  let store = stores.get(key);
  if (!store) {
    store = createStore(key);
    stores.set(key, store);
  }
  return store;
}

/** Map a physical `KeyboardEvent.code` to its normalized character shortcut key. */
function codeToKey(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (code === "Slash") return "/";
  return null;
}

/**
 * Returns the normalized shortcut key (lowercase letter, digit, or `/`) when
 * `e` satisfies `mode`'s modifier requirement, or `null` if the event should
 * not trigger a character-key shortcut.
 */
export function shortcutEventKey(e: KeyboardEvent, mode: ShortcutMode): string | null {
  if (mode === "off") return null;
  if (e.metaKey || e.ctrlKey || e.defaultPrevented) return null;

  if (mode === "single") {
    if (e.altKey) return null;
    return e.key.toLowerCase();
  }

  // `mode === "alt"`
  if (!e.altKey) return null;
  const normalized = e.key.toLowerCase();
  if (/^[a-z0-9/]$/.test(normalized)) return normalized;
  return codeToKey(e.code) ?? (normalized || null);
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
