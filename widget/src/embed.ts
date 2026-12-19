import {
  captureErrors,
  captureTrail,
  optInChoice,
  tellfixTransport,
  type ErrorLog,
  type OptInChoice,
  type Identity,
  type ProjectKey,
  type ReportField,
  type SentrySource,
  type Trail,
} from "@tellfix/core";
import { readConfig, SCRIPT_SELECTOR, triggerAction } from "./lib/config.ts";
import { siblingScriptLoader } from "./lib/load-capture.ts";
import { isTellfixEvent } from "./lib/shadow-host.ts";
import type { StartMode } from "./lib/widget-store.ts";
import { mount, type WidgetHandle } from "./mount.tsx";

// The script-tag bundle (`widget.js`). The one file in this package that runs
// on load: it reads the <script> tag, mounts the widget, and publishes the
// `window.Tellfix` API that pasted snippets rely on.

// Captured at eval time - for a classic <script src> this is the embedding tag.
// Module scripts (dev harness) leave it null, so we fall back to a query below.
const currentScript = document.currentScript as HTMLScriptElement | null;

/** Set once the DOM is ready. Calls that beat it are no-ops, not crashes,
 *  except who is reporting and the app's fields: a snippet sets those right
 *  away, so they are kept and applied when the widget mounts. */
let widget: WidgetHandle | null = null;
let earlyIdentity: Identity | undefined;
let earlyFields: ReportField[] | undefined;
let earlySentry: SentrySource | undefined;

/** The user's remembered opt-in for this tag's project. Works before boot as
 *  well, from the tag's attributes, so a host toggle that renders first reads
 *  the right value; null with no project to remember it for. */
function choice(): OptInChoice | null {
  // kept once found: a Turbo-style navigation may take the tag off the page
  projectKey ??= readConfig(findScript())?.projectKey;
  return projectKey ? optInChoice(projectKey) : null;
}
let projectKey: string | undefined;

// Public API for host pages. "tellfix:submitted" ({ detail: { id } }) fires
// on window after a successful submit, "tellfix:enabled-change" when the
// user opts in or out.
const api = {
  /** Who is reporting. `null` forgets them, for a sign-out. */
  identify(identity: Identity | null) {
    if (widget) widget.identify(identity);
    else earlyIdentity = identity ?? undefined;
  },
  /** Your app's own details for every report, e.g.
   *  `[{ label: "Plan", value: "Pro" }]`. Replaces the previous ones. */
  setFields(fields: ReportField[]) {
    if (widget) widget.setFields(fields);
    else earlyFields = fields;
  },
  /** Where bug reports' Sentry ids come from: your Sentry namespace, ids
   *  passed by hand (`{ eventId, replayId, traceId, dsn }`), `true` for
   *  `window.Sentry` (the default), or `false` for none. */
  setSentry(source: SentrySource) {
    if (widget) widget.setSentry(source);
    else earlySentry = source;
  },
  open() {
    widget?.open();
  },
  /** "screenshot", "record", "feature" or "comment": skips the chooser. */
  start(mode: StartMode) {
    widget?.start(mode);
  },
  close() {
    widget?.close();
  },
  /** Opt this user in: with `data-opt-in="on"`, our button shows. Remembered
   *  on this site. */
  enable() {
    choice()?.enable();
  },
  /** Opt this user out: with `data-opt-in="on"`, our button hides and an open
   *  widget closes. Remembered on this site. */
  disable() {
    choice()?.disable();
  },
  /** Whether this user has opted in. "tellfix:enabled-change"
   *  ({ detail: { enabled } }) fires on window when it changes. */
  isEnabled(): boolean {
    return choice()?.isEnabled() ?? false;
  },
  /** True for an event from inside the widget, for a host's focus trap to let
   *  through: outside its shadow root the target is only the host element. */
  isTellfixEvent,
};

