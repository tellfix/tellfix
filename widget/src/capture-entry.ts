import { record } from "rrweb";
import { domToCanvas } from "modern-screenshot";

// `widget-capture.js`: both capture libraries in one file, as every
// `widget.js` from before the split into a loader and lazy bundles asked for.
// Nothing current loads it. It ships so that a page which loaded one of those
// before a deploy, and is still open, can still capture: that `widget.js`
// asks for this name and reads this global. Safe to drop once no such page
// can still be open.

interface CaptureLibs {
  record: typeof record;
  domToCanvas: typeof domToCanvas;
}
(window as unknown as { __tellfixCapture: CaptureLibs }).__tellfixCapture = { record, domToCanvas };
