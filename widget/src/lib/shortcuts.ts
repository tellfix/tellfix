import type { CaptureShortcut } from "@tellfix/core";

/** The page-wide capture shortcuts (core's `captureShortcut`) take Alt+Shift,
 *  which stays clear of the browser's Cmd/Ctrl+Shift ones (hard reload on R,
 *  save or screenshot on S). */
const KEYS: Record<CaptureShortcut, string> = { open: "F", screenshot: "S", record: "R" };

const isMac = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

/** Human-readable shortcut label for tooltips, e.g. `⌥⇧S` on macOS or `Alt+Shift+S`. */
export function shortcutHint(action: CaptureShortcut): string {
  const key = KEYS[action];
  return isMac() ? `⌥⇧${key}` : `Alt+Shift+${key}`;
}
