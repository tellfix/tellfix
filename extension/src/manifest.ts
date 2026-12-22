import type { StartMode } from "@tellfix/widget/extension-bridge";

// Chrome and Safari run the background as a service worker. Firefox uses
// an event page and requires an add-on id and data collection declaration.

export const BROWSERS = ["chrome", "firefox", "safari"] as const;
export type Browser = (typeof BROWSERS)[number];

/** The keyboard shortcuts' names, as the manifest declares them and the
 *  background hears them. */
export const EXTENSION_COMMANDS = {
  openChooser: "open-chooser",
  startScreenshot: "start-screenshot",
  startRecording: "start-recording",
} as const;

export type ExtensionCommand = (typeof EXTENSION_COMMANDS)[keyof typeof EXTENSION_COMMANDS];

/** What each shortcut starts; undefined opens the chooser. */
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
    // activeTab: the tab whose button was clicked, or a shortcut pressed on,
    // until it navigates away. On install that is all: no access to any page
    // before then, and no <all_urls>.
    permissions: ["activeTab", "scripting", "storage"],
    host_permissions: [`${new URL(apiUrl).origin}/*`, ...extraHosts],
    // Asked for one site at a time, when the person switches "Auto-capture
    // logs" on for it: its pages then run early-collector.js as they load,
    // before any click. Given back when they switch it off or sign out.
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
  if (browser !== "firefox") {
    return {
      ...common,
      background: { service_worker: "background.js" },
      ...(browser === "chrome" && { minimum_chrome_version: "116" }),
    };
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
