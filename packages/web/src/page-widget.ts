import type { StartMode } from "@tellfix/widget";

/** Whether the page's widget is open, and the calls that open and close it;
 *  whether the user has opted in, and the calls that change that. */
export interface WidgetControls {
  isOpen: boolean;
  /** Show the chooser. */
  open(): void;
  /** Go straight into a screenshot, a recording or a feature request. */
  start(mode: StartMode): void;
  close(): void;
  /** Whether this user has opted in. With `<Tellfix optIn />` our button
   *  shows only then. */
  enabled: boolean;
  /** Opt this user in, and remember it on this site. */
  enable(): void;
  /** Opt this user out, and remember it: with `optIn`, our button hides and
   *  an open widget closes. */
  disable(): void;
}

/** Before any `<Tellfix />` has mounted, and on the server: never open, and
 *  nothing to do. */
const NO_WIDGET: WidgetControls = {
  isOpen: false,
  open: () => {},
  start: () => {},
  close: () => {},
  enabled: false,
  enable: () => {},
  disable: () => {},
};

let current = NO_WIDGET;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

// The widget `<Tellfix />` put on this page, for `useTellfix()` to reach from
// anywhere: a button in a tree that `<Tellfix />` does not wrap, as when it
// sits beside `{children}` in a Next.js layout. One per page, like the script
// tag's `window.Tellfix`; the engine below it stays one instance per provider.
export const pageWidget = {
  isOpen: (): boolean => current.isOpen,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  // Looked up at call time, so a caller can keep these across renders: they
  // reach whichever widget owns the page when they run.
  open: (): void => current.open(),
  start: (mode: StartMode): void => current.start(mode),
  close: (): void => current.close(),
  isEnabled: (): boolean => current.enabled,
  enable: (): void => current.enable(),
  disable: (): void => current.disable(),
  /** Make `controls` the page's widget. Returns how to give the page back,
   *  which does nothing once another widget has claimed it. */
  claim(controls: WidgetControls): () => void {
    current = controls;
    notify();
    return () => {
      if (current !== controls) return;
      current = NO_WIDGET;
      notify();
    };
  },
};
