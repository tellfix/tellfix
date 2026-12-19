/** Global capture shortcuts: Alt+Shift+F (chooser), Alt+Shift+S (screenshot),
 *  Alt+Shift+R (record). Using Alt+Shift avoids colliding with browser
 *  Cmd/Ctrl+Shift shortcuts like hard reload (R) or save/screenshot (S). */
export type ShortcutAction = "open" | "screenshot" | "record";

const KEY_TO_ACTION: Record<string, ShortcutAction> = {
  f: "open",
  s: "screenshot",
  r: "record",
};

/** Whether the event came from an editable control where typing should not
 *  trigger global widget shortcuts. Checks both the event target and its
 *  composed path so inputs inside shadow roots are detected too. */
export function isEditableEvent(e: KeyboardEvent): boolean {
  const path = typeof e.composedPath === "function" ? e.composedPath() : [];
  for (const node of [path[0], e.target, document.activeElement]) {
    if (isEditableTarget(node ?? null)) return true;
  }
  return false;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return (
    target.closest(
      '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
    ) !== null
  );
}

/** Match a global capture shortcut keydown event, or null when it doesn't apply. */
export function matchCaptureShortcut(e: KeyboardEvent): ShortcutAction | null {
  if (e.isComposing) return null;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return null;
  // On macOS, Option+Shift produces special characters in `e.key`; prefer
  // `e.code` (`KeyF`, `KeyS`, `KeyR`) and fall back to `e.key` for synthetic events.
  const letter =
    e.code.startsWith("Key") && e.code.length === 4 ? e.code.slice(3).toLowerCase() : e.key.toLowerCase();
  return KEY_TO_ACTION[letter] ?? null;
}

const isMac = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

/** Human-readable shortcut label for tooltips, e.g. `⌥⇧S` on macOS or `Alt+Shift+S`. */
export function shortcutHint(action: ShortcutAction): string {
  const key = action === "open" ? "F" : action === "screenshot" ? "S" : "R";
  return isMac() ? `⌥⇧${key}` : `Alt+Shift+${key}`;
}
