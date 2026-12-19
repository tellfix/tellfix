import { afterEach, describe, expect, it, vi } from "vitest";
import { OPT_IN_CHANGE_EVENT, optInChoice, takeOptInLink } from "./opt-in.ts";

// Choices are kept per scope for the module's life, so each test takes a
// scope of its own.
let n = 0;
const scope = () => `test-${++n}`;
const key = (s: string) => `tellfix:opt-in:${s}`;

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("optInChoice", () => {
  it("starts opted out", () => {
    expect(optInChoice(scope()).isEnabled()).toBe(false);
  });

  it("reads a choice an earlier page load stored", () => {
    const s = scope();
    localStorage.setItem(key(s), "on");
    expect(optInChoice(s).isEnabled()).toBe(true);
  });

  it("remembers enable() and disable() under a key per scope", () => {
    const a = scope();
    const b = scope();
    optInChoice(a).enable();
    expect(localStorage.getItem(key(a))).toBe("on");
    expect(optInChoice(a).isEnabled()).toBe(true);
    expect(optInChoice(b).isEnabled()).toBe(false);
    optInChoice(a).disable();
    expect(localStorage.getItem(key(a))).toBe("off");
    expect(optInChoice(a).isEnabled()).toBe(false);
  });

  it("is one value per scope, whoever asks for it", () => {
    const s = scope();
    expect(optInChoice(s)).toBe(optInChoice(s));
  });

  it("tells subscribers and the page when it changes, and only then", () => {
    const choice = optInChoice(scope());
    const listener = vi.fn();
    const events: unknown[] = [];
    const onEvent = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener(OPT_IN_CHANGE_EVENT, onEvent);
    const stop = choice.subscribe(listener);
    try {
      choice.enable();
      choice.enable();
      choice.disable();
      expect(listener).toHaveBeenCalledTimes(2);
      expect(events).toEqual([{ enabled: true }, { enabled: false }]);
      stop();
      choice.enable();
      expect(listener).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener(OPT_IN_CHANGE_EVENT, onEvent);
    }
  });

  it("follows a change made in another tab", () => {
    const s = scope();
    const choice = optInChoice(s);
    const listener = vi.fn();
    choice.subscribe(listener);
    // another tab writes storage; this one only hears the storage event
    localStorage.setItem(key(s), "on");
    window.dispatchEvent(new StorageEvent("storage", { key: key(s), newValue: "on" }));
    expect(choice.isEnabled()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    // another scope's key is not ours
    window.dispatchEvent(new StorageEvent("storage", { key: key(scope()), newValue: "off" }));
    expect(listener).toHaveBeenCalledTimes(1);
    // the other tab cleared storage
    localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(choice.isEnabled()).toBe(false);
  });

  it("keeps the choice in memory when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    try {
      const choice = optInChoice(scope());
      expect(choice.isEnabled()).toBe(false);
      expect(() => choice.enable()).not.toThrow();
      expect(choice.isEnabled()).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("keeps the choice in memory when localStorage itself can't be reached", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    try {
      const choice = optInChoice(scope());
      expect(() => choice.enable()).not.toThrow();
      expect(choice.isEnabled()).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("takeOptInLink", () => {
  it("opts in from ?tellfix=on and takes the parameter out of the address", () => {
    window.history.replaceState({ router: 1 }, "", "/app?tab=2&tellfix=on#top");
    const choice = optInChoice(scope());
    takeOptInLink(choice);
    expect(choice.isEnabled()).toBe(true);
    expect(`${location.pathname}${location.search}${location.hash}`).toBe("/app?tab=2#top");
    // the router's state survives
    expect(window.history.state).toEqual({ router: 1 });
  });

  it("opts out from ?tellfix=off", () => {
    const choice = optInChoice(scope());
    choice.enable();
    window.history.replaceState(null, "", "/?tellfix=off");
    takeOptInLink(choice);
    expect(choice.isEnabled()).toBe(false);
    expect(location.search).toBe("");
  });

  it("leaves any other value, and the address, alone", () => {
    window.history.replaceState(null, "", "/?tellfix=maybe");
    const choice = optInChoice(scope());
    takeOptInLink(choice);
    expect(choice.isEnabled()).toBe(false);
    expect(location.search).toBe("?tellfix=maybe");
  });
});
