import { useSyncExternalStore } from "react";
import { shortcutModePreference, type ShortcutMode } from "@tellfix/core";

/** Reactive subscription to the widget's per-origin keyboard shortcut mode. */
export function useShortcutMode(): [ShortcutMode, (mode: ShortcutMode) => void] {
  const pref = shortcutModePreference();
  const mode = useSyncExternalStore<ShortcutMode>(pref.subscribe, pref.get, () => "single");
  return [mode, pref.set];
}
