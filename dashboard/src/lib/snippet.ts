import { EARLY_SNIPPET, EARLY_SNIPPET_HASH } from "@tellfix/core";

export const WIDGET_SRC = "https://app.tellfix.app/widget.js";

/** A button the customer puts anywhere in their app; a click opens the
 *  widget's feature-request form. Needs the install tag on the page. */
export const FEATURE_BUTTON_SNIPPET = `<button data-tellfix="feature">Request a feature</button>`;

/** The one-line install tag a customer pastes before `</body>`. */
export function snippetFor(projectKey: string, endpoint: string): string {
  return `<script src="${WIDGET_SRC}" data-project="${projectKey}" data-endpoint="${endpoint}"></script>`;
}

/** Where a customer can add Tellfix. Web channels ship first; native mobile
 *  SDKs add their own entries when they ship. */
export type InstallPlatform =
  | "web"
  | "cli"
  | "extension"
  | "wordpress"
  | "shopify"
  | "gtm"
  | "ios"
  | "android"
  | "react-native"
  | "flutter";

const NATIVE_PLATFORMS: ReadonlySet<InstallPlatform> = new Set(["ios", "android", "react-native", "flutter"]);

export interface InstallTab {
  platform: InstallPlatform;
  label: string;
  /** What the code goes in, shown above it: `index.html`, `Terminal`. */
  file: string;
  /** False keeps the tab hidden. */
  shipped: boolean;
  /** Copy button label override; defaults to "Copy snippet". */
  copyLabel?: string;
  /** The code or steps to paste, with the project's key, endpoint, and optional name filled in. */
  code(projectKey: string, endpoint: string, projectName?: string): string;
}

function cliCommand(_projectKey: string, _endpoint: string, projectName?: string): string {
  const name = projectName?.trim();
  if (!name) return "npx tellfix init";
  const escaped = name.replace(/["\\]/g, "\\$&");
  return `npx tellfix init --project "${escaped}"`;
}

function extensionSteps(_projectKey: string, _endpoint: string, projectName?: string): string {
  const target = projectName?.trim() ? `"${projectName.trim()}"` : "this project";
  return [
    "1. Install Tellfix for Chrome or Firefox (Manifest V3).",
    "2. Click the Tellfix toolbar button on any page and sign in.",
    `3. Select ${target} and start reporting (bypasses CSP and allowed domains).`,
  ].join("\n");
}

function wordpressSteps(projectKey: string): string {
  return [
    "1. Download https://tellfix.app/downloads/tellfix-wordpress.zip and upload in Plugins > Add New.",
    "2. Activate the plugin and open Settings > Tellfix.",
    `3. Paste project key ${projectKey} and save changes.`,
  ].join("\n");
}

function shopifySteps(_projectKey: string, _endpoint: string, projectName?: string): string {
  const target = projectName?.trim() ? `"${projectName.trim()}"` : "this project";
  return [
    "1. Install the Tellfix app in your Shopify Admin.",
    `2. Click Connect Tellfix, approve the code, and pick ${target}.`,
    "3. Click Turn on the app embed in the theme editor and save your theme.",
  ].join("\n");
}

function gtmSteps(projectKey: string): string {
  return [
    "1. In Google Tag Manager, open Templates > Tag Templates > Search Gallery and add Tellfix.",
    `2. Create a new Tellfix tag and paste project key ${projectKey}.`,
    "3. Trigger on Initialization - All Pages, preview, and publish.",
  ].join("\n");
}

export const INSTALL_TABS: readonly InstallTab[] = [
  { platform: "web", label: "HTML", file: "index.html", shipped: true, code: snippetFor },
  { platform: "cli", label: "CLI", file: "Terminal", shipped: true, copyLabel: "Copy command", code: cliCommand },
  { platform: "extension", label: "Extension", file: "Chrome & Firefox", shipped: true, copyLabel: "Copy steps", code: extensionSteps },
  { platform: "wordpress", label: "WordPress", file: "Settings > Tellfix", shipped: true, copyLabel: "Copy steps", code: wordpressSteps },
  { platform: "shopify", label: "Shopify", file: "Shopify Admin", shipped: true, copyLabel: "Copy steps", code: shopifySteps },
  { platform: "gtm", label: "GTM", file: "Google Tag Manager", shipped: true, copyLabel: "Copy steps", code: gtmSteps },
];

/** The tabs to offer: those whose channel or SDK has shipped, HTML first. */
export function installTabs(tabs: readonly InstallTab[] = INSTALL_TABS): InstallTab[] {
  return tabs.filter((tab) => tab.shipped);
}

/** Whether a native SDK (iOS, Android, React Native, Flutter) has shipped.
 *  Until one has, nothing the app-only settings describe can happen, so they
 *  stay hidden the same way the install tabs do. */
export function nativeSdkShipped(tabs: readonly InstallTab[] = INSTALL_TABS): boolean {
  return installTabs(tabs).some((tab) => NATIVE_PLATFORMS.has(tab.platform));
}
/** The optional first line of `<head>` that keeps console errors from before
 *  the widget loads (packages/core/src/early.ts). The same for every project. */
export const EARLY_TAG = `<script>${EARLY_SNIPPET}</script>`;

/** What a strict Content Security Policy adds to `script-src` to allow it. */
export { EARLY_SNIPPET_HASH };
