import { createContext, useContext } from "react";
import { EN_MESSAGES } from "./en.ts";
import type { WidgetMessages } from "./types.ts";

/** Resolved widget messages for the active locale and project copy overrides.
 *  Defaults to English so components rendered outside the provider (e.g. idle
 *  launcher or standalone unit tests) never pull in non-English locale tables. */
export const WidgetI18nContext = createContext<WidgetMessages>(EN_MESSAGES);

export function useWidgetMessages(): WidgetMessages {
  return useContext(WidgetI18nContext);
}
