import type { Mark, Tool } from "@tellfix/core";
import { formatMessage, type WidgetMessages } from "./i18n/types.ts";
import type { TwoPointTool } from "./use-drawing.ts";

/** Accessible label for a committed mark, e.g. "Box 1" or "Text note: Login fails". */
export function describeMark(mark: Mark, index: number, words: WidgetMessages): string {
  switch (mark.kind) {
    case "box":
      return formatMessage(words.markBox, { n: index });
    case "arrow":
      return formatMessage(words.markArrow, { n: index });
    case "pen":
      return formatMessage(words.markDrawing, { n: index });
    case "blur":
      return formatMessage(words.markBlur, { n: index });
    case "text":
      return formatMessage(words.markText, { text: mark.text });
  }
}

/** What each drawing tool is called. */
export function toolLabels(words: WidgetMessages): Readonly<Record<Tool, string>> {
  return {
    select: words.toolSelect,
    box: words.toolBox,
    arrow: words.toolArrow,
    pen: words.toolDraw,
    text: words.toolText,
    blur: words.toolBlur,
    crop: words.toolCrop,
  };
}

/** A palette colour's name, or the raw value for one that isn't in it. */
export function colorLabel(color: string, words: WidgetMessages): string {
  return words.colors[color.toLowerCase()] ?? color;
}

/** A drawing surface's name: the canvas, the tool in hand and its keys. */
export function canvasLabel(canvas: string, tool: Tool, words: WidgetMessages): string {
  const name = formatMessage(words.canvasTool, { canvas, tool: toolLabels(words)[tool] });
  const hints: Partial<Record<Tool, string>> = {
    box: words.canvasCornersHint,
    arrow: words.canvasEndpointsHint,
    text: words.canvasTextHint,
    blur: words.canvasCornersHint,
    crop: words.canvasCropHint,
    select: words.canvasSelectHint,
  };
  const hint = hints[tool];
  return hint ? `${name} ${hint}` : name;
}

/** What to do once a two-point shape has its first point. */
export function anchorStatus(tool: TwoPointTool, words: WidgetMessages): string {
  if (tool === "arrow") return words.arrowStartSet;
  return formatMessage(words.shapeStartSet, { tool: toolLabels(words)[tool] });
}
