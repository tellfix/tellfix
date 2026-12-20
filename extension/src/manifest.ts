import type { StartMode } from "@tellfix/widget/extension-bridge";

// The extension's manifest, one per browser, from one description. Chrome
// runs the background as a service worker; Firefox runs Manifest V3
// backgrounds as event pages, and needs an add-on id and a statement of what
// data the extension sends (required of every new Firefox extension since
// November 2025).

export type Browser = "chrome" | "firefox";

/** Global keyboard command names declared in the manifest and handled by
 *  `commands.onCommand` in the background. */
export const EXTENSION_COMMANDS = {
  openChooser: "open-chooser",
  startScreenshot: "start-screenshot",
  startRecording: "start-recording",
} as const;

export type ExtensionCommand = (typeof EXTENSION_COMMANDS)[keyof typeof EXTENSION_COMMANDS];

/** Maps each keyboard command to the widget start mode (`undefined` opens the chooser). */
export const COMMAND_MODES: Record<ExtensionCommand, StartMode | undefined> = {
  [EXTENSION_COMMANDS.openChooser]: undefined,
  [EXTENSION_COMMANDS.startScreenshot]: "screenshot",
  [EXTENSION_COMMANDS.startRecording]: "record",
};

export interface ManifestOptions {
  browser: Browser;
  version: string;
  /** The Tellfix the extension talks to: the one origin it may reach. */
  apiUrl: string;
  /** More host permissions, for the browser test's build only: it opens the
   *  widget without the toolbar click that grants activeTab. Never in a
   *  build for the stores. */
  extraHosts?: readonly string[];
}

/** The add-on id on addons.mozilla.org. Fixed once published. */
export const GECKO_ID = "browser-extension@tellfix.app";

/** What a report carries, in Mozilla's data collection categories: the page
 *  (a screenshot, its text in a recording), its address, what the person
 *  did on it (a recording, the console and requests), and who sent it (the
 *  signed-in account's name and email). Sent only when the person sends a
 *  report, which is the extension's whole purpose, so all are required. */
export const FIREFOX_DATA_COLLECTION = [
  "websiteContent",
  "browsingActivity",
  "websiteActivity",
  "personallyIdentifyingInfo",
] as const;

const icons = {
  "16": "icons/icon-16.png",
  "32": "icons/icon-32.png",
  "48": "icons/icon-48.png",
  "128": "icons/icon-128.png",
};

export function manifest({ browser, version, apiUrl, extraHosts = [] }: ManifestOptions): Record<string, unknown> {
  const common = {
    manifest_version: 3,
    name: "Tellfix: report bugs on any page",
    short_name: "Tellfix",
    version,
    description:
      "Report a bug on any web page with a screenshot, a recording, the console and the page's requests, to your Tellfix project.",
    homepage_url: "https://tellfix.app/install/browser-extension",
    icons,
    action: { default_title: "Report a bug with Tellfix", default_popup: "popup.html", default_icon: icons },
    // activeTab: the tab whose button was clicked, until it navigates away.
    // No access to any page before that click, and no <all_urls>.
    permissions: ["activeTab", "scripting", "storage"],
    host_permissions: [`${new URL(apiUrl).origin}/*`, ...extraHosts],
    // Requested per origin only when the user opts a site into automatic
    // pre-click console and network log capture.
    optional_host_permissions: ["https://*/*", "http://*/*"],
    commands: {
      [EXTENSION_COMMANDS.openChooser]: {
        suggested_key: { default: "Alt+Shift+B", mac: "Alt+Shift+B" },
        description: "Open the Tellfix bug reporter",
      },
      [EXTENSION_COMMANDS.startScreenshot]: {
        suggested_key: { default: "Alt+Shift+S", mac: "Alt+Shift+S" },
        description: "Take an annotated screenshot with Tellfix",
      },
      [EXTENSION_COMMANDS.startRecording]: {
        suggested_key: { default: "Alt+Shift+R", mac: "Alt+Shift+R" },
        description: "Start a screen recording with Tellfix",
      },
    },
  };
  if (browser === "chrome") {
    return { ...common, background: { service_worker: "background.js" }, minimum_chrome_version: "116" };
  }
  return {
    ...common,
    background: { scripts: ["background.js"] },
    browser_specific_settings: {
      gecko: {
        id: GECKO_ID,
        // data_collection_permissions is read from 140 on; scripting's MAIN
        // world, which the widget is injected into, from 128.
        strict_min_version: "140.0",
        data_collection_permissions: { required: [...FIREFOX_DATA_COLLECTION] },
      },
    },
  };
}
