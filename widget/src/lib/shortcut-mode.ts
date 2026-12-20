import { createContext, useContext, useSyncExternalStore } from "react";
import { shortcutModePreference, type ShortcutMode, type ShortcutModePreference } from "@tellfix/core";

/** The project's remembered shortcut mode, which `<TellfixWidget />` provides:
 *  the script tag's own store when it handed one over, else the one for
 *  `optInScope`, or `SHORTCUTS_OFF` when the host turned shortcuts off. A
 *  screen rendered on its own falls back to the unscoped one. */
export const ShortcutModeContext = createContext<ShortcutModePreference | undefined>(undefined);

/** The host turned the widget's shortcuts off (`shortcuts={false}`,
 *  `data-shortcuts="off"`): off whatever the user picked, and no choice to
 *  offer them. Their own choice stays stored for a page that allows it. */
export const SHORTCUTS_OFF: ShortcutModePreference = {
  get: () => "off",
  set: () => {},
  subscribe: () => () => {},
};

/** Reactive subscription to the widget's keyboard shortcut mode: the mode in
 *  force, how to change it, and whether the host has turned shortcuts off,
 *  so there is nothing to change. */
export function useShortcutMode(): [ShortcutMode, (mode: ShortcutMode) => void, boolean] {
  const pref = useContext(ShortcutModeContext) ?? shortcutModePreference();
  const mode = useSyncExternalStore<ShortcutMode>(pref.subscribe, pref.get, () => "single");
  return [mode, pref.set, pref === SHORTCUTS_OFF];
}
