// @tellfix/web/react - Tellfix in React and Next.js.
//
// <Tellfix projectKey="pk_..." /> once, anywhere: it owns the engine and
// renders our widget. useTellfix() opens it from any component on the page,
// under <Tellfix> or not. This file is a client boundary, so a Next.js server
// component (app/layout.tsx) can render <Tellfix /> with no wrapper of its
// own: the directive below must stay the first statement.
"use client";

import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { optInChoice, type TellfixOptions, type TrailOptions } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget, useTellfixWidget, type TellfixWidgetProps } from "@tellfix/widget";
import { NO_DESTINATION, transportFor, type Destination } from "./destination.ts";
import { pageWidget, type WidgetControls } from "./page-widget.ts";

/** Where reports go, then everything the engine and the widget take, all
 *  optional. From a server component only the plain values can be passed
 *  (`projectKey`, `endpoint`, `identity`, `fields`, `trigger`, ...); the
 *  functions and `components` need a client component of yours. */
export type TellfixProps = Destination &
  Omit<TellfixOptions, "transport" | "consoleErrors" | "trail" | "slowInteractions"> & {
    /** Collect console errors for bug reports. Default true. */
    consoleErrors?: boolean;
    /** Keep the page's recent console messages, requests and user actions
     *  (never what was typed), timed, for bug reports. Default true. */
    trail?: boolean | TrailOptions;
    /** Keep the last 10 clicks and key presses the page took 200 ms or more
     *  to answer, for bug reports. Default true. */
    slowInteractions?: boolean;
  } & Omit<TellfixWidgetProps, "optInScope"> & {
    /** Optional. Components under `<Tellfix>` can also use the engine
     *  (`useTellfixEngine()`, `useDraft()`); `useTellfix()` works anywhere. */
    children?: ReactNode;
  };

/**
 * Tellfix for a React app: the engine and our widget in one component.
 *
 *     <Tellfix projectKey="pk_..." identity={user} />
 *
 * `identity` and `fields` follow your props: a change reaches the next
 * report, and dropping `identity` (a sign-out) clears it. A new `projectKey`,
 * `endpoint` or `transport` starts a new engine, so keep a `transport` of
 * your own stable. Renders nothing on the server.
 */
export function Tellfix({
  projectKey,
  endpoint,
  transport: given,
  trigger,
  position,
  theme,
  featureRequests,
  emailCapture,
  nameCapture,
  locale,
  optIn,
  optInLink,
  draggable,
  shortcuts,
  components,
  children,
  ...engine
}: TellfixProps) {
  // the user's opt-in is remembered per project
  const optInScope = projectKey ?? "default";
  const transport = useMemo(
    () => transportFor({ projectKey, endpoint, transport: given }),
    [projectKey, endpoint, given],
  );
  useEffect(() => {
    if (!transport) console.error(NO_DESTINATION);
  }, [transport]);

  // With nowhere to send reports the host's own tree still renders, in the
  // same place: a key that arrives later must not remount the app under it.
  return (
    <TellfixProvider transport={transport} {...engine}>
      {children}
      {transport && (
        <>
          <PageWidget optInScope={optInScope} />
          <TellfixWidget
            trigger={trigger}
            position={position}
            theme={theme}
            featureRequests={featureRequests}
            emailCapture={emailCapture}
            nameCapture={nameCapture}
            locale={locale}
            optIn={optIn}
            optInLink={optInLink}
            optInScope={optInScope}
            draggable={draggable}
            shortcuts={shortcuts}
            components={components}
          />
        </>
      )}
    </TellfixProvider>
  );
}

/** Publishes this provider's widget as the page's, for `useTellfix()`. */
function PageWidget({ optInScope }: { optInScope: string }) {
  const { isOpen, open, start, close } = useTellfixWidget();
  const choice = optInChoice(optInScope);
  const enabled = useSyncExternalStore(choice.subscribe, choice.isEnabled, offOnServer);
  const { enable, disable } = choice;
  useEffect(
    () => pageWidget.claim({ isOpen, open, start, close, enabled, enable, disable }),
    [isOpen, open, start, close, enabled, enable, disable],
  );
  return null;
}

const offOnServer = () => false;

/** Open or close the page's widget from any component. `open()` shows the
 *  chooser; `start(mode)` skips it, for an app that offers "Report a bug" and
 *  "Request a feature" as buttons of its own. `enabled`, `enable()` and
 *  `disable()` are the user's opt-in, for a "Help improve this app" toggle
 *  (see `<Tellfix optIn />`). Until a `<Tellfix />` has mounted, the calls do
 *  nothing. */
export function useTellfix(): WidgetControls {
  const isOpen = useSyncExternalStore(pageWidget.subscribe, pageWidget.isOpen, offOnServer);
  const enabled = useSyncExternalStore(pageWidget.subscribe, pageWidget.isEnabled, offOnServer);
  return {
    isOpen,
    open: pageWidget.open,
    start: pageWidget.start,
    close: pageWidget.close,
    enabled,
    enable: pageWidget.enable,
    disable: pageWidget.disable,
  };
}

export type { WidgetControls } from "./page-widget.ts";
export {
  TELLFIX_CLOUD_ENDPOINT,
  type CustomDestination,
  type Destination,
  type ProjectDestination,
} from "./destination.ts";
// A host's focus trap lets the widget's keys through with this (see the
// widget's README, "Focus traps").
export { TELLFIX_HOST_ID, isTellfixEvent } from "@tellfix/widget";
// The contracts `components` are checked against, type-only: the screens
// themselves are in ./ui.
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
  SubmitResult,
  Transport,
} from "@tellfix/core";
// For a UI of your own on the engine: the instance under the nearest
// <Tellfix> or <TellfixProvider>, and a draft's state.
export {
  TellfixProvider,
  useDraft,
  useTellfix as useTellfixEngine,
  type TellfixProviderProps,
} from "@tellfix/react";
