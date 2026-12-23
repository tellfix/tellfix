import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthRedirectError } from "./api";
import { useLoaded, type LoadedResource } from "./use-loaded";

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

function Harness<T>({
  load,
  onValue,
}: {
  load: (() => Promise<T>) | null;
  onValue: (value: LoadedResource<T>) => void;
}) {
  const value = useLoaded(load);
  useEffect(() => {
    onValue(value);
  }, [value, onValue]);
  return null;
}

function renderHook<T>(initialLoad: (() => Promise<T>) | null) {
  let latest: LoadedResource<T> | undefined;
  const onValue = (value: LoadedResource<T>) => {
    latest = value;
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(<Harness load={initialLoad} onValue={onValue} />);
  });
  return {
    get current(): LoadedResource<T> {
      if (!latest) throw new Error("Hook has not rendered yet");
      return latest;
    },
    rerender(nextLoad: (() => Promise<T>) | null) {
      act(() => {
        root.render(<Harness load={nextLoad} onValue={onValue} />);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
    },
  };
}

describe("useLoaded", () => {
  it("stays idle when load is null", () => {
    const hook = renderHook<string[]>(null);
    expect(hook.current.data).toBeNull();
    expect(hook.current.loading).toBe(false);
    expect(hook.current.error).toBeNull();
  });

  it("tracks loading, resolves data, and supports error recovery via reload", async () => {
    const first = deferred<string[]>();
    const second = deferred<string[]>();
    const loader = vi
      .fn<() => Promise<string[]>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const hook = renderHook(loader);
    expect(hook.current.loading).toBe(true);
    expect(hook.current.data).toBeNull();
    expect(hook.current.error).toBeNull();

    await act(async () => {
      first.reject(new Error("Service unavailable"));
    });
    await flush();

    expect(hook.current.loading).toBe(false);
    expect(hook.current.data).toBeNull();
    expect(hook.current.error).toBe("Service unavailable");

    act(() => {
      hook.current.reload();
    });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(hook.current.loading).toBe(true);
    expect(hook.current.error).toBeNull();

    await act(async () => {
      second.resolve(["a", "b"]);
    });
    await flush();

    expect(hook.current.loading).toBe(false);
    expect(hook.current.error).toBeNull();
    expect(hook.current.data).toEqual(["a", "b"]);
  });

  it("ignores auth redirect errors without surfacing an error state", async () => {
    const req = deferred<string[]>();
    const loader = vi.fn(() => req.promise);
    const hook = renderHook(loader);

    await act(async () => {
      req.reject(new AuthRedirectError("Session expired"));
    });
    await flush();

    expect(hook.current.error).toBeNull();
    expect(hook.current.data).toBeNull();
  });

  it("discards stale responses when load changes rapidly", async () => {
    const slowA = deferred<string>();
    const fastB = deferred<string>();
    const loadA = () => slowA.promise;
    const loadB = () => fastB.promise;

    const hook = renderHook(loadA);
    expect(hook.current.loading).toBe(true);

    hook.rerender(loadB);
    expect(hook.current.loading).toBe(true);
    expect(hook.current.data).toBeNull();

    await act(async () => {
      fastB.resolve("report-B");
    });
    await flush();
    expect(hook.current.data).toBe("report-B");
    expect(hook.current.loading).toBe(false);

    // Late resolution from report A must be discarded.
    await act(async () => {
      slowA.resolve("report-A");
    });
    await flush();
    expect(hook.current.data).toBe("report-B");
    expect(hook.current.error).toBeNull();
  });

  it("supports local setData updates and prevents in-flight fetches from overwriting them", async () => {
    const req = deferred<string[]>();
    const loader = () => req.promise;
    const hook = renderHook(loader);

    act(() => {
      hook.current.setData(["local-1"]);
    });
    expect(hook.current.data).toEqual(["local-1"]);
    expect(hook.current.loading).toBe(false);

    act(() => {
      hook.current.setData((prev) => [...(prev ?? []), "local-2"]);
    });
    expect(hook.current.data).toEqual(["local-1", "local-2"]);

    // Older in-flight response must not clobber local state.
    await act(async () => {
      req.resolve(["stale-server"]);
    });
    await flush();
    expect(hook.current.data).toEqual(["local-1", "local-2"]);
  });
});
