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

/** The hosted service's ingest endpoint. Channels that only know this one
 *  (the WordPress plugin hard-codes it) are offered only when the dashboard
 *  talks to it. */
export const CLOUD_ENDPOINT = "https://app.tellfix.app/ingest";

export interface InstallTab {
  platform: InstallPlatform;
  label: string;
  /** What the code goes in, shown above it: `index.html`, `Terminal`. */
  file: string;
  /** False keeps the tab hidden. */
  shipped: boolean;
  /** True when the channel can only send to the hosted service, so a
   *  self-hosted dashboard leaves it out. */
  cloudOnly?: boolean;
  /** Copy button label override; defaults to "Copy snippet". */
  copyLabel?: string;
  /** The code or steps to paste, with the project's key and endpoint filled
   *  in (and its id, for the CLI), and any permission the host app must add
   *  (the microphone, for voice notes). */
  code(projectKey: string, endpoint: string, projectId?: string): string;
}

/** The CLI's login and `init`, by project id (ids never need shell quoting,
 *  and unlike names they are unique), with `--url` for a self-hosted server. */
function cliCommand(_projectKey: string, endpoint: string, projectId?: string): string {
  const url = endpoint === CLOUD_ENDPOINT ? "" : ` --url ${endpoint.replace(/\/ingest$/, "")}`;
  const project = projectId ? ` --project ${projectId}` : "";
  return [`npx -y @tellfix/cli login${url}`, `npx -y @tellfix/cli init${project}${url}`].join("\n");
}

function wordpressSteps(projectKey: string): string {
  return [
    "1. Download https://tellfix.app/downloads/tellfix-wordpress.zip",
    "2. In WordPress, go to Plugins > Add New Plugin > Upload Plugin, choose the zip, then Install Now and Activate.",
    `3. Go to Settings > Tellfix, paste the project key ${projectKey} and save.`,
  ].join("\n");
}

/** A Custom HTML tag for Google Tag Manager: the template isn't in the
 *  Community Template Gallery yet. widget.js reads its settings from its own
 *  query string when a loader can't set data-* attributes. */
function gtmTag(projectKey: string, endpoint: string): string {
  return [
    "<script>",
    "  (function () {",
    '    var tag = document.createElement("script");',
    `    tag.src = "${WIDGET_SRC}?project=${encodeURIComponent(projectKey)}&endpoint=" + encodeURIComponent("${endpoint}");`,
    "    document.head.appendChild(tag);",
    "  })();",
    "</script>",
  ].join("\n");
}

const INSTALL_TABS: readonly InstallTab[] = [
  { platform: "web", label: "HTML", file: "index.html", shipped: true, code: snippetFor },
  {
    platform: "cli",
    label: "CLI",
    file: "Terminal, in your app's folder",
    shipped: true,
    copyLabel: "Copy commands",
    code: cliCommand,
  },
  // Hidden until it is listed on the Chrome Web Store and Firefox Add-ons:
  // there is nothing yet for a customer to install.
  { platform: "extension", label: "Extension", file: "Chrome & Firefox", shipped: false, code: () => "" },
  {
    platform: "wordpress",
    label: "WordPress",
    file: "WordPress admin",
    shipped: true,
    cloudOnly: true,
    copyLabel: "Copy steps",
    code: wordpressSteps,
  },
  // The app isn't on the Shopify App Store yet; the tag in the theme does the same job.
  {
    platform: "shopify",
    label: "Shopify",
    file: "layout/theme.liquid, before </body>",
    shipped: true,
    code: snippetFor,
  },
  { platform: "gtm", label: "GTM", file: "Google Tag Manager: Custom HTML tag", shipped: true, code: gtmTag },
];

/** The tabs to offer: those whose channel or SDK has shipped, HTML first,
 *  without the hosted-only ones when `endpoint` is a self-hosted server. */
export function installTabs(tabs: readonly InstallTab[] = INSTALL_TABS, endpoint = CLOUD_ENDPOINT): InstallTab[] {
  return tabs.filter((tab) => tab.shipped && (!tab.cloudOnly || endpoint === CLOUD_ENDPOINT));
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
