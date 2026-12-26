import { createContext } from "react";
import type { FixedReports, OptInChoice, ShortcutModePreference } from "@tellfix/core";
import type { WidgetAccess } from "@tellfix/shared";
import type { Position } from "./position.ts";
import type { ShadowHost } from "./shadow-host.ts";

/** What the script tag's thin `widget.js` hands `mount()` in `widget-app.js`
 *  when the UI takes over from the launcher it drew. The two files each
 *  bundle their own copy of `@tellfix/core` and of this package's modules,
 *  so state that lives in memory has to be passed across rather than looked
 *  up again. */
export interface LoaderHandoff {
  /** The shadow host already on the page, which the UI renders into. */
  host: ShadowHost;
  /** `widget.js`'s opt-in choice for the project. Where storage is blocked
   *  it holds a `?tellfix=on` or an `enable()` in memory only, which a new
   *  choice in this bundle would not see. */
  optIn?: OptInChoice;
  /** `widget.js`'s keyboard shortcut mode for the project, for the same
   *  reason: where storage is blocked it is held in memory only. */
  shortcuts?: ShortcutModePreference;
  /** Where the user dragged `widget.js`'s launcher, for storage that didn't
   *  keep it; null for the tag's own corner. */
  corner?: Position | null;
  /** What `widget.js` heard when it asked which of this browser's reports
   *  are fixed (null: none), so the UI doesn't ask again. Absent when it
   *  didn't ask. */
  fixed?: FixedReports | null;
  /** The resolved `/ingest/access` answer from `widget.js`, so the hydrated
   *  React UI renders the same branding immediately without layout shift. */
  access?: WidgetAccess;
}

/** Internal: how `mount()` gets a `LoaderHandoff` to `<TellfixWidget />`
 *  without adding to its public props. */
export const LoaderHandoffContext = createContext<LoaderHandoff | undefined>(undefined);
