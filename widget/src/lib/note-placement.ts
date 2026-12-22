import type { Box, Point } from "@tellfix/core";

/** The box a note is typed into, around the point its text starts from: the
 *  left end of the baseline. The text lands where it was typed, so the box is
 *  a fixed size and everything about it is an offset from that point. */
export const NOTE_INPUT = { width: 220, height: 40, padding: 10, baseline: 26 };

const MARGIN = 8;

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Where a note asked for at `point` goes, so that the box it is typed into is
 *  inside `area` and clear of everything in `avoid` (toolbars, lowest first).
 *  Moved once, before anything is typed, rather than drawn somewhere other
 *  than where the note will be. */
export function placeNote(point: Point, area: Box, avoid: readonly Box[] = []): Point {
  const { width, height, padding, baseline } = NOTE_INPUT;
  const within = (at: number, from: number, size: number, of: number) =>
    Math.max(from + MARGIN, Math.min(at, from + size - of - MARGIN));
  const x = within(point.x - padding, area.x, area.width, width);
  let y = within(point.y - baseline, area.y, area.height, height);
  for (const box of avoid) {
    if (overlaps({ x, y, width, height }, box)) y = Math.max(area.y + MARGIN, box.y - height - MARGIN);
  }
  return { x: x + padding, y: y + baseline };
}
