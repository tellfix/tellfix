import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, AuthRedirectError } from "./api";
import { useConsentLoader, type ConsentLoaderOptions, type ConsentLoaderResult } from "./use-consent-loader";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function Harness<T, Extra extends { kind: string } = never>({
  options,
  onValue,
}: {
  options: ConsentLoaderOptions<T, Extra>;
  onValue: (value: ConsentLoaderResult<T, Extra>) => void;
}) {
  const value = useConsentLoader(options);
  useEffect(() => {
    onValue(value);
  }, [value, onValue]);
  return null;
}

function renderLoader<T, Extra extends { kind: string } = never>(initialOptions: ConsentLoaderOptions<T, Extra>) {
  let latest: ConsentLoaderResult<T, Extra> | undefined;
  const onValue = (value: ConsentLoaderResult<T, Extra>) => {
    latest = value;
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(<Harness options={initialOptions} onValue={onValue} />);
  });
  return {
    get current(): ConsentLoaderResult<T, Extra> {
      if (!latest) throw new Error("Hook has not rendered yet");
      return latest;
    },
    rerender(nextOptions: ConsentLoaderOptions<T, Extra>) {
      act(() => {
        root.render(<Harness options={nextOptions} onValue={onValue} />);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
    },
  };
}

const isNotFound = (err: unknown) => err instanceof ApiError && err.status === 404;

describe("useConsentLoader", () => {
  it("loads data and transitions from loading to ready", async () => {
    const req = deferred<{ teamName: string }>();
    const load = vi.fn(() => req.promise);

    const hook = renderLoader({ load, isGone: isNotFound });
    expect(hook.current.state).toEqual({ kind: "loading" });

    await act(async () => {
      req.resolve({ teamName: "Acme" });
    });
    await flush();

    expect(hook.current.state).toEqual({ kind: "ready", data: { teamName: "Acme" } });
  });

  it("ignores late resolution and rejection after unmount", async () => {
    const req = deferred<string>();
    const load = vi.fn(() => req.promise);

    const hook = renderLoader({ load, isGone: isNotFound });
    expect(hook.current.state).toEqual({ kind: "loading" });

    hook.unmount();

    await act(async () => {
      req.resolve("late");
    });
    await flush();

    expect(hook.current.state).toEqual({ kind: "loading" });
  });

  it("cancels in-flight requests and resets to loading when load changes", async () => {
    const slowA = deferred<string>();
    const fastB = deferred<string>();
    const loadA = () => slowA.promise;
    const loadB = () => fastB.promise;

    const hook = renderLoader({ load: loadA, isGone: isNotFound });
    expect(hook.current.state).toEqual({ kind: "loading" });

    hook.rerender({ load: loadB, isGone: isNotFound });
    expect(hook.current.state).toEqual({ kind: "loading" });

    await act(async () => {
      fastB.resolve("item-B");
    });
    await flush();
    expect(hook.current.state).toEqual({ kind: "ready", data: "item-B" });

    await act(async () => {
      slowA.resolve("item-A");
    });
    await flush();
    expect(hook.current.state).toEqual({ kind: "ready", data: "item-B" });
  });

  it("ignores AuthRedirectError without entering failed state", async () => {
    const req = deferred<string>();
    const hook = renderLoader({ load: () => req.promise, isGone: isNotFound });

    await act(async () => {
      req.reject(new AuthRedirectError("Unauthorized"));
    });
    await flush();

    expect(hook.current.state).toEqual({ kind: "loading" });
  });

  it("classifies errors matching isGone as gone with goneFallback for empty messages", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const load = vi.fn<() => Promise<string>>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const hook = renderLoader({
      load,
      isGone: (e) => e instanceof ApiError && (e.status === 404 || e.status === 410),
      goneFallback: "This invite was used, revoked or replaced",
    });

    await act(async () => {
      first.reject(new ApiError("Revoked", 410, { error: "Revoked" }));
    });
    await flush();
    expect(hook.current.state).toEqual({ kind: "gone", message: "Revoked" });

    act(() => {
      hook.current.retry();
    });
    expect(hook.current.state).toEqual({ kind: "loading" });

    await act(async () => {
      second.reject(new ApiError("   ", 404, {}));
    });
    await flush();
    expect(hook.current.state).toEqual({
      kind: "gone",
      message: "This invite was used, revoked or replaced",
    });
  });

  it("maps custom error states via mapError before isGone or failed", async () => {
    type Extra = { kind: "wrong_account"; email: string | null };
    const req = deferred<string>();
    const hook = renderLoader<string, Extra>({
      load: () => req.promise,
      isGone: isNotFound,
      mapError: (err) =>
        err instanceof ApiError && err.body.code === "wrong_account"
          ? { kind: "wrong_account", email: err.body.email ?? null }
          : null,
    });

    await act(async () => {
      req.reject(
        new ApiError("Wrong account", 403, {
          error: "Wrong account",
          code: "wrong_account",
          email: "other@acme.io",
        }),
      );
    });
    await flush();

    expect(hook.current.state).toEqual({ kind: "wrong_account", email: "other@acme.io" });
  });

  it("falls back to fallback message for empty, whitespace, or non-Error rejections", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const third = deferred<string>();
    const load = vi
      .fn<() => Promise<string>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);

    const hook = renderLoader({ load, isGone: isNotFound, fallback: "Could not load" });

    await act(async () => {
      first.reject(null);
    });
    await flush();
    expect(hook.current.state).toEqual({ kind: "failed", message: "Could not load" });

    act(() => {
      hook.current.retry();
    });
    await act(async () => {
      second.reject(new Error("   "));
    });
    await flush();
    expect(hook.current.state).toEqual({ kind: "failed", message: "Could not load" });

    act(() => {
      hook.current.retry();
    });
    await act(async () => {
      third.reject("  Temporary outage  ");
    });
    await flush();
    expect(hook.current.state).toEqual({ kind: "failed", message: "Temporary outage" });
  });

  it("resets failed state to loading on retry and recovers on subsequent success", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const load = vi.fn<() => Promise<string>>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const hook = renderLoader({ load, isGone: isNotFound });

    await act(async () => {
      first.reject(new Error("HTTP 502"));
    });
    await flush();
    expect(hook.current.state).toEqual({ kind: "failed", message: "HTTP 502" });

    act(() => {
      hook.current.retry();
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(hook.current.state).toEqual({ kind: "loading" });

    await act(async () => {
      second.resolve("ok");
    });
    await flush();
    expect(hook.current.state).toEqual({ kind: "ready", data: "ok" });
  });

  it("supports setReady, setGone, and setExtra transitions after submit actions", async () => {
    type Extra = { kind: "leaving"; decision: "approve" | "deny" };
    const req = deferred<string>();
    const hook = renderLoader<string, Extra>({ load: () => req.promise, isGone: isNotFound });

    await act(async () => {
      req.resolve("initial");
    });
    await flush();
    expect(hook.current.state).toEqual({ kind: "ready", data: "initial" });

    act(() => {
      hook.current.setReady("updated");
    });
    expect(hook.current.state).toEqual({ kind: "ready", data: "updated" });

    act(() => {
      hook.current.setExtra({ kind: "leaving", decision: "approve" });
    });
    expect(hook.current.state).toEqual({ kind: "leaving", decision: "approve" });

    act(() => {
      hook.current.setGone("Expired during submit");
    });
    expect(hook.current.state).toEqual({ kind: "gone", message: "Expired during submit" });
  });

  it("stays in loading when load returns undefined (e.g. pre-ready redirect)", async () => {
    const req = deferred<string | undefined>();
    const hook = renderLoader<string>({ load: () => req.promise, isGone: isNotFound });

    await act(async () => {
      req.resolve(undefined);
    });
    await flush();

    expect(hook.current.state).toEqual({ kind: "loading" });
  });
});