declare global {
  interface Window {
    Tellfix: typeof api;
  }
}
// Turbo Drive, Livewire's wire:navigate and htmx run the scripts in each new
// <body> they swap in, so a tag before </body> runs again on every navigation.
// The first run owns the page; the widget it mounted is kept on the new body
// (lib/keep-on-page.ts), so a second would be a duplicate. A run that finds
// no config gives the claim back, so a later tag that has one still boots.
const LOADED = Symbol.for("tellfix.widget.loaded");
const firstRun = !Reflect.has(window, LOADED);
if (firstRun) {
  Reflect.set(window, LOADED, true);
  window.Tellfix = api;
}

function findScript(): HTMLScriptElement | null {
  return currentScript ?? document.querySelector<HTMLScriptElement>(SCRIPT_SELECTOR);
}

/** The console and requests, heard from the moment this file runs rather
 *  than from DOMContentLoaded: a page's own deferred and module scripts run
 *  in between, and an app that fails while it starts is the one with a bug
 *  to report. Read now, the tag's attributes say what to keep; the widget
 *  takes both over when it mounts and stops them with it. */
let listening: { errors: ErrorLog; trail: Trail } | null = null;
if (firstRun) {
  const config = readConfig(findScript());
  if (config) {
    listening = {
      errors: captureErrors(),
      trail: captureTrail({ network: config.network, console: config.console }),
    };
  }
}

function boot() {
  const config = readConfig(findScript());
  if (!config) {
    console.error(
      "[tellfix] missing data-project or data-endpoint on the script tag (or project= and endpoint= in its src)",
    );
    Reflect.deleteProperty(window, LOADED);
    return;
  }

  widget = mount({
    transport: tellfixTransport({
      endpoint: config.endpoint,
      projectKey: config.projectKey as ProjectKey,
    }),
    trigger: config.trigger,
    position: config.position,
    theme: config.theme,
    featureRequests: config.featureRequests,
    commentsForAgent: config.commentsForAgent,
    optIn: config.optIn,
    optInLink: config.optInLink,
    optInScope: config.projectKey,
    draggable: config.draggable,
    shortcuts: config.shortcuts,
    emailCapture: config.emailCapture,
    consoleErrors: listening?.errors ?? true,
    trail: listening?.trail ?? { network: config.network, console: config.console },
    // The built widget.js fetches rrweb and modern-screenshot as the sibling
    // widget-capture.js. The dev server has no such file; core's default
    // `import()`s work there instead.
    loader: import.meta.env.DEV ? undefined : siblingScriptLoader,
    identity: earlyIdentity,
    fields: earlyFields,
    // A call to setSentry() before the widget mounted wins over the tag.
    sentry: earlySentry ?? config.sentry,
    onSubmitted: ({ id }) =>
      window.dispatchEvent(new CustomEvent("tellfix:submitted", { detail: { id } })),
  });

  // "mount" mode: the host opens feedback from its own element. Delegated,
  // like data-tellfix below, so an element rendered later or a <body> a
  // Turbo-style navigation swapped in still opens it. In the capture phase:
  // the host's own handler on that element (a menu item that calls
  // stopPropagation, say) runs after this, so it can't swallow the click
  // before it reaches the document.
  const mountSelector = config.trigger === "manual" ? config.mount : undefined;
  const isMountTrigger = (target: EventTarget | null) =>
    !!mountSelector && target instanceof Element && safeClosest(target, mountSelector) !== null;
  if (mountSelector) {
    document.addEventListener(
      "click",
      (event) => {
        if (isMountTrigger(event.target)) api.open();
      },
      true,
    );
  }

  // Any element marked data-tellfix is a trigger, e.g.
  // <button data-tellfix="feature">Request a feature</button>. Delegated, so
  // elements a single-page app renders later work too.
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    // already opened by the capture listener above
    if (isMountTrigger(event.target)) return;
    const el = event.target.closest("[data-tellfix]");
    if (!(el instanceof HTMLElement)) return;
    const action = triggerAction(el.dataset.tellfix);
    if (action === "open") api.open();
    else if (action) api.start(action);
  });
}

/** `closest` that treats a selector the host mistyped as matching nothing. */
function safeClosest(el: Element, selector: string): Element | null {
  try {
    return el.closest(selector);
  } catch {
    return null;
  }
}

if (firstRun) {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
}
