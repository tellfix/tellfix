import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  createTellfix,
  type Tellfix,
  type BeforeSend,
  type TellfixOptions,
  type CaptureLoader,
  type Identity,
  type PrivacyOptions,
  type RecordingOptions,
  type ReplayBufferOptions,
  type ReportField,
  type ScreenshotOptions,
  type SentrySource,
  type SubmitResult,
  type TrailOptions,
  type Transport,
} from "@tellfix/core";

const TellfixContext = createContext<Tellfix | null>(null);

interface OwnedProps {
  /** Where finished reports go. Keep it stable (module-level or `useMemo`):
   *  a new transport means a new instance. `null` while there is nowhere to
   *  send them: no instance, and the tree below renders as it would with one,
   *  so it keeps its state when a transport arrives. */
  transport: Transport | null;
  /** Who is filing. Changing it calls `identify()` on the live instance;
   *  removing it (sign-out) clears the identity. Left unset throughout, it
   *  leaves an identity set with `identify()` alone. */
  identity?: Identity;
  /** Your app's own details for every report (clinic, plan, ...). Changing it
   *  calls `setFields()` on the live instance. */
  fields?: ReportField[];
  /** Where bug reports' Sentry ids come from: your Sentry namespace
   *  (`import * as Sentry from "@sentry/react"`), ids passed by hand, or
   *  `false` for none. Default: `window.Sentry` when the page has one.
   *  Changing it calls `setSentry()` on the live instance. */
  sentry?: SentrySource;
  /** Also file each report in Sentry's User Feedback. Default false. Read
   *  when the instance is created, like the five below. */
  sentryFeedback?: boolean;
  /** Mask text in recordings, cover it in screenshots. Read when the instance
   *  is created; a change takes effect with the next `transport`. So are the
   *  four below. */
  privacy?: PrivacyOptions;
  /** Collect console errors for bug reports. Default true. */
  consoleErrors?: boolean;
  /** Keep the page's recent console messages and requests, timed, for bug
   *  reports: `{ console: "all" }` for every console level, `{ network:
   *  false }` for no requests, false for neither. Default true. */
  trail?: boolean | TrailOptions;
  /** Keep the last 10 clicks and key presses the page took 200 ms or more to
   *  answer, for bug reports. Default true; Safari can't time them. */
  slowInteractions?: boolean;
  /** Record narration with sessions (default yes), and extra rrweb options. */
  recording?: RecordingOptions;
  /** Keep the page's last moments in memory, so the user can attach them. Our
   *  widget starts it; a UI of your own calls `startReplay()`. Default false. */
  replayBuffer?: boolean | ReplayBufferOptions;
  /** Screenshot pixel density, asset timeout and size budget. */
  screenshot?: ScreenshotOptions;
  /** How rrweb and modern-screenshot are loaded. Default `import()`. */
  loader?: CaptureLoader;
  /** Scrub or drop each report before it is sent. May change between renders. */
  beforeSend?: BeforeSend;
  /** Called after every successful submit. May change between renders. */
  onSubmitted?: (result: SubmitResult) => void;
  tellfix?: never;
}

interface GivenProps {
  /** An instance the caller created and will `destroy()` itself. For shells
   *  outside React, like the script-tag bundle, that need the instance before
   *  anything renders. */
  tellfix: Tellfix;
  transport?: never;
  identity?: never;
  fields?: never;
  sentry?: never;
  sentryFeedback?: never;
  privacy?: never;
  consoleErrors?: never;
  trail?: never;
  slowInteractions?: never;
  recording?: never;
  replayBuffer?: never;
  screenshot?: never;
  loader?: never;
  beforeSend?: never;
  onSubmitted?: never;
}

export type TellfixProviderProps = (OwnedProps | GivenProps) & { children?: ReactNode };

/**
 * Makes one `Tellfix` available to the tree below it.
 *
 * Given `transport`, it owns the instance: created in an effect, not during
 * render, because creating it patches `console.error`, which must not happen
 * on the server and must happen exactly once under StrictMode's
 * mount-unmount-mount. The cost is one render where `useTellfix()` is still
 * `null`. Given `tellfix`, it only provides it.
 */
