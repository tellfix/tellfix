import { createContext } from "react";
import type { ShadowHost } from "./shadow-host.ts";

/** Internal context so `mount()` can hand a pre-created ShadowHost (from the
 *  thin `widget.js` loader) into `<TellfixWidget />` without altering public
 *  `TellfixWidgetProps`. */
export const ShadowHostContext = createContext<ShadowHost | undefined>(undefined);
