import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { optInChoice, takeOptInLink } from "@tellfix/core";
import type { TriggerMode, WidgetTheme } from "@tellfix/shared";
import type { Tellfix } from "@tellfix/core";
import { useTellfix } from "@tellfix/react";
import { Launcher } from "./components/Launcher.tsx";
import { ShadowHostContext } from "./lib/host-context.ts";
import { loadCorner, saveCorner } from "./lib/launcher-corner.ts";
import { launcherCss } from "./lib/launcher-css.ts";
import type { Position } from "./lib/position.ts";
import { TELLFIX_HOST_ID } from "./lib/shadow-host.ts";
import { useShadowHost } from "./lib/use-shadow-host.ts";
import { widgetStore } from "./lib/widget-store.ts";
import type { WidgetComponents } from "./slots.ts";
import { useTellfixWidget } from "./use-tellfix-widget.ts";

// The screens and their stylesheet are most of the widget's weight, and most
// page views never open it. A bundler host gets them as a split chunk loaded
// only when the visitor opens the widget; the floating launcher renders from
// this wrapper with minimal CSS until then.
const WidgetUi = lazy(() => import("./widget-ui.tsx"));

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
  /** Names the remembered choice, so two projects on one site keep their own.
   *  `mount()`, the script tag and `@tellfix/web` pass the project key. */
  optInScope?: string;
  /** Let the end user drag the launcher to another corner (default `true`).
   *  Where they drop it is remembered on this site, over `position`; `false`
   *  keeps it at `position`. */
  draggable?: boolean;
  /** Your own component for any step, e.g. `{ Composer: MyComposer }`; the
   *  rest stay ours. Typed against the props of the screens exported from
   *  `@tellfix/widget/ui`. */
  components?: WidgetComponents;
  /** A line under each panel's title, such as "Reporting to Acme staging". */
  caption?: string;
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
  components,
  caption,
}: TellfixWidgetProps) {
  const tellfix = useTellfix();
  const givenHost = useContext(ShadowHostContext);
  const host = useShadowHost(theme, { given: givenHost, id: TELLFIX_HOST_ID });

  // Opt-in: the launcher waits for the user's remembered choice. Off on the
  // server, so a server render never shows it.
  const choice = optInChoice(optInScope);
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
  const launcher = trigger === "floating" && (!optIn || enabled);

  // The floating launcher renders directly from this wrapper with minimal CSS,
  // so `widget-ui.tsx` (all seven screens and the full stylesheet) is only
  // fetched when the visitor first opens the widget, and kept from then on
  // (its draft and state outlive a close).
  const { isOpen, open } = useTellfixWidget();
  const [wanted, setWanted] = useState(false);
  if (!wanted && isOpen) setWanted(true);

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

  const shown = useShown(tellfix);

  if (!tellfix || !host || !shown) return null;

  const LauncherButton = components?.Launcher ?? Launcher;
  const idleLauncher = launcher ? (
    <>
      <style>{launcherCss}</style>
      <LauncherButton
        position={corner}
        onClick={open}
        onMove={movable ? moveLauncher : undefined}
      />
    </>
  ) : null;

  if (!wanted) {
    if (!idleLauncher) return null;
    return createPortal(idleLauncher, host.container);
  }

  return createPortal(
    <Suspense fallback={idleLauncher}>
      <WidgetUi
        tellfix={tellfix}
        hostEl={host.element}
        // the UI draws our launcher only for `floating`
        trigger={launcher ? "floating" : "manual"}
        position={position}
        featureRequests={featureRequests}
        commentsForAgent={commentsForAgent}
        draggable={draggable}
        components={components}
        caption={caption}
      />
    </Suspense>,
    host.container,
  );
}

/** Whether this page view gets the widget at all. A project can be for
 *  review-link visitors only, which only the transport's access check knows.
 *  Until it answers, the widget shows, as it did before review links, unless
 *  the transport says to hold it back (a project that hid it last time, so a
 *  link-only site's launcher doesn't flash up and vanish on every page). The
 *  transport answers yes when it can't find out. */
function useShown(tellfix: Tellfix | null): boolean {
  const [answer, setAnswer] = useState<{ for: Tellfix; show: boolean } | null>(null);
  useEffect(() => {
    if (!tellfix) return;
    let current = true;
    void tellfix.access().then(({ show }) => {
      if (current) setAnswer({ for: tellfix, show });
    });
    return () => {
      current = false;
    };
  }, [tellfix]);
  if (!tellfix) return false;
  if (answer?.for === tellfix) return answer.show;
  return !tellfix.holdForAccess();
}

const optedOutOnServer = () => false;
