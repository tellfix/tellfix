import { isPosition, type Position } from "./position.ts";

/** Where the end user last dropped the launcher. `localStorage` belongs to the
 *  page's origin, so each site the widget is on remembers its own corner. */
export const CORNER_KEY = "tellfix:launcher-corner";

/** The last corner chosen on this page, for storage that refuses. */
let kept: Position | null = null;

/** The corner the end user chose on this site, or null if they never moved
 *  it. Where storage is unreadable, as in some sandboxed frames, the one
 *  chosen on this page. */
export function loadCorner(): Position | null {
  try {
    const value = window.localStorage.getItem(CORNER_KEY);
    return isPosition(value) ? value : null;
  } catch {
    return kept;
  }
}

/** Hold `corner` for this page only, for when storage refuses: how the
 *  script tag's UI bundle learns where its loader's launcher was dragged. */
export function keepCorner(corner: Position | null): void {
  kept = corner;
}

/** Remember `corner` for this site, or forget the choice with null. A storage
 *  that refuses only means the choice lasts until the page reloads. */
export function saveCorner(corner: Position | null): void {
  kept = corner;
  try {
    if (corner) window.localStorage.setItem(CORNER_KEY, corner);
    else window.localStorage.removeItem(CORNER_KEY);
  } catch {
    // private mode, full quota or a sandboxed frame: kept in memory above
  }
}
