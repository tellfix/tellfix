import { useEffect } from "react";

/**
 * Whether a key press belongs to something other than the page's single-key
 * shortcuts (J/K, X, A, E, S, P, /): text being typed, a shortcut with a modifier, or
 * an open menu or dialog, whose own keys (typeahead, arrows) it is. A focused
 * tick box isn't typing: ticking a row with the mouse leaves focus there.
 */
export function notForShortcuts(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return true;
  if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return true;
  const t = e.target;
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return true;
  if (t instanceof HTMLInputElement && t.type !== "checkbox" && t.type !== "radio") return true;
  return t.closest('[role="menu"], [role="dialog"], [role="listbox"]') !== null;
}

/** The shortcut a key press names, the same with Caps Lock or Shift. */
export const shortcutKey = (e: KeyboardEvent) => e.key.toLowerCase();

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
  useEffect(() => {
    if (!key || !enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (notForShortcuts(e) || shortcutKey(e) !== key) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [key, run, enabled]);
}
