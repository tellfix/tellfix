import {
  captureErrors,
  captureShortcut,
  captureTrail,
  evaluateWidgetTargeting,
  optInChoice,
  shortcutModePreference,
  takeOptInLink,
  tellfixTransport,
  type ErrorLog,
  type FixedReports,
  type OptInChoice,
  type ShortcutModePreference,
  type Identity,
  type ProjectKey,
  type ReportField,
  type SentrySource,
  type Trail,
  type Transport,
  type WidgetAccess,
  type WidgetTargeting,
} from "@tellfix/core";
import { applyBrandTokens } from "./lib/branding.ts";
import { readConfig, SCRIPT_SELECTOR, triggerAction, type WidgetConfig } from "./lib/config.ts";
import { launcherMessages } from "./lib/i18n/launcher-messages.ts";
import { keepOnPage } from "./lib/keep-on-page.ts";
import { loadApp } from "./lib/load-app.ts";
import { siblingScriptLoader } from "./lib/load-capture.ts";
import { createShadowHost, isTellfixEvent, TELLFIX_HOST_ID, type ShadowHost } from "./lib/shadow-host.ts";
import { getTargetingEnvironment, subscribeTargetingEnvironment } from "./lib/targeting-observer.ts";
import { applyTheme } from "./lib/theme.ts";
import { createVanillaLauncher, type LauncherStatus, type VanillaLauncherHandle } from "./lib/vanilla-launcher.ts";
import { createVanillaStatusPopover, type VanillaStatusPopoverHandle } from "./lib/vanilla-status.ts";
import type { StartMode } from "./lib/widget-store.ts";
import type { WidgetHandle } from "./mount.tsx";

// The script-tag bundle (`widget.js`). A thin vanilla-DOM loader: it reads the
// <script> tag, starts background console-error and trail capture, renders the
// floating launcher inside the Shadow DOM, and publishes `window.Tellfix`.
// React 19, all seven screens, and the full stylesheet live in the sibling
// `widget-app.js` bundle and load only on first user interaction.

// Captured at eval time - for a classic <script src> this is the embedding tag.
// Module scripts (dev harness) leave it null, so we fall back to a query below.
const currentScript = document.currentScript as HTMLScriptElement | null;

type PendingAction = { type: "open" } | { type: "start"; mode: StartMode };

let widget: WidgetHandle | null = null;
let appLoading: Promise<void> | null = null;
let pendingAction: PendingAction | null = null;
let earlyIdentity: Identity | undefined;
let earlyFields: ReportField[] | undefined;
let earlySentry: SentrySource | undefined;

interface BootState {
  config: WidgetConfig;
  transport: Transport;
  host: ShadowHost;
  optIn: OptInChoice;
  /** The user's keyboard shortcut mode for the project, read before the UI
   *  loads and handed to it. */
  shortcuts: ShortcutModePreference;
  launcher: VanillaLauncherHandle | null;
  status: VanillaStatusPopoverHandle | null;
  /** Whether this page view gets the widget, as the access check says. */
  shown: boolean;
  /** Active client-side targeting policy from `/ingest/access`, if any. */
  targeting: WidgetTargeting | null;
  /** What asking which of this browser's reports are fixed found (null:
   *  none); undefined until asked. Handed to the UI, which shows the notice. */
  fixed?: FixedReports | null;
  syncTargeting: () => void;
  /** Resolved `/ingest/access` answer, handed off to `widget-app.js`. */
  access?: WidgetAccess;
  releaseHost: () => void;
  stopTheme: () => void;
  stopOptIn: () => void;
  stopShortcuts: () => void;
  stopTargeting: () => void;
}
let booted: BootState | null = null;

/** The user's remembered opt-in for this tag's project. Works before boot as
 *  well, from the tag's attributes, so a host toggle that renders first reads
 *  the right value; null with no project to remember it for. */
function choice(): OptInChoice | null {
  // kept once found: a Turbo-style navigation may take the tag off the page
  projectKey ??= readConfig(findScript())?.projectKey;
  return projectKey ? optInChoice(projectKey) : null;
}
let projectKey: string | undefined;

function setLoadStatus(state: BootState, next: LauncherStatus): void {
  if (state.launcher) state.launcher.setStatus(next);
  else state.status?.setStatus(next);
}

