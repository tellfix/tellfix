import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import {
  canSessionRecord,
  captureShortcut,
  evaluateWidgetTargeting,
  optInChoice,
  shortcutModePreference,
  takeOptInLink,
} from "@tellfix/core";
import type {
  EmailCaptureMode,
  ReportField,
  TriggerMode,
  WidgetAccess,
  WidgetCopyOverrides,
  WidgetFormField,
  WidgetLauncherStyle,
  WidgetLocaleSetting,
  WidgetTargeting,
  WidgetTheme,
} from "@tellfix/shared";
import type { FixedReports, Tellfix } from "@tellfix/core";
import { useTellfix } from "@tellfix/react";
import { EN_MESSAGES } from "./lib/i18n/en.ts";
import { WidgetI18nContext } from "./lib/i18n/context.ts";
import { launcherMessages } from "./lib/i18n/launcher-messages.ts";
import { Launcher } from "./components/Launcher.tsx";
import { LiveAnnouncerProvider } from "./components/LiveAnnouncer.tsx";
import { ErrorStatusPopover, LoadingStatusPopover, WidgetErrorBoundary } from "./components/StatusPopover.tsx";
import { applyBrandTokens } from "./lib/branding.ts";
import { LoaderHandoffContext } from "./lib/host-context.ts";
import { loadCorner, saveCorner } from "./lib/launcher-corner.ts";
import { launcherCss } from "./lib/launcher-css.ts";
import { preloadable } from "./lib/preload.ts";
import type { Position } from "./lib/position.ts";
import { OPEN_ATTRIBUTE, TELLFIX_HOST_ID } from "./lib/shadow-host.ts";
import { SHORTCUTS_OFF, ShortcutModeContext } from "./lib/shortcut-mode.ts";
import {
  getTargetingEnvironment,
  serverTargetingEnvironment,
  subscribeTargetingEnvironment,
} from "./lib/targeting-observer.ts";
import { useShadowHost } from "./lib/use-shadow-host.ts";
import { returnFocus } from "./lib/vanilla-status.ts";
import { widgetStore } from "./lib/widget-store.ts";
import type { WidgetComponents } from "./slots.ts";
import { useTellfixWidget } from "./use-tellfix-widget.ts";

// Keep the heavy screens and stylesheet out of the idle launcher bundle.
const ui = preloadable(() => import("./widget-ui.tsx"));
let WidgetUi = lazy(ui.load);

/** `lazy` keeps a failure for good, so the next attempt, or the next widget
 *  to mount, needs one that hasn't failed. */
function resetWidgetUi() {
  ui.reset();
  WidgetUi = lazy(ui.load);
}

export interface TellfixWidgetProps {
  /** `floating` renders our launcher button; `manual` waits for
   *  `useTellfixWidget().open()` or a host trigger. */
  trigger?: TriggerMode;
  /** Which corner the launcher and panels sit in. */
  position?: Position;
  /** `dark` (default), `light`, or `system` to follow the visitor's OS. */
  theme?: WidgetTheme;
  /** Offer "Suggest a feature" in the chooser (default `true`). A host's own
   *  `start("feature")` opens the form either way. */
  featureRequests?: boolean;
  /** Mark comments left on the page for coding agents (default `true`):
   *  `tellfix issue list --for-agent` and MCP `list_issues` with
   *  `for_agent` list them. Visitors aren't asked. */
  commentsForAgent?: boolean;
  /** Keep our launcher hidden until this user opts in (default `false`):
   *  `optInChoice(optInScope).enable()` from `@tellfix/core`, or a
   *  `?tellfix=on` link. The choice is remembered on this site. `open()` and
   *  `start()` work either way. */
  optIn?: boolean;
  /** With `optIn`, whether `?tellfix=on` / `?tellfix=off` in the page address
   *  opts the user in or out (default `true`). */
  optInLink?: boolean;
  /** Names the remembered choices (opt-in and keyboard shortcut mode), so two
   *  projects on one site keep their own. `mount()`, the script tag and
   *  `@tellfix/web` pass the project key. It also names the draft kept for
   *  this tab, so a reload doesn't lose what the user was typing. */
  optInScope?: string;
  /** Let the end user move the launcher to another corner, by dragging it or
   *  from the chooser (default `true`). Where they put it is remembered on this site, over `position`; `false`
   *  keeps it at `position`. */
  draggable?: boolean;
  /** Keyboard shortcuts: Alt+Shift+F, S and R on the page to open the widget
   *  or start a capture, and the markup step's single keys (default `true`).
   *  The user can turn them off or onto Alt; `false` turns them all off,
   *  whatever the user picked. */
  shortcuts?: boolean;
  /** Your own component for any step, e.g. `{ Composer: MyComposer }`; the
   *  rest stay ours. Typed against the props of the screens exported from
   *  `@tellfix/widget/ui`. */
  components?: WidgetComponents;
  /** A line under each panel's title, such as "Reporting to Acme staging". */
  caption?: string;
  /** Override the project's reporter email capture mode (`"off" | "optional" | "required"`). */
  emailCapture?: EmailCaptureMode;
  /** Override whether to show the optional guest name field. */
  nameCapture?: boolean;
  /** Override the project's widget locale (`"auto"` or a built-in locale like `"fr"`). */
  locale?: string;
}

