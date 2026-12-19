import { EARLY_SNIPPET, EARLY_SNIPPET_HASH } from "@tellfix/core";

export const WIDGET_SRC = "https://app.tellfix.app/widget.js";

/** A button the customer puts anywhere in their app; a click opens the
 *  widget's feature-request form. Needs the install tag on the page. */
export const FEATURE_BUTTON_SNIPPET = `<button data-tellfix="feature">Request a feature</button>`;

/** The one-line install tag a customer pastes before `</body>`. */
export function snippetFor(projectKey: string, endpoint: string): string {
  return `<script src="${WIDGET_SRC}" data-project="${projectKey}" data-endpoint="${endpoint}"></script>`;
}

/** Where a customer can add Tellfix. Each native SDK adds its own entry, with
 *  its install line and init call, when it ships; until then only the web is
 *  offered. */
export type InstallPlatform = "web" | "ios" | "android" | "react-native" | "flutter";

export interface InstallTab {
  platform: InstallPlatform;
  label: string;
  /** What the code goes in, shown above it: `index.html`, `AppDelegate.swift`. */
  file: string;
  /** False keeps the tab hidden. */
  shipped: boolean;
  /** The code to paste, with the project's key and endpoint filled in, and
   *  any permission the host app must add (the microphone, for voice notes). */
  code(projectKey: string, endpoint: string): string;
}

export const INSTALL_TABS: readonly InstallTab[] = [
  { platform: "web", label: "Web", file: "index.html", shipped: true, code: snippetFor },
];

/** The tabs to offer: those whose SDK has shipped, the web first. */
export function installTabs(tabs: readonly InstallTab[] = INSTALL_TABS): InstallTab[] {
  return tabs.filter((tab) => tab.shipped);
}

/** Whether a native SDK (iOS, Android, React Native, Flutter) has shipped.
 *  Until one has, nothing the app-only settings describe can happen, so they
 *  stay hidden the same way the install tabs do. */
export function nativeSdkShipped(tabs: readonly InstallTab[] = INSTALL_TABS): boolean {
  return installTabs(tabs).some((tab) => tab.platform !== "web");
}
/** The optional first line of `<head>` that keeps console errors from before
 *  the widget loads (packages/core/src/early.ts). The same for every project. */
export const EARLY_TAG = `<script>${EARLY_SNIPPET}</script>`;

/** What a strict Content Security Policy adds to `script-src` to allow it. */
export { EARLY_SNIPPET_HASH };
