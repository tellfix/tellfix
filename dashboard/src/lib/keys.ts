import { useEffect, useSyncExternalStore } from "react";
import {
  SHORTCUT_MODE_KEY,
  SHORTCUT_MODE_LABELS,
  SHORTCUT_MODES,
  formatAriaKeyShortcuts,
  formatShortcutHint,
  isShortcutMode,
  isTyping,
  shortcutEventKey,
  shortcutModePreference,
  type ShortcutMode,
} from "@tellfix/core";

export {
  SHORTCUT_MODE_KEY,
  SHORTCUT_MODE_LABELS,
  SHORTCUT_MODES,
  formatAriaKeyShortcuts,
  formatShortcutHint,
  isShortcutMode,
  type ShortcutMode,
};

/** Current keyboard shortcut mode for this origin. */
export function getShortcutMode(): ShortcutMode {
  return shortcutModePreference().get();
}

/** Update and persist the keyboard shortcut mode for this origin. */
export function setShortcutMode(mode: ShortcutMode): void {
  shortcutModePreference().set(mode);
}

/** Reactive subscription to the current keyboard shortcut mode. */
export function useShortcutMode(): ShortcutMode {
  const pref = shortcutModePreference();
  return useSyncExternalStore(pref.subscribe, pref.get, () => "single");
}

/**
 * Whether a key press belongs to something other than the page's character-key
 * shortcuts (J/K, X, A, E, S, P, /): shortcuts disabled, wrong modifier state,
 * text being typed (an IME composing too), or an open menu or dialog, whose own
 * keys (typeahead, arrows) it is. A focused tick box isn't typing: ticking a row
 * with the mouse leaves focus there. A key that isn't a character, such as
 * Escape, passes `"single"` so the mode doesn't touch it.
 */
export function notForShortcuts(e: KeyboardEvent, mode: ShortcutMode = getShortcutMode()): boolean {
  if (mode === "off") return true;
  if (e.metaKey || e.ctrlKey || e.defaultPrevented) return true;
  if (mode === "single" && e.altKey) return true;
  if (mode === "alt" && !e.altKey) return true;
  if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return true;
  if (isTyping(e)) return true;
  const t = e.target;
  if (!(t instanceof HTMLElement)) return false;
  return t.closest('[role="menu"], [role="dialog"], [role="listbox"]') !== null;
}

/** The shortcut a key press names, normalized for the active mode (including macOS Option dead keys). */
export const shortcutKey = (e: KeyboardEvent, mode: ShortcutMode = getShortcutMode()): string =>
  shortcutEventKey(e, mode) ?? "";

/**
 * The item a number key picks in a menu of `count`: 1 is the first. Null for
 * any other key, or a number past the end.
 */
export function menuDigit(key: string, count: number): number | null {
  if (!/^[1-9]$/.test(key)) return null;
  const index = Number(key) - 1;
  return index < count ? index : null;
}

/** Runs `run` when `key` is pressed as a shortcut, while `enabled`. */
export function useShortcut(key: string | undefined, run: () => void, enabled = true): void {
  const mode = useShortcutMode();
  useEffect(() => {
    if (!key || !enabled || mode === "off") return;
    const onKey = (e: KeyboardEvent) => {
      if (notForShortcuts(e, mode) || shortcutKey(e, mode) !== key) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [key, run, enabled, mode]);
}
