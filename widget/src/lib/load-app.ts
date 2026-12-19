import type { mount } from "../mount.tsx";
import { createSiblingLoader, siblingUrl } from "./sibling-script.ts";

// Sibling loader for `widget-app.js`, which holds React 19, @tellfix/react,
// all seven screens, and the full stylesheet. Loaded lazily by `widget.js`
// only when the visitor opens the widget.

export interface AppBundle {
  mount: typeof mount;
}

/** Sibling script filename for the full widget UI bundle. */
export const APP_FILE = "widget-app.js";

/** Where `widget-app.js` publishes `{ mount }`. */
export const APP_GLOBAL = "__tellfixApp";

/** Resolve `widget-app.js` against the embedding `widget.js` script URL. */
export function appUrl(scriptSrc: string): string {
  return siblingUrl(APP_FILE, scriptSrc);
}

/** Inject `widget-app.js` once via classic `<script>` and resolve with `{ mount }`.
 *  Failed or timed-out loads are cleaned up and forgotten so a retry succeeds. */
export const loadAppScript = createSiblingLoader<AppBundle>(APP_FILE, APP_GLOBAL);

/** Load the full widget UI bundle. In the production IIFE build, injects the
 *  sibling `widget-app.js` script; in dev/test, imports `mount.tsx` directly. */
export function loadApp(): Promise<AppBundle> {
  if (import.meta.env.PROD) {
    return loadAppScript();
  }
  return import("../mount.tsx");
}
