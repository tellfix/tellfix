import type { Mark } from "@tellfix/core";

/** Accessible label for a committed mark, e.g. "Box 1" or "Text note: Login fails". */
export function describeMark(mark: Mark, index: number): string {
  switch (mark.kind) {
    case "box":
      return `Box ${index}`;
    case "arrow":
      return `Arrow ${index}`;
    case "pen":
      return `Drawing ${index}`;
    case "blur":
      return `Blur ${index}`;
    case "text":
      return `Text note: ${mark.text}`;
  }
}
