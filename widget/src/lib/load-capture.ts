import type { record } from "rrweb";
import type { createContext, domToCanvas } from "modern-screenshot";
import type { CaptureLoader } from "@tellfix/core";
import { createSiblingLoader, siblingUrl } from "./sibling-script.ts";

// The script-tag build's `CaptureLoader`, handed to core by embed.ts. A
// bundler splits rrweb and modern-screenshot into chunks of their own; an IIFE
// can't, so each ships as its own sibling script injected on first use of that
// mode. Feature requests load neither; Screenshot loads only modern-screenshot;
// Record loads only rrweb.

export interface ScreenshotLib {
  domToCanvas: typeof domToCanvas;
  createContext: typeof createContext;
}

export interface RecordLib {
  record: typeof record;
}

/** Sibling script filenames. */
export const SCREENSHOT_FILE = "widget-capture-screenshot.js";
export const RECORD_FILE = "widget-capture-record.js";

/** Where each capture sibling publishes itself. */
export const SCREENSHOT_GLOBAL = "__tellfixCaptureScreenshot";
export const RECORD_GLOBAL = "__tellfixCaptureRecord";

/** Resolve a capture sibling file against the tag that loaded us. */
export function captureUrl(file: string, scriptSrc: string): string {
  return siblingUrl(file, scriptSrc);
}

/** Inject `widget-capture-screenshot.js` once and resolve with `{ domToCanvas, createContext }`. */
export const loadScreenshotCapture = createSiblingLoader<ScreenshotLib>(SCREENSHOT_FILE, SCREENSHOT_GLOBAL);

/** Inject `widget-capture-record.js` once and resolve with `{ record }`. */
export const loadRecordCapture = createSiblingLoader<RecordLib>(RECORD_FILE, RECORD_GLOBAL);

/** Each capture mode loads only the sibling library it needs. */
export const siblingScriptLoader: CaptureLoader = {
  recorder: () => loadRecordCapture(),
  rasteriser: () => loadScreenshotCapture(),
};