function ensureApp(): void {
  if (widget || !booted) return;
  // A page view the access check hides the widget from (a project for review
  // links only) gets nothing to open, so nothing to fetch either. The action
  // waits in case the check, still out, says to show it after all.
  if (!booted.shown) return;
  if (appLoading) {
    // Repeat clicks keep the single request active; if a background load was
    // already in flight, start showing loading feedback now that the user asked.
    if (pendingAction) setLoadStatus(booted, { kind: "loading" });
    return;
  }

  const state = booted;
  if (pendingAction) setLoadStatus(state, { kind: "loading" });
  appLoading = loadApp()
    .then(({ mount }) => {
      if (widget) return;
      const { config, transport, host, optIn, shortcuts, launcher, status } = state;
      // Mounted first and only then is our own launcher taken down, so a
      // mount that throws leaves the page as it was, launcher and all, for
      // the next click to try again.
      widget = mount(
        {
          transport,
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
          nameCapture: config.nameCapture,
          locale: config.locale,
          consoleErrors: listening?.errors ?? true,
          trail: listening?.trail ?? { network: config.network, console: config.console, actions: config.actions },
          // The built widget-app.js fetches modern-screenshot and rrweb as
          // independent sibling scripts. The dev server has no such files;
          // core's default `import()`s work there instead.
          loader: import.meta.env.DEV ? undefined : siblingScriptLoader,
          identity: earlyIdentity,
          fields: earlyFields,
          // A call to setSentry() before the widget mounted wins over the tag.
          sentry: earlySentry ?? config.sentry,
          onSubmitted: ({ id }) => window.dispatchEvent(new CustomEvent("tellfix:submitted", { detail: { id } })),
        },
        // widget-app.js has its own copy of core and of our modules: the
        // host, the opt-in choice and shortcut mode (held in memory where
        // storage is blocked) and a dragged launcher's corner are handed
        // over, not looked up again.
        { host, optIn, shortcuts, corner: launcher?.corner() ?? null, fixed: state.fixed, access: state.access },
      );

      // The UI owns the host from here.
      launcher?.destroy();
      status?.destroy();
      state.stopTargeting();
      state.stopShortcuts();
      state.stopOptIn();
      state.stopTheme();
      state.releaseHost();

      const action = pendingAction;
      pendingAction = null;
      if (action?.type === "open") widget.open();
      else if (action?.type === "start") widget.start(action.mode);
    })
    .catch((err: unknown) => {
      // Forget the failed attempt so the next click or API call retries cleanly,
      // but preserve pendingAction so "Try again" replays the requested mode.
      appLoading = null;
      console.error("[tellfix] couldn't load widget UI", err);
      if (pendingAction && state.shown) {
        setLoadStatus(state, {
          kind: "error",
          onRetry: () => ensureApp(),
          onDismiss: () => {
            pendingAction = null;
            setLoadStatus(state, { kind: "idle" });
          },
        });
      } else {
        setLoadStatus(state, { kind: "idle" });
      }
    });
}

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
    if (widget) {
      widget.setFields(fields);
    } else {
      earlyFields = fields;
      booted?.syncTargeting();
    }
  },
  /** Where bug reports' Sentry ids come from: your Sentry namespace, ids
   *  passed by hand (`{ eventId, replayId, traceId, dsn }`), `true` for
   *  `window.Sentry` (the default), or `false` for none. */
  setSentry(source: SentrySource) {
    if (widget) widget.setSentry(source);
    else earlySentry = source;
  },
  open() {
    if (widget) {
      widget.open();
      return;
    }
    pendingAction = { type: "open" };
    ensureApp();
  },
  /** "screenshot", "record", "feature" or "comment": skips the chooser. */
  start(mode: StartMode) {
    if (widget) {
      widget.start(mode);
      return;
    }
    pendingAction = { type: "start", mode };
    ensureApp();
  },
  close() {
    if (widget) {
      widget.close();
      return;
    }
    pendingAction = null;
    if (booted) setLoadStatus(booted, { kind: "idle" });
  },
  /** Opt this user in: with `data-opt-in="on"`, our button shows. Remembered
   *  on this site. */
  enable() {
    if (widget) widget.enable();
    else choice()?.enable();
  },
  /** Opt this user out: with `data-opt-in="on"`, our button hides and an open
   *  widget closes. Remembered on this site. */
  disable() {
    if (widget) widget.disable();
    else choice()?.disable();
  },
  /** Whether this user has opted in. "tellfix:enabled-change"
   *  ({ detail: { enabled } }) fires on window when it changes. */
  isEnabled(): boolean {
    return widget ? widget.isEnabled() : (choice()?.isEnabled() ?? false);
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
 *  takes both over when `widget-app.js` mounts and stops them with it. */
let listening: { errors: ErrorLog; trail: Trail } | null = null;
if (firstRun) {
  const config = readConfig(findScript());
  if (config) {
    listening = {
      errors: captureErrors(),
      trail: captureTrail({ network: config.network, console: config.console, actions: config.actions }),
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

  projectKey ??= config.projectKey;
  if (!listening) {
    listening = {
      errors: captureErrors(),
      trail: captureTrail({ network: config.network, console: config.console, actions: config.actions }),
    };
  }

  const transport = tellfixTransport({
    endpoint: config.endpoint,
    projectKey: config.projectKey as ProjectKey,
  });

  const host = createShadowHost({ id: TELLFIX_HOST_ID });
  document.body.appendChild(host.element);
  const releaseHost = keepOnPage(host.element);
  const stopTheme = applyTheme(host.container, config.theme);

  const optIn = optInChoice(config.projectKey);
  if (config.optIn && config.optInLink) takeOptInLink(optIn);
  const shortcuts = shortcutModePreference(config.projectKey);

  const launcher =
    config.trigger === "floating"
      ? createVanillaLauncher({
          container: host.container,
          position: config.position,
          draggable: config.draggable,
          onClick: () => api.open(),
          messages: launcherMessages(config.locale),
        })
      : null;

  const status = launcher
    ? null
    : createVanillaStatusPopover({
        container: host.container,
        position: config.position,
        aboveLauncher: false,
      });
  status?.setMessages(launcherMessages(config.locale));

  const targetingMatches = (state: BootState): boolean => {
    const env = getTargetingEnvironment();
    return evaluateWidgetTargeting(state.targeting, {
      pathname: env.pathname,
      device: env.device,
      fields: earlyFields,
    }).matched;
  };

  const syncLauncher = () => {
    if (!launcher || widget || !booted) return;
    const enabled = !config.optIn || optIn.isEnabled();
    if (booted.shown && enabled && targetingMatches(booted)) launcher.show();
    else launcher.hide();
  };

  let wasEnabled = optIn.isEnabled();
  const stopOptIn = optIn.subscribe(() => {
    const nowEnabled = optIn.isEnabled();
    if (config.optIn && wasEnabled && !nowEnabled) {
      pendingAction = null;
      if (booted) setLoadStatus(booted, { kind: "idle" });
    }
    wasEnabled = nowEnabled;
    syncLauncher();
  });

  // Alt+Shift+F, S and R before the UI has loaded (it listens itself once
  // it has), as long as the user can see the widget at all and hasn't turned
  // shortcuts off: off from the tag or from the user is off.
  const onKeyDown = (e: KeyboardEvent) => {
    if (widget || !booted?.shown || !targetingMatches(booted) || (config.optIn && !optIn.isEnabled())) return;
    const action = captureShortcut(e, shortcuts.get());
    if (!action || (action === "record" && typeof MutationObserver === "undefined")) return;
    e.preventDefault();
    if (action === "open") api.open();
    else api.start(action);
  };
  let stopShortcuts = () => {};
  if (config.shortcuts) {
    window.addEventListener("keydown", onKeyDown);
    stopShortcuts = () => window.removeEventListener("keydown", onKeyDown);
  }

  const state: BootState = {
    config,
    transport,
    host,
    optIn,
    shortcuts,
    launcher,
    status,
    // Until the access check answers, shown unless the transport says to hold
    // it back (a project that hid it last time), as TellfixWidget does.
    shown: !(transport.holdForAccess?.() ?? false),
    targeting: null,
    syncTargeting: () => {
      syncLauncher();
      if (state.targeting && state.shown) askFixed();
    },
    releaseHost,
    stopTheme,
    stopOptIn,
    stopShortcuts,
    stopTargeting: () => {},
  };
  booted = state;
  syncLauncher();

  // "Fixed since you reported it": asked once the access check says this
  // page view gets the widget, for a user who hasn't opted out. Anything
  // found loads the UI, which draws the notice; nothing found costs no more
  // than the question, and no question at all from a browser that sent none.
  let fixedAsked = false;
  const askFixed = () => {
    if (fixedAsked || widget || appLoading || !transport.fixedReports) return;
    // asked once a page it may show on is reached
    if (!targetingMatches(state)) return;
    if (config.optIn && !optIn.isEnabled()) return;
    fixedAsked = true;
    void transport.fixedReports().then(
      (found) => {
        // a UI already mounted asked for itself
        if (widget) return;
        state.fixed = found;
        if (found) ensureApp();
      },
      () => {},
    );
  };

  const answered = (access: Pick<WidgetAccess, "show" | "targeting">) => {
    state.shown = access.show;
    state.targeting = access.targeting ?? null;
    state.stopTargeting();
    state.stopTargeting =
      state.targeting && !widget
        ? subscribeTargetingEnvironment(() => {
            state.syncTargeting();
          })
        : () => {};
    syncLauncher();
    // an open() or start() that waited on the answer
    if (access.show && pendingAction) ensureApp();
    // One that was already loading opens nothing for this visitor.
    if (!access.show) setLoadStatus(state, { kind: "idle" });
    if (access.show) askFixed();
  };
  void Promise.resolve()
    .then(() => transport.access?.())
    .then((access) => {
      if (access) {
        state.access = access;
        (launcher ?? status)?.setMessages(launcherMessages(config.locale ?? access.widgetLocale, access.widgetCopy));
        if (launcher) {
          launcher.setBranding({
            color: access.widgetColor,
            style: access.widgetLauncherStyle,
            label: access.widgetLauncherLabel,
          });
        } else {
          applyBrandTokens(host.container, access.widgetColor);
        }
        answered(access);
      }
    })
    .catch(() => answered({ show: true }));

  // If `open()` or `start()` was called before DOMContentLoaded, load the UI now.
  if (pendingAction) ensureApp();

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