export function TellfixProvider(props: TellfixProviderProps) {
  if (props.tellfix) {
    return <TellfixContext value={props.tellfix}>{props.children}</TellfixContext>;
  }
  return <OwnedProvider {...props} />;
}

function OwnedProvider({
  transport,
  identity,
  fields,
  sentry,
  sentryFeedback,
  privacy,
  consoleErrors,
  trail,
  slowInteractions,
  recording,
  replayBuffer,
  screenshot,
  loader,
  beforeSend,
  onSubmitted,
  children,
}: OwnedProps & { children?: ReactNode }) {
  const [tellfix, setTellfix] = useState<Tellfix | null>(null);

  // Read through refs so a new callback or identity does not rebuild the instance.
  const onSubmittedRef = useRef(onSubmitted);
  useEffect(() => {
    onSubmittedRef.current = onSubmitted;
  }, [onSubmitted]);
  const beforeSendRef = useRef(beforeSend);
  useEffect(() => {
    beforeSendRef.current = beforeSend;
  }, [beforeSend]);
  // What the instance is created with; read only when `transport` changes.
  const setupRef = useRef({
    privacy,
    consoleErrors,
    trail,
    slowInteractions,
    recording,
    replayBuffer,
    screenshot,
    loader,
    sentryFeedback,
  });
  useEffect(() => {
    setupRef.current = {
      privacy,
      consoleErrors,
      trail,
      slowInteractions,
      recording,
      replayBuffer,
      screenshot,
      loader,
      sentryFeedback,
    };
  }, [privacy, consoleErrors, trail, slowInteractions, recording, replayBuffer, screenshot, loader, sentryFeedback]);
  const sentryRef = useRef(sentry);
  useEffect(() => {
    sentryRef.current = sentry;
  }, [sentry]);
  const identityRef = useRef(identity);
  useEffect(() => {
    identityRef.current = identity;
  }, [identity]);
  const fieldsRef = useRef(fields);
  useEffect(() => {
    fieldsRef.current = fields;
  }, [fields]);

  useEffect(() => {
    if (!transport) return;
    const options: TellfixOptions = {
      transport,
      identity: identityRef.current,
      fields: fieldsRef.current,
      ...(sentryRef.current !== undefined && { sentry: sentryRef.current }),
      ...setupRef.current,
      // Always installed, so a callback that arrives on a later render (a
      // privacy policy loaded async) still runs on this instance.
      beforeSend: (report) => (beforeSendRef.current ? beforeSendRef.current(report) : report),
      onSubmitted: (result) => onSubmittedRef.current?.(result),
    };
    const instance = createTellfix(options);
    setTellfix(instance);
    return () => {
      instance.destroy();
      setTellfix(null);
    };
  }, [transport]);

  // Dropping the identity prop (a sign-out) clears it, so the next user's
  // reports never carry the previous account's name. Only that change clears
  // it: a provider that was never given one leaves alone an identity a child
  // set with `identify()`, however often the instance is rebuilt.
  const lastIdentity = useRef(identity);
  useEffect(() => {
    const had = lastIdentity.current;
    lastIdentity.current = identity;
    if (!tellfix) return;
    if (identity) tellfix.identify(identity);
    else if (had) tellfix.identify(null);
  }, [tellfix, identity]);

  // The prop owns the instance's fields: dropping it clears them, so a
  // signed-out user's reports never carry the previous account's details.

  useEffect(() => {
    tellfix?.setFields(fields ?? []);
  }, [tellfix, fields]);

  // Dropping the prop goes back to the default, `window.Sentry`.
  useEffect(() => {
    tellfix?.setSentry(sentry ?? true);
  }, [tellfix, sentry]);

  return <TellfixContext value={tellfix}>{children}</TellfixContext>;
}

/** The nearest provider's instance. `null` during the first render and on the
 *  server, before the provider's effect has created it. */
export function useTellfix(): Tellfix | null {
  return useContext(TellfixContext);
}
