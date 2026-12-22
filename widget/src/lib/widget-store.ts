import type { Tellfix } from "@tellfix/core";

/** What a report starts as: a marked-up screenshot, or a recording. */
export type CaptureMode = "screenshot" | "record";

/** Where `start()` lands: a capture, the feature-request form, or comment
 *  mode on the live page. */
export type StartMode = CaptureMode | "feature" | "comment";

/** Whether the widget UI is open, shared between `<TellfixWidget />` and
 *  whoever wants to open it: a host button, `window.Tellfix.open()`. Core
 *  has no idea of "open"; that is a UI matter, so it lives here. */
interface WidgetStore {
  isOpen(): boolean;
  subscribe(listener: () => void): () => void;
  /** Open on the chooser, where the user picks screenshot or recording. */
  open(): void;
  /** Open straight into a screenshot, a recording, a feature request or a
   *  comment on the page,
   *  skipping the chooser. For a host that offers the choices in its own UI. */
  start(mode: StartMode): void;
  /** The mode `start()` asked for, cleared as it is read. The widget reads it
   *  when it opens; null means show the chooser. */
  takeStart(): StartMode | null;
  /** Close the widget. A report the user has put work into (words, a voice
   *  note, marks, a recording) is put away rather than thrown out, and the
   *  next `open()` or `start()` brings it back as it was. */
  close(): void;
}

export function createWidgetStore(): WidgetStore {
  let open = false;
  let requested: StartMode | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const set = (next: boolean) => {
    if (next === open) return;
    open = next;
    notify();
  };
  return {
    isOpen: () => open,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open() {
      // Already open: tell the widget anyway, which starts over from "sent".
      if (open) notify();
      else set(true);
    },
    start(mode) {
      requested = mode;
      // Already open (on the chooser): tell the widget anyway, so it moves on.
      if (open) notify();
      else set(true);
    },
    takeStart() {
      const mode = requested;
      requested = null;
      return mode;
    },
    close: () => {
      requested = null;
      set(false);
    },
  };
}

// One store per instance, so a button deep in the host's tree and the widget
// at its root agree without a second provider. Keyed weakly: the store goes
// away with the instance.
const stores = new WeakMap<Tellfix, WidgetStore>();

/** The store for an instance, created on first use. */
export function widgetStore(tellfix: Tellfix): WidgetStore {
  let store = stores.get(tellfix);
  if (!store) {
    store = createWidgetStore();
    stores.set(tellfix, store);
  }
  return store;
}

/** For a tree with no instance yet: never open, and nothing to do. */
export const NO_WIDGET: WidgetStore = {
  isOpen: () => false,
  subscribe: () => () => {},
  open: () => {},
  start: () => {},
  takeStart: () => null,
  close: () => {},
};
