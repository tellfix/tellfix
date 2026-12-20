/**
 * How single-character keyboard shortcuts behave in the dashboard and widget.
 *
 * - `"single"`: default unmodified character keys (e.g. `a`, `e`, `j`, `k`, `/`, `r`, `c`).
 * - `"alt"`: require the `Alt` (macOS `Option`) modifier key (e.g. `Alt+A`, `Alt+R`).
 * - `"off"`: disable all global single-character shortcuts.
 */
export type ShortcutMode = "single" | "alt" | "off";
