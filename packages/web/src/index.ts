// @tellfix/web - the Tellfix web SDK, one package for every stack.
//
// This entry is for any page with a bundler: init() puts Tellfix's widget on
// it and hands back the same calls the script tag publishes as
// `window.Tellfix`. In React or Next.js, use ./react. To build a UI of your
// own: ./core is the capture engine, ./ui and ./markup are our screens.
//
// Importing this loads next to nothing. init() fetches the widget, and the
// React its UI is drawn with, as a chunk of their own once the page is up, so
// an app in Vue, Svelte or Angular keeps both out of its first load. The
// screens arrive when the widget first shows, rrweb and modern-screenshot on
// the first capture.

import {
  captureErrors,
  captureSlowInteractions,
  captureTrail,
  optInChoice,
  takeOptInLink,
  type TrailOptions,
} from "@tellfix/core";
import type { MountOptions, WidgetHandle } from "@tellfix/widget";
import { NO_DESTINATION, transportFor, type Destination } from "./destination.ts";
import { onPage } from "./on-page.ts";

/** Everything `init()` takes: where reports go, then what `mount()` and the
 *  engine take, all optional. */
export type InitOptions = Destination &
  Omit<MountOptions, "transport" | "consoleErrors" | "trail" | "slowInteractions" | "optInScope"> & {
    /** Collect console errors for bug reports, from the moment `init()` is
     *  called. Default true. */
    consoleErrors?: boolean;
    /** Keep the page's recent console messages (errors and warnings, or
     *  every level with `{ console: "all" }`) and the requests it makes
     *  (method, address, status and time; `{ network: false }` for none),
     *  and what the user clicked, typed in and went to (never what they
     *  typed; `{ actions: false }` for none), from the moment `init()` is
     *  called. Default true; false keeps none of it. */
    trail?: boolean | TrailOptions;
    /** Keep the last 10 clicks and key presses the page took 200 ms or more
     *  to answer, with those the browser kept from before `init()`. Default
     *  true; Safari can't time them and keeps none. */
    slowInteractions?: boolean;
  };

/** The widget on the page: the calls `window.Tellfix` has, plus `destroy()`. */
export type TellfixHandle = WidgetHandle;

/** For a server render, or a call with nowhere to send reports: nothing on
 *  the page, and nothing to do. */
const NO_HANDLE: TellfixHandle = {
  open: () => {},
  start: () => {},
  close: () => {},
  identify: () => {},
  setFields: () => {},
  enable: () => {},
  disable: () => {},
  isEnabled: () => false,
  setSentry: () => {},
  destroy: () => {},
};

/**
 * Put Tellfix on the page. Call it once, when your app starts:
 *
 *     const tellfix = init({ projectKey: "pk_..." });
 *     tellfix.identify({ id: user.id, email: user.email });
 *
 * The handle works at once. Calls made before the widget's code has arrived
 * are kept and run in order when it does, so nothing has to wait for it.
 *
 * A page holds one widget. Calling `init()` again, as a module that hot
 * reloads does, takes the earlier widget off the page and starts over with
 * the new options; the earlier handle then does nothing.
 *
 * On a server there is no page, so it returns a handle that does nothing:
 * code shared by a server render and the browser can call it as is.
 */
export function init({ projectKey, endpoint, transport: given, ...options }: InitOptions): TellfixHandle {
  if (typeof document === "undefined") return NO_HANDLE;
  const transport = transportFor({ projectKey, endpoint, transport: given });
  if (!transport) {
    console.error(NO_DESTINATION);
    return NO_HANDLE;
  }
  onPage.get()?.destroy();

  // The user's opt-in is answered now, not when the widget's code arrives: a
  // host's "Help improve this app" toggle renders with the right value, and a
  // `?tellfix=on` link counts from the first `isEnabled()`. One choice per
  // project key; a transport of your own shares one.
  const optInScope = projectKey ?? "default";
  const choice = optInChoice(optInScope);
  if (options.optIn && options.optInLink !== false) takeOptInLink(choice);

  // Console errors from now, not from when the widget's code arrives: an app
  // that throws while it starts up is the one with a bug to report.
  const errors = options.consoleErrors === false ? null : captureErrors();
  // The same for the trail: the requests an app makes as it starts are the
  // ones most likely to fail.
  const trail =
    options.trail === false
      ? null
      : captureTrail({
          privacy: options.privacy,
          ...(options.consoleErrors === false && { console: false }),
          ...(typeof options.trail === "object" && options.trail),
        });
  const slow = options.slowInteractions === false ? null : captureSlowInteractions();
  let widget: WidgetHandle | null = null;
  let destroyed = false;
  const early: ((widget: WidgetHandle) => void)[] = [];
  const run = (call: (widget: WidgetHandle) => void) => {
    if (widget) call(widget);
    else if (!destroyed) early.push(call);
  };

  const handle: TellfixHandle = {
    open: () => run((w) => w.open()),
    start: (mode) => run((w) => w.start(mode)),
    close: () => run((w) => w.close()),
    identify: (identity) => run((w) => w.identify(identity)),
    setFields: (fields) => run((w) => w.setFields(fields)),
    enable: choice.enable,
    disable: choice.disable,
    isEnabled: choice.isEnabled,
    setSentry: (source) => run((w) => w.setSentry(source)),
    destroy() {
      destroyed = true;
      early.length = 0;
      // the engine stops them once it has them
      if (!widget) {
        errors?.stop();
        trail?.stop();
        slow?.stop();
      }
      widget?.destroy();
      widget = null;
      onPage.release(handle);
    },
  };
  onPage.set(handle);

  import("@tellfix/widget").then(
    ({ mount }) => {
      // destroyed before it ever reached the page
      if (destroyed) return;
      widget = mount({
        ...options,
        optInScope,
        consoleErrors: errors ?? false,
        trail: trail ?? false,
        slowInteractions: slow ?? false,
        transport,
      });
      for (const call of early.splice(0)) call(widget);
    },
    (error: unknown) => {
      // No widget will come: let go of the calls kept for it, and of the
      // page's console.error.
      handle.destroy();
      console.error("[tellfix] the widget could not be loaded", error);
    },
  );

  return handle;
}

export {
  TELLFIX_CLOUD_ENDPOINT,
  type CustomDestination,
  type Destination,
  type ProjectDestination,
} from "./destination.ts";
export type {
  CaptureMode,
  ChooserProps,
  ComposerProps,
  FeatureComposerProps,
  LauncherProps,
  MarkupOverlayProps,
  Position,
  RecordOverlayProps,
  ResultProps,
  StartMode,
  TriggerMode,
  WidgetComponents,
  WidgetTheme,
} from "@tellfix/widget";
export type {
  BeforeSend,
  Identity,
  PrivacyOptions,
  ProjectKey,
  ReplayBufferOptions,
  ReportField,
  ReportFieldType,
  SentryIds,
  SentrySdk,
  SentrySource,
  SubmitResult,
  Transport,
} from "@tellfix/core";
