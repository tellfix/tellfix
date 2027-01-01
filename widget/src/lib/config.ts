import type { EmailCaptureMode, TriggerMode, WidgetTheme } from "@tellfix/shared";
import { isPosition, type Position } from "./position.ts";
import type { StartMode } from "./widget-store.ts";

/** What the script tag asked for, read off its `data-*` attributes or the
 *  query string of its `src`. */
export interface WidgetConfig {
  projectKey: string;
  endpoint: string;
  /** `data-mode="mount"` is the manual trigger: the host opens the widget from
   *  its own element (`data-mount`) or `window.Tellfix.open()`. */
  trigger: TriggerMode;
  mount?: string;
  position: Position;
  theme: WidgetTheme;
  /** Whether the chooser offers "Suggest a feature". `data-feature-requests="off"`
   *  hides it; a host's own `start("feature")` works either way. */
  featureRequests: boolean;
  /** Mark comments left on the page for coding agents.
   *  `data-comments-for-agent="off"` leaves them unmarked. */
  commentsForAgent: boolean;
  /** Keep the requests the page makes for bug reports. `data-network="off"`
   *  turns it off. */
  network: boolean;
  /** Which console messages bug reports keep: errors and warnings, or every
   *  level with `data-console="all"`. */
  console: "warn" | "all";
  /** Keep what the user clicked, typed in and went to for bug reports, never
   *  what they typed. `data-actions="off"` turns it off. */
  actions: boolean;
  /** `data-opt-in="on"`: our launcher stays hidden until the user opts in,
   *  through `window.Tellfix.enable()` or a `?tellfix=on` link. */
  optIn: boolean;
  /** Whether `?tellfix=on` / `?tellfix=off` in the page address opts a user
   *  in or out. `data-opt-in-link="off"` ignores the parameter. */
  optInLink: boolean;
  /** Whether the end user can drag the launcher to another corner.
   *  `data-draggable="off"` keeps it where `data-position` puts it. */
  draggable: boolean;
  /** Read the page's Sentry ids (`window.Sentry`) for bug reports.
   *  `data-sentry="off"` turns it off. */
  sentry: boolean;
  /** Keyboard shortcuts: Alt+Shift+F, S and R on the page, and the markup
   *  step's single keys. `data-shortcuts="off"` turns them all off, whatever
   *  the user picked. */
  shortcuts: boolean;
  /** Optional embed-level override for reporter email capture (`data-email="off" | "optional" | "required"`).
   *  When omitted, follows the project's setting returned by `/ingest/access`. */
  emailCapture?: EmailCaptureMode;
  /** Optional embed-level override for optional guest name capture (`data-name="on" | "off"`).
   *  When omitted, follows the project's setting returned by `/ingest/access`. */
  nameCapture?: boolean;
  /** Optional embed-level locale override (`data-locale="es"`, `"auto"`, etc.).
   *  When omitted, follows the project's setting returned by `/ingest/access`. */
  locale?: string;
}

export { POSITIONS } from "./position.ts";
export const THEMES: readonly WidgetTheme[] = ["dark", "light", "system"];

/** Every setting the tag takes, by the name it has in a query string:
 *  `data-<name>` on the tag, or `<name>=` in its `src`
 *  (`widget.js?project=pk_...&endpoint=...`). The query string is for loaders
 *  that can only set a URL, such as a Google Tag Manager template. */
export const SETTINGS = [
  "project",
  "endpoint",
  "mode",
  "mount",
  "position",
  "theme",
  "feature-requests",
  "network",
  "console",
] as const;
export type Setting = (typeof SETTINGS)[number];

/** The tag that loaded the widget, when `document.currentScript` can't say
 *  (a module script): one with the attributes, or one whose src carries them. */
export const SCRIPT_SELECTOR = 'script[data-project][data-endpoint], script[src*="widget.js?"][src*="project="]';

/** The `data-*` attribute for a setting: `feature-requests` → `featureRequests`. */
const datasetKey = (name: Setting) => name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

/** The query string of the tag's `src`, or none for a src that isn't a URL. */
function srcParams(script: HTMLScriptElement): URLSearchParams | null {
  const src = script.getAttribute("src");
  if (!src) return null;
  try {
    return new URL(src, document.baseURI).searchParams;
  } catch {
    return null;
  }
}

/** Parse the widget config off the embedding <script> tag: each setting from
 *  its `data-*` attribute, or else from the query string of its `src`. */
export function readConfig(script: HTMLScriptElement | null): WidgetConfig | null {
  if (!script) return null;
  const params = srcParams(script);
  // An attribute wins over the same setting in the URL.
  const get = (name: Setting): string | undefined => script.dataset[datasetKey(name)] ?? params?.get(name) ?? undefined;

  const projectKey = get("project");
  const endpoint = get("endpoint");
  if (!projectKey || !endpoint) return null;

  const position = get("position");
  const theme = get("theme") as WidgetTheme | undefined;
  const rawEmail = script.dataset.email;
  const emailCapture: EmailCaptureMode | undefined =
    rawEmail === "off" || rawEmail === "optional" || rawEmail === "required" ? rawEmail : undefined;
  const rawName = script.dataset.name;
  const nameCapture: boolean | undefined = rawName === "on" ? true : rawName === "off" ? false : undefined;
  const rawLocale = (script.dataset.locale ?? params?.get("locale") ?? undefined)?.trim();
  const locale = rawLocale || undefined;
  return {
    projectKey,
    endpoint,
    trigger: get("mode") === "mount" ? "manual" : "floating",
    mount: get("mount"),
    position: isPosition(position) ? position : "bottom-right",
    theme: theme && THEMES.includes(theme) ? theme : "dark",
    featureRequests: get("feature-requests") !== "off",
    network: get("network") !== "off",
    console: get("console") === "all" ? "all" : "warn",
    // only as attributes for now: not in SETTINGS, so no GTM fields
    commentsForAgent: script.dataset.commentsForAgent !== "off",
    actions: script.dataset.actions !== "off",
    sentry: script.dataset.sentry !== "off",
    optIn: script.dataset.optIn === "on",
    optInLink: script.dataset.optInLink !== "off",
    draggable: script.dataset.draggable !== "off",
    shortcuts: script.dataset.shortcuts !== "off",
    emailCapture,
    nameCapture,
    locale,
  };
}

const START_MODES: StartMode[] = ["screenshot", "record", "feature", "comment"];

/** What clicking an element marked `data-tellfix` does: `open` (also the
 *  bare attribute) shows the chooser, a start mode skips it. Null for a value
 *  we don't know, so a typo does nothing rather than something surprising. */
export function triggerAction(value: string | undefined): StartMode | "open" | null {
  if (value === undefined) return null;
  if (value === "" || value === "open") return "open";
  return START_MODES.find((mode) => mode === value) ?? null;
}
