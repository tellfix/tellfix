import type { WidgetHandle } from "@tellfix/widget";

/** The widget the last `init()` put on this page. A page holds one. */
let current: WidgetHandle | null = null;

export const onPage = {
  get: (): WidgetHandle | null => current,
  set(handle: WidgetHandle): void {
    current = handle;
  },
  /** Forget `handle`, unless another widget has taken the page since. */
  release(handle: WidgetHandle): void {
    if (current === handle) current = null;
  },
};

/** The page's widget, looked up at call time, for the framework entries'
 *  `useTellfix()` and `injectTellfix()`: whichever widget `init()` put on
 *  the page last. Before there is one, and on the server, they do nothing. */
export const pageControls: Omit<WidgetHandle, "destroy"> = {
  open: () => current?.open(),
  start: (mode) => current?.start(mode),
  close: () => current?.close(),
  identify: (identity) => current?.identify(identity),
  setFields: (fields) => current?.setFields(fields),
  enable: () => current?.enable(),
  disable: () => current?.disable(),
  isEnabled: () => current?.isEnabled() ?? false,
  setSentry: (source) => current?.setSentry(source),
};
