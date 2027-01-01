import type { PageComment, Tellfix } from "@tellfix/core";
import { formatMessage, type WidgetMessages } from "./i18n/types.ts";

/** A comment the user left on the page in this session, pinned to what it
 *  is about. */
/** What a visitor sees of what they picked: its words, from the name core
 *  gives it (`button "Save"`), without the tag, which means nothing to them.
 *  Null when it has no words; the outline shows what it is. The full name
 *  still goes in the report, for whoever fixes it. */
export function visibleName(element: string | undefined, words: Pick<WidgetMessages, "commentOn">): string | null {
  const said = element?.match(/"(.*)"$/)?.[1];
  return said ? formatMessage(words.commentOn, { name: said }) : null;
}

export interface CommentPin {
  /** The report it was sent as. */
  id: string;
  text: string;
  comment: PageComment;
  /** The element it was left on, while that is still in the page. */
  element: Element | null;
  /** Its CSS path, to find it again once the page has re-rendered it. */
  selector?: string;
  /** The page it was left on: `pageOf()` then. */
  page: string;
}

/** The page a pin belongs to: its address without the query or hash, so a
 *  pin stays on a page whose filters or tab changed. */
export const pageOf = (loc: Pick<Location, "origin" | "pathname"> = location): string => loc.origin + loc.pathname;

/** The element a pin points at now: the one it was left on while that is
 *  still in the page, else whatever its CSS path finds. */
export function pinElement(pin: Pick<CommentPin, "element" | "selector">): Element | null {
  if (pin.element?.isConnected) return pin.element;
  if (!pin.selector) return null;
  try {
    return document.querySelector(pin.selector);
  } catch {
    return null;
  }
}

/** The pins of one widget, oldest first. Kept in memory only: what a user
 *  typed, and the page text they quoted, is never written to the host's
 *  storage, so a reload takes the pins away. */
interface PinStore {
  list(): readonly CommentPin[];
  subscribe(listener: () => void): () => void;
  add(pin: CommentPin): void;
  remove(id: string): void;
}

export function createPinStore(): PinStore {
  let pins: readonly CommentPin[] = [];
  const listeners = new Set<() => void>();
  const set = (next: readonly CommentPin[]) => {
    pins = next;
    for (const listener of listeners) listener();
  };
  return {
    list: () => pins,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    add: (pin) => set([...pins.filter((p) => p.id !== pin.id), pin]),
    remove: (id) => set(pins.filter((p) => p.id !== id)),
  };
}

// One store per instance, like the widget store, so the pins outlive the UI
// being remounted. Keyed weakly: they go away with the instance.
const stores = new WeakMap<Tellfix, PinStore>();

/** The pins for an instance, created on first use. */
export function pinStore(tellfix: Tellfix): PinStore {
  let store = stores.get(tellfix);
  if (!store) {
    store = createPinStore();
    stores.set(tellfix, store);
  }
  return store;
}
