import { createContext, useContext, useSyncExternalStore } from "react";
import { shortcutModePreference, type ShortcutMode, type ShortcutModePreference } from "@tellfix/core";

/** The project's remembered shortcut mode, which `<TellfixWidget />` provides:
 *  the script tag's own store when it handed one over, else the one for
 *  `optInScope`. A screen rendered on its own falls back to the unscoped one. */
export const ShortcutModeContext = createContext<ShortcutModePreference | undefined>(undefined);

/** Reactive subscription to the widget's keyboard shortcut mode. */
export function useShortcutMode(): [ShortcutMode, (mode: ShortcutMode) => void] {
  const pref = useContext(ShortcutModeContext) ?? shortcutModePreference();
  const mode = useSyncExternalStore<ShortcutMode>(pref.subscribe, pref.get, () => "single");
  return [mode, pref.set];
}
