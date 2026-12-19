import { isPosition, type Position } from "./position.ts";

/** Where the end user last dropped the launcher. `localStorage` belongs to the
 *  page's origin, so each site the widget is on remembers its own corner. */
export const CORNER_KEY = "tellfix:launcher-corner";

/** The corner the end user chose on this site, or null if they never moved
 *  it (or storage is unreadable, as in some sandboxed frames). */
export function loadCorner(): Position | null {
  try {
    const value = window.localStorage.getItem(CORNER_KEY);
    return isPosition(value) ? value : null;
  } catch {
    return null;
  }
}

/** Remember `corner` for this site, or forget the choice with null. A storage
 *  that refuses only means the choice lasts until the page reloads. */
export function saveCorner(corner: Position | null): void {
  try {
    if (corner) window.localStorage.setItem(CORNER_KEY, corner);
    else window.localStorage.removeItem(CORNER_KEY);
  } catch {
    // private mode, full quota or a sandboxed frame: keep it in memory only
  }
}
