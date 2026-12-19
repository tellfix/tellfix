// Opt-in reporting: whether this user has turned the report button on.
//
// A host that wants the button only for beta testers, staff or users who
// chose to help keeps it hidden until they opt in. The choice is remembered
// per origin (as localStorage is) and per scope, which the widget sets to the
// project key, so two Tellfix projects on one site don't share it.
//
// Here and not in the widget: `@tellfix/web`'s init() answers `isEnabled()`
// before the widget's code has arrived, and must not load React to do it.

/** Fired on `window` when the choice changes, in this tab or another:
 *  `detail: { enabled }`. For a host's own "Help improve this app" toggle. */
export const OPT_IN_CHANGE_EVENT = "tellfix:enabled-change";

/** The page parameter that opts a user in or out from a link:
 *  `?tellfix=on`, `?tellfix=off`. */
export const OPT_IN_PARAM = "tellfix";

const KEY_PREFIX = "tellfix:opt-in:";

/** One user's remembered choice for one scope. */
export interface OptInChoice {
  isEnabled(): boolean;
  /** Opt in, and remember it. */
  enable(): void;
  /** Opt out, and remember it. */
  disable(): void;
  /** Called after every change, in this tab or another. */
  subscribe(listener: () => void): () => void;
}

/** For a server render: never opted in, and nothing to remember. */
const SERVER_CHOICE: OptInChoice = {
  isEnabled: () => false,
  enable: () => {},
  disable: () => {},
  subscribe: () => () => {},
};

// One per scope, so the widget, a handle and a host toggle all read and
// change the same value.
const choices = new Map<string, OptInChoice>();

/** The remembered choice for `scope` (the widget uses the project key),
 *  created on first use. Storage that throws, as in a sandboxed iframe or with
 *  storage blocked, keeps the choice in memory for the page instead. */
export function optInChoice(scope = "default"): OptInChoice {
  if (typeof window === "undefined") return SERVER_CHOICE;
  let choice = choices.get(scope);
  if (!choice) {
    choice = createChoice(`${KEY_PREFIX}${scope}`);
    choices.set(scope, choice);
  }
  return choice;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    // reading the property itself throws where storage is blocked
    return null;
  }
}

function stored(key: string): boolean | undefined {
  try {
    const value = storage()?.getItem(key);
    return value === "on" ? true : value === "off" ? false : undefined;
  } catch {
    return undefined;
  }
}

function createChoice(key: string): OptInChoice {
  let enabled = stored(key) ?? false;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
    window.dispatchEvent(new CustomEvent(OPT_IN_CHANGE_EVENT, { detail: { enabled } }));
  };
  const set = (next: boolean) => {
    try {
      storage()?.setItem(key, next ? "on" : "off");
    } catch {
      // kept in memory below, for this page
    }
    if (next === enabled) return;
    enabled = next;
    changed();
  };

  // Another tab changed it. `key` is null when that tab cleared storage.
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== key) return;
    const next = stored(key) ?? false;
    if (next === enabled) return;
    enabled = next;
    changed();
  });

  return {
    isEnabled: () => enabled,
    enable: () => set(true),
    disable: () => set(false),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Apply `?tellfix=on` or `?tellfix=off` from the page address to `choice`,
 *  then take the parameter out of the address, so a tester who shares the
 *  page doesn't opt the next person in. Any other value is left alone. */
export function takeOptInLink(choice: OptInChoice): void {
  if (typeof window === "undefined") return;
  let url: URL;
  try {
    url = new URL(window.location.href);
  } catch {
    return;
  }
  const value = url.searchParams.get(OPT_IN_PARAM);
  if (value !== "on" && value !== "off") return;
  if (value === "on") choice.enable();
  else choice.disable();
  url.searchParams.delete(OPT_IN_PARAM);
  try {
    // the router's own state kept, for Next.js and the like
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // a sandboxed frame may refuse; the choice is made either way
  }
}
