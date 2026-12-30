import { afterEach, describe, expect, it, vi } from "vitest";

import { getTargetingEnvironment, subscribeTargetingEnvironment } from "./targeting-observer.ts";

const { pushState, replaceState } = window.history;

afterEach(() => {
  window.history.pushState = pushState;
  window.history.replaceState = replaceState;
  window.history.replaceState({}, "", "/");
});

describe("subscribeTargetingEnvironment", () => {
  it("puts the page's own history methods back", () => {
    const stop = subscribeTargetingEnvironment(() => {});
    expect(window.history.pushState).not.toBe(pushState);
    stop();
    expect(window.history.pushState).toBe(pushState);
    expect(window.history.replaceState).toBe(replaceState);
  });

  it("leaves a wrapper the page put on after ours in place", async () => {
    const heard = vi.fn();
    const stop = subscribeTargetingEnvironment(heard);
    const ours = window.history.pushState;
    const routes: unknown[] = [];
    const router: History["pushState"] = function (this: History, ...args) {
      routes.push(args[2]);
      ours.apply(this, args);
    };
    window.history.pushState = router;
    stop();

    expect(window.history.pushState).toBe(router);
    window.history.pushState({}, "", "/app");
    await Promise.resolve();
    expect(routes).toEqual(["/app"]);
    expect(window.location.pathname).toBe("/app");
    expect(heard).not.toHaveBeenCalled();
  });

  it("still tells of a change something read before its event", async () => {
    const heard = vi.fn();
    const stop = subscribeTargetingEnvironment(heard);
    window.history.pushState({}, "", "/checkout");
    expect(getTargetingEnvironment().pathname).toBe("/checkout");
    await Promise.resolve();
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });
});
