import { createRoot } from "react-dom/client";
import {
  createTellfix,
  optInChoice,
  type TellfixOptions,
  type Identity,
  type ReportField,
  type SentrySource,
} from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import type { TriggerMode, WidgetTheme } from "@tellfix/shared";
import type { Position } from "./lib/position.ts";
import { ShadowHostContext } from "./lib/host-context.ts";
import { keepOnPage } from "./lib/keep-on-page.ts";
import type { ShadowHost } from "./lib/shadow-host.ts";
import { widgetStore, type StartMode } from "./lib/widget-store.ts";
import type { WidgetComponents } from "./slots.ts";
import { TellfixWidget } from "./widget.tsx";

export interface MountOptions extends TellfixOptions {
  trigger?: TriggerMode;
  position?: Position;
  theme?: WidgetTheme;
  /** Offer "Suggest a feature" in the chooser (default `true`). */
  featureRequests?: boolean;
  /** Mark comments left on the page for coding agents (default `true`). */
  commentsForAgent?: boolean;
  /** Keep our launcher hidden until this user opts in with `enable()` or a
   *  `?tellfix=on` link (default `false`). See `TellfixWidgetProps.optIn`. */
  optIn?: boolean;
  /** With `optIn`, whether `?tellfix=on` / `?tellfix=off` opts the user in
   *  or out (default `true`). */
  optInLink?: boolean;
  /** Names the remembered choice: pass your project key, so two projects on
   *  one site keep their own. */
  optInScope?: string;
  /** Let the end user drag the launcher to another corner (default `true`). */
  draggable?: boolean;
  /** Your own React components for any step; see `TellfixWidgetProps`. They
   *  must use the same React as this package. */
  components?: WidgetComponents;
  /** A line under each panel's title, such as "Reporting to Acme staging". */
  caption?: string;
}

/** The mounted widget, for a host with no React tree of its own. */
export interface WidgetHandle {
  /** Show the chooser. */
  open(): void;
  /** Go straight into a screenshot, a recording or a feature request,
   *  skipping the chooser. */
  start(mode: StartMode): void;
  close(): void;
  /** Who files from now on. `null` forgets them, for a sign-out, so later
   *  reports carry no identity. */
  identify(identity: Identity | null): void;
  /** Replaces your app's details sent with every report. */
  setFields(fields: ReportField[]): void;
  /** Opt this user in: with `optIn`, our launcher shows. Remembered on this
   *  site. */
  enable(): void;
  /** Opt this user out: with `optIn`, our launcher hides and an open widget
   *  closes. Remembered on this site. */
  disable(): void;
  /** Whether this user has opted in, for your own "Help improve this app"
   *  toggle. `tellfix:enabled-change` on `window` says when it changes. */
  isEnabled(): boolean;
  /** Where bug reports' Sentry ids come from: your Sentry namespace, ids
   *  passed by hand (`{ eventId, replayId, traceId, dsn }`), `true` for
   *  `window.Sentry` (the default), or `false` for none. */
  setSentry(source: SentrySource): void;
  /** Unmount the UI, remove it from the page and destroy the instance. */
  destroy(): void;
}

/** Put the widget on the page. This is what the script-tag bundle calls; a
 *  React host should render `<TellfixWidget />` instead. */
export function mount(
  {
    trigger,
    position,
    theme,
    featureRequests,
    commentsForAgent,
    optIn,
    optInLink,
    optInScope,
    draggable,
    components,
    caption,
    ...options
  }: MountOptions,
  host?: ShadowHost,
): WidgetHandle {
  const tellfix = createTellfix(options);
  const store = widgetStore(tellfix);
  const choice = optInChoice(optInScope);

  // The React root itself renders nothing visible: the widget portals into
  // the shadow host it creates (or takes over from the thin script-tag loader).
  // This element only anchors the tree.
  const anchor = document.createElement("div");
  anchor.setAttribute("data-tellfix-root", "");
  // A page's `div { padding: 1rem }` or `div { min-height: 100vh }` would
  // otherwise give this empty element a box at the end of <body>. Inline and
  // important: no stylesheet rule outranks it.
  anchor.hidden = true;
  anchor.style.setProperty("display", "none", "important");
  document.body.appendChild(anchor);
  const release = keepOnPage(anchor);
  const root = createRoot(anchor);
  root.render(
    <TellfixProvider tellfix={tellfix}>
      <ShadowHostContext.Provider value={host}>
        <TellfixWidget
          trigger={trigger}
          position={position}
          theme={theme}
          featureRequests={featureRequests}
          commentsForAgent={commentsForAgent}
          optIn={optIn}
          optInLink={optInLink}
          optInScope={optInScope}
          draggable={draggable}
          components={components}
          caption={caption}
        />
      </ShadowHostContext.Provider>
    </TellfixProvider>,
  );

  return {
    open: store.open,
    start: store.start,
    close: store.close,
    identify: tellfix.identify,
    setFields: tellfix.setFields,
    enable: choice.enable,
    disable: choice.disable,
    isEnabled: choice.isEnabled,
    setSentry: tellfix.setSentry,
    destroy() {
      release();
      root.unmount();
      anchor.remove();
      tellfix.destroy();
    },
  };
}
