import type { Settings } from "./generated-types";
import type { BrowserDestinationDefinition } from "@segment/browser-destination-runtime/types";
import type { Tellfix } from "./types";

import { browserDestination } from "@segment/browser-destination-runtime/shim";
import { defaultValues } from "@segment/actions-core";

import identifyUser from "./identifyUser";
import setFields from "./setFields";
import { DEFAULT_ENDPOINT, widgetAttributes, widgetSrc } from "./widget";

declare global {
  interface Window {
    Tellfix?: Tellfix;
  }
}

// Tellfix's bug report widget, loaded by Analytics.js. It is the same
// widget.js a site pastes as a script tag, with the settings below as the
// tag's data-* attributes.

export const destination: BrowserDestinationDefinition<Settings, Tellfix> = {
  name: "Tellfix Web (Actions)",
  slug: "actions-tellfix-web",
  description:
    "Add the Tellfix bug report widget to your site. Your users mark up a screenshot or record the page, and each report reaches you with the console errors, the browser and who sent it.",
  mode: "device",
  presets: [
    {
      name: "Identify User",
      subscribe: 'type = "identify"',
      partnerAction: "identifyUser",
      mapping: defaultValues(identifyUser.fields),
      type: "automatic",
    },
  ],
  settings: {
    projectKey: {
      label: "Project key",
      description: "Your Tellfix project key, from the dashboard. It starts with `pk_`.",
      type: "string",
      required: true,
    },
    endpoint: {
      label: "Endpoint",
      description: "Where the widget sends reports. Change it only for a Tellfix you host yourself.",
      type: "string",
      format: "uri",
      default: DEFAULT_ENDPOINT,
    },
    mode: {
      label: "Button",
      description: "Our floating button, or only your own element.",
      type: "string",
      choices: [
        { label: "Floating button", value: "float" },
        { label: "Your own element", value: "mount" },
      ],
      default: "float",
    },
    mount: {
      label: "Your own element",
      description:
        "The CSS selector of your own element, such as `#report-bug`. With Button set to Your own element, a click on it opens the widget.",
      type: "string",
    },
    position: {
      label: "Corner",
      description: "Which corner the floating button sits in.",
      type: "string",
      choices: [
        { label: "Bottom right", value: "bottom-right" },
        { label: "Bottom left", value: "bottom-left" },
        { label: "Top right", value: "top-right" },
        { label: "Top left", value: "top-left" },
      ],
      default: "bottom-right",
    },
    theme: {
      label: "Theme",
      description: "Dark, light, or following the visitor's system setting.",
      type: "string",
      choices: [
        { label: "Dark", value: "dark" },
        { label: "Light", value: "light" },
        { label: "Visitor's system", value: "system" },
      ],
      default: "dark",
    },
    featureRequests: {
      label: "Feature requests",
      description: 'Offer "Suggest a feature" beside bug reports.',
      type: "boolean",
      default: true,
    },
    network: {
      label: "Network requests",
      description: "Keep the page's recent requests in bug reports.",
      type: "boolean",
      default: true,
    },
    console: {
      label: "Console messages",
      description: "Which console messages bug reports keep.",
      type: "string",
      choices: [
        { label: "Errors and warnings", value: "warn" },
        { label: "Every message", value: "all" },
      ],
      default: "warn",
    },
  },

  initialize: async ({ settings, analytics }, deps) => {
    await deps.loadScript(widgetSrc(settings), widgetAttributes(settings));
    await deps.resolveWhen(() => window.Tellfix !== undefined, 100);
    const tellfix = window.Tellfix as Tellfix;
    // analytics.reset() is a sign-out: reports after it carry no one.
    analytics.on("reset", () => tellfix.identify(null));
    return tellfix;
  },

  actions: {
    identifyUser,
    setFields,
  },
};

export default browserDestination(destination);