/**
 * Tellfix's own capture UI, for a React tree that has a `<TellfixProvider>`
 * above it. Renders into a shadow root appended to `<body>` rather than where
 * it sits in the tree: the host's styles cannot reach it there, and no
 * ancestor's `overflow` or `transform` can trap its fixed-position panels.
 */
export function TellfixWidget({
  trigger = "floating",
  position = "bottom-right",
  theme = "dark",
  featureRequests = true,
  commentsForAgent = true,
  optIn = false,
  optInLink = true,
  optInScope,
  draggable = true,
  shortcuts = true,
  components,
  caption,
  emailCapture,
  nameCapture,
  locale,
}: TellfixWidgetProps) {
  const tellfix = useTellfix();
  const handoff = useContext(LoaderHandoffContext);
  const host = useShadowHost(theme, { given: handoff?.host, id: TELLFIX_HOST_ID });

  // Opt-in: the launcher waits for the user's remembered choice. Off on the
  // server, so a server render never shows it.
  const choice = handoff?.optIn ?? optInChoice(optInScope);
  const enabled = useSyncExternalStore(choice.subscribe, choice.isEnabled, optedOutOnServer);
  useEffect(() => {
    if (optIn && optInLink) takeOptInLink(choice);
  }, [optIn, optInLink, choice]);
  // Opting out closes the widget. Only the change does: an `open()` made
  // while opted out, from the host's own menu, stays open.
  useEffect(() => {
    if (!optIn || !tellfix) return;
    let was = choice.isEnabled();
    return choice.subscribe(() => {
      const now = choice.isEnabled();
      if (was && !now) widgetStore(tellfix).close();
      was = now;
    });
  }, [optIn, choice, tellfix]);
  const access = useAccess(tellfix, handoff?.access);
  const hasTargeting = access.targeting != null;
  const subscribeEnv = useCallback(
    (listener: () => void) => (hasTargeting ? subscribeTargetingEnvironment(listener) : noopUnsubscribe),
    [hasTargeting],
  );
  const env = useSyncExternalStore(subscribeEnv, getTargetingEnvironment, serverTargetingEnvironment);
  const subscribeFields = useCallback(
    (listener: () => void) =>
      hasTargeting ? (tellfix?.subscribeFields?.(listener) ?? noopUnsubscribe) : noopUnsubscribe,
    [tellfix, hasTargeting],
  );
  const getFields = useCallback(() => tellfix?.getFields?.(), [tellfix]);
  const fields = useSyncExternalStore<ReportField[] | undefined>(subscribeFields, getFields, emptyFieldsOnServer);
  const targetingMatched = evaluateWidgetTargeting(access.targeting, {
    pathname: env.pathname,
    device: env.device,
    fields,
  }).matched;
  const launcher = trigger === "floating" && (!optIn || enabled) && targetingMatched;
  // Off from the host or from the user is off: the host's turns every
  // shortcut off, whatever the user picked.
  const shortcutMode = shortcuts ? (handoff?.shortcuts ?? shortcutModePreference(optInScope)) : SHORTCUTS_OFF;

  // Our floating launcher renders directly from this wrapper with minimal
  // CSS, so `widget-ui.tsx` (all seven screens and the full stylesheet) is
  // fetched on hover, focus or first open, and kept from then
  // on (its draft and state outlive a close). A host's own launcher is
  // promised the widget's stylesheet (its reset and utility classes), which
  // only the UI brings, so with one the UI loads straight away as before.
  const { isOpen, open, close } = useTellfixWidget();
  useEffect(() => {
    if (!host) return;
    host.element.toggleAttribute(OPEN_ATTRIBUTE, isOpen);
    return () => host.element.removeAttribute(OPEN_ATTRIBUTE);
  }, [host, isOpen]);
  const ownLauncher = launcher && !!components?.Launcher;
  const [wanted, setWanted] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [retried, setRetried] = useState(false);
  const [LazyWidgetUi, setLazyWidgetUi] = useState(() => WidgetUi);
  const [moved, setMoved] = useState<Position | null>(loadCorner);
  const movable = draggable && launcher;
  const corner = movable ? (moved ?? position) : position;
  const moveLauncher = useCallback(
    (to: Position) => {
      const next = to === position ? null : to;
      setMoved(next);
      saveCorner(next);
    },
    [position],
  );

  useEffect(() => {
    if (host) applyBrandTokens(host.container, access.widgetColor);
  }, [host, access.widgetColor]);
  // The launcher and the popovers beside it are drawn before the UI, which
  // carries every language's catalog, has loaded: they get just their own words.
  const uiLocale = locale ?? access.widgetLocale;
  const launcherWords = useMemo(
    () => ({ ...EN_MESSAGES, ...launcherMessages(uiLocale, access.widgetCopy) }),
    [uiLocale, access.widgetCopy],
  );
  // "Fixed since you reported it", asked once per instance, and only on a
  // page view that gets the widget, for a user who hasn't opted out. The UI
  // dismisses it once it is on screen, so the next page doesn't repeat it.
  // `widget.js` may have asked already, and hands over what it heard.
  const tells = !optIn || enabled;
  // On this page, for this user: what the page shows or hears unasked.
  const offered = tells && targetingMatched;
  const [fixed, setFixed] = useState<FixedReports | null>(handoff?.fixed ?? null);
  const asked = handoff?.fixed !== undefined;
  useEffect(() => {
    if (!tellfix || !access.show || !tells || asked) return;
    let live = true;
    void tellfix.fixedReports().then((found) => {
      if (live && found) setFixed(found);
    });
    return () => {
      live = false;
    };
  }, [tellfix, access.show, tells, asked]);
  // The replay buffer (the host's `replayBuffer`) records the page only for a
  // visitor who can report with it: once the access check has said so, and
  // the user has opted in where the widget asks.
  const keepsReplay = access.show && !access.pending && tells;
  useEffect(() => (keepsReplay ? tellfix?.startReplay?.() : undefined), [tellfix, keepsReplay]);
  const clearFixed = useCallback(() => setFixed(null), []);
  const notice = offered ? fixed : null;
  // A fresh open clears a prior error dismissal so the next click retries.
  if (dismissed && isOpen) setDismissed(false);
  // The notice is drawn by the UI, so a fixed report loads it too.
  if (!wanted && !dismissed && (isOpen || ownLauncher || notice)) setWanted(true);

  const loadFailed = useCallback(() => {
    resetWidgetUi();
    setFailed(true);
  }, []);
  const startOver = useCallback(() => {
    setFailed(false);
    setLazyWidgetUi(() => WidgetUi);
    setAttempt((n) => n + 1);
  }, []);
  const retryLoad = useCallback(() => {
    setRetried(true);
    startOver();
  }, [startOver]);
  // The error answers someone who opened the widget. Closed (dismissed, by
  // the host, by opting out), or never opened (the UI was loading for a
  // notice), it goes back to idle, and the next open tries again.
  if (failed && !isOpen) {
    setDismissed(true);
    setWanted(false);
    startOver();
  }

  // Each of those steps draws the launcher anew. Someone on the keyboard
  // stays on it, unless focus has moved on by then.
  const container = host?.container;
  const focused = useRef<Element | null>(null);
  useEffect(() => {
    if (!container) return;
    const onFocusIn = (e: FocusEvent) => {
      focused.current = e.target as Element;
    };
    const onFocusOut = (e: FocusEvent) => {
      // Left by the user, or taken off the page by us? Known once it is done.
      const el = e.target as Element;
      queueMicrotask(() => {
        if (focused.current === el && el.isConnected) focused.current = null;
      });
    };
    container.addEventListener("focusin", onFocusIn);
    container.addEventListener("focusout", onFocusOut);
    return () => {
      container.removeEventListener("focusin", onFocusIn);
      container.removeEventListener("focusout", onFocusOut);
    };
  }, [container]);
  useEffect(() => {
    if (!container || !focused.current || focused.current.isConnected) return;
    focused.current = null;
    const at = document.activeElement;
    if (at && at !== document.body) return;
    returnFocus(container, null);
  }, [container, wanted, failed, attempt]);

  // Before WidgetUi loads, Alt+Shift+F, S and R are heard here, so the first
  // press opens or starts the widget; once it is wanted, App's own listener
  // takes over. Only for a user who can see the widget (opted in, where it
  // asks, and matching targeting rules) and in a mode that has shortcuts.
  useEffect(() => {
    if (wanted || !tellfix || !access.show || !offered) return;
    const store = widgetStore(tellfix);
    const onKeyDown = (e: KeyboardEvent) => {
      const action = captureShortcut(e, shortcutMode.get());
      if (!action || (action === "record" && !canSessionRecord())) return;
      e.preventDefault();
      if (action === "open") store.open();
      else store.start(action);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcutMode, wanted, tellfix, access.show, offered]);

  if (!tellfix || !host || !access.show) return null;

  const idleLauncher =
    launcher && !ownLauncher ? (
      <>
        <style>{launcherCss}</style>
        <Launcher
          position={corner}
          onClick={open}
          onMove={movable ? moveLauncher : undefined}
          launcherStyle={access.widgetLauncherStyle}
          launcherLabel={access.widgetLauncherLabel}
          onIntent={ui.preload}
        />
      </>
    ) : null;

  const loadingFallback = ownLauncher ? null : (
    <>
      <style>{launcherCss}</style>
      {launcher && (
        <Launcher
          position={corner}
          onClick={open}
          onMove={movable ? moveLauncher : undefined}
          launcherStyle={access.widgetLauncherStyle}
          launcherLabel={access.widgetLauncherLabel}
          onIntent={ui.preload}
          busy={isOpen}
        />
      )}
      {isOpen && <LoadingStatusPopover position={corner} aboveLauncher={launcher} />}
    </>
  );

  const errorFallback = (
    <>
      <style>{launcherCss}</style>
      {launcher && !ownLauncher && (
        <Launcher
          position={corner}
          onClick={retryLoad}
          onMove={movable ? moveLauncher : undefined}
          launcherStyle={access.widgetLauncherStyle}
          launcherLabel={access.widgetLauncherLabel}
        />
      )}
      {isOpen && (
        <ErrorStatusPopover
          position={corner}
          aboveLauncher={launcher && !ownLauncher}
          onRetry={retried ? undefined : retryLoad}
          onDismiss={close}
        />
      )}
    </>
  );

  if (!wanted && !idleLauncher) return null;

  return createPortal(
    <LiveAnnouncerProvider>
      <WidgetI18nContext value={launcherWords}>
        {!wanted ? (
          idleLauncher
        ) : (
          <WidgetErrorBoundary key={attempt} fallback={errorFallback} onError={loadFailed}>
            {/* a host's own launcher waits for the stylesheet, as it always has */}
            <Suspense fallback={loadingFallback}>
              <ShortcutModeContext value={shortcutMode}>
                <LazyWidgetUi
                  tellfix={tellfix}
                  hostEl={host.element}
                  // the UI draws our launcher only for `floating`
                  trigger={launcher ? "floating" : "manual"}
                  position={position}
                  featureRequests={featureRequests}
                  commentsForAgent={commentsForAgent}
                  draggable={draggable}
                  pageShortcuts={offered}
                  components={components}
                  caption={caption}
                  emailCapture={emailCapture ?? access.emailCapture ?? "off"}
                  nameCapture={nameCapture ?? access.nameCapture ?? false}
                  formFields={access.formFields}
                  widgetBrand={access.pending ? "" : access.widgetBrand}
                  locale={uiLocale}
                  copy={access.widgetCopy}
                  widgetLauncherStyle={access.widgetLauncherStyle}
                  widgetLauncherLabel={access.widgetLauncherLabel}
                  widgetLogoUrl={access.widgetLogoUrl}
                  accessPending={access.pending}
                  reviewerEmail={access.reviewerEmail}
                  reviewerName={access.reviewerName}
                  fixed={notice}
                  onFixedClose={clearFixed}
                  draftScope={optInScope ?? "default"}
                />
              </ShortcutModeContext>
            </Suspense>
          </WidgetErrorBoundary>
        )}
      </WidgetI18nContext>
    </LiveAnnouncerProvider>,
    host.container,
  );
}

/** Whether this page view gets the widget, and what the project's access
 *  check says about email capture, visual branding, and any verified review link. */
function useAccess(
  tellfix: Tellfix | null,
  initial?: WidgetAccess,
): {
  show: boolean;
  pending?: boolean;
  emailCapture?: EmailCaptureMode;
  nameCapture?: boolean;
  formFields?: WidgetFormField[];
  widgetBrand?: string;
  widgetLocale?: WidgetLocaleSetting;
  widgetCopy?: WidgetCopyOverrides;
  widgetColor?: string;
  widgetLauncherStyle?: WidgetLauncherStyle;
  widgetLauncherLabel?: string;
  widgetLogoUrl?: string;
  reviewerEmail?: string;
  reviewerName?: string;
  targeting?: WidgetTargeting;
} {
  const [answer, setAnswer] = useState<{
    for: Tellfix;
    show: boolean;
    emailCapture?: EmailCaptureMode;
    nameCapture?: boolean;
    formFields?: WidgetFormField[];
    widgetBrand?: string;
    widgetLocale?: WidgetLocaleSetting;
    widgetCopy?: WidgetCopyOverrides;
    widgetColor?: string;
    widgetLauncherStyle?: WidgetLauncherStyle;
    widgetLauncherLabel?: string;
    widgetLogoUrl?: string;
    reviewerEmail?: string;
    reviewerName?: string;
    targeting?: WidgetTargeting;
  } | null>(() =>
    tellfix && initial
      ? {
          for: tellfix,
          show: initial.show,
          emailCapture: initial.emailCapture,
          nameCapture: initial.nameCapture,
          formFields: initial.formFields,
          widgetBrand: initial.widgetBrand,
          widgetLocale: initial.widgetLocale,
          widgetCopy: initial.widgetCopy,
          widgetColor: initial.widgetColor,
          widgetLauncherStyle: initial.widgetLauncherStyle,
          widgetLauncherLabel: initial.widgetLauncherLabel,
          widgetLogoUrl: initial.widgetLogoUrl,
          reviewerEmail: initial.reviewer?.email,
          reviewerName: initial.reviewer?.name,
          targeting: initial.targeting,
        }
      : null,
  );
  useEffect(() => {
    if (!tellfix) return;
    let current = true;
    void tellfix
      .access()
      .then(
        ({
          show,
          emailCapture,
          nameCapture,
          formFields,
          widgetBrand,
          widgetLocale,
          widgetCopy,
          widgetColor,
          widgetLauncherStyle,
          widgetLauncherLabel,
          widgetLogoUrl,
          reviewer,
          targeting,
        }) => {
          if (current) {
            setAnswer({
              for: tellfix,
              show,
              emailCapture,
              nameCapture,
              formFields,
              widgetBrand,
              widgetLocale,
              widgetCopy,
              widgetColor,
              widgetLauncherStyle,
              widgetLauncherLabel,
              widgetLogoUrl,
              reviewerEmail: reviewer?.email,
              reviewerName: reviewer?.name,
              targeting,
            });
          }
        },
      );
    return () => {
      current = false;
    };
  }, [tellfix]);
  if (!tellfix) return { show: false };
  if (answer?.for === tellfix) {
    return {
      show: answer.show,
      emailCapture: answer.emailCapture,
      nameCapture: answer.nameCapture,
      formFields: answer.formFields,
      widgetBrand: answer.widgetBrand,
      widgetLocale: answer.widgetLocale,
      widgetCopy: answer.widgetCopy,
      widgetColor: answer.widgetColor,
      widgetLauncherStyle: answer.widgetLauncherStyle,
      widgetLauncherLabel: answer.widgetLauncherLabel,
      widgetLogoUrl: answer.widgetLogoUrl,
      reviewerEmail: answer.reviewerEmail,
      reviewerName: answer.reviewerName,
      targeting: answer.targeting,
    };
  }
  return { show: !tellfix.holdForAccess(), pending: true };
}

const optedOutOnServer = () => false;
const noopUnsubscribe = () => {};
const emptyFieldsOnServer = (): ReportField[] | undefined => undefined;
