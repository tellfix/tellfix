import { record } from "rrweb";
import { RECORD_GLOBAL, type RecordLib } from "./lib/load-capture.ts";

// `widget-capture-record.js`: rrweb for the script-tag bundle, kept out of
// `widget.js` and `widget-app.js` so only visitors who record a session
// download it.

const lib: RecordLib = { record };
(window as unknown as Record<string, RecordLib>)[RECORD_GLOBAL] = lib;
