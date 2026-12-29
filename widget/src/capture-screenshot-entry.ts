import { createContext, domToCanvas } from "modern-screenshot";
import { SCREENSHOT_GLOBAL, type ScreenshotLib } from "./lib/load-capture.ts";

// `widget-capture-screenshot.js`: modern-screenshot for the script-tag bundle,
// kept out of `widget.js` and `widget-app.js` so only visitors who take a
// screenshot or leave a page comment download it.

const lib: ScreenshotLib = { domToCanvas, createContext };
(window as unknown as Record<string, ScreenshotLib>)[SCREENSHOT_GLOBAL] = lib;
