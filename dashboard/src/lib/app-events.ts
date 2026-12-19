import type { CapturedMetadata } from "@tellfix/shared";

// A native app's events (`events.json`) as the issue pane uses them beyond
// the steps list: where the taps were, to mark them over the app's screen
// recording.

/** A tap that has a place on the screen. `ago` is ms before the report. */
export interface Tap {
  ago: number;
  x: number;
  y: number;
}

/** How long a tap's mark stays on the video, in seconds. */
export const TAP_SHOWN_S = 0.6;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The taps in an app's events that say where they were. */
export function tapsIn(events: readonly unknown[]): Tap[] {
  const taps: Tap[] = [];
  for (const raw of events) {
    const event = record(raw);
    if (event?.type !== "tap") continue;
    const ago = num(event.at);
    const x = num(event.x);
    const y = num(event.y);
    if (ago !== undefined && ago >= 0 && x !== undefined && y !== undefined) taps.push({ ago, x, y });
  }
  return taps;
}

/** A mark over the video: where, as a share of its width and height. */
export interface TapMark {
  key: string;
  left: number;
  top: number;
}

/**
 * The taps to mark at `time` seconds into a recording `duration` seconds
 * long. A recording from an app ends when the report is started, the moment
 * events count back from, so a tap `ago` ms before it is at
 * `duration - ago / 1000` in the video. Taps are in points (dp), the unit
 * of `metadata.viewport`, which the video fills.
 */
export function tapMarks(
  taps: readonly Tap[],
  duration: number,
  time: number,
  viewport: CapturedMetadata["viewport"],
): TapMark[] {
  if (!Number.isFinite(duration) || duration <= 0 || viewport.width <= 0 || viewport.height <= 0) return [];
  const marks: TapMark[] = [];
  for (const tap of taps) {
    const at = duration - tap.ago / 1000;
    if (at < 0 || time < at || time > at + TAP_SHOWN_S) continue;
    const left = tap.x / viewport.width;
    const top = tap.y / viewport.height;
    if (left < 0 || left > 1 || top < 0 || top > 1) continue;
    marks.push({ key: `${tap.ago}:${tap.x}:${tap.y}`, left, top });
  }
  return marks;
}
