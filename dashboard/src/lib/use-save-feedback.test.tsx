import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const isAuthRedirectMock = vi.fn<(err: unknown) => boolean>(() => false);

vi.mock("./api", () => ({
  isAuthRedirect: (err: unknown) => isAuthRedirectMock(err),
}));

import { LiveAnnouncerContext } from "../components/ui/live-announcer-context";
import { useSaveFeedback, type SaveFeedback } from "./use-save-feedback";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function mountHook(ms?: number) {
  const box: { current: SaveFeedback | undefined } = { current: undefined };
  function Harness({ onValue }: { onValue: (value: SaveFeedback) => void }) {
    const value = useSaveFeedback(ms);
    useEffect(() => {
      onValue(value);
    }, [onValue, value]);
    return null;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() =>
    root.render(
      <Harness
        onValue={(value) => {
          box.current = value;
        }}
      />,
    ),
  );
  return {
    get current(): SaveFeedback {
      if (!box.current) throw new Error("Hook did not render");
      return box.current;
    },
  };
}

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.useRealTimers();
  isAuthRedirectMock.mockReset();
  isAuthRedirectMock.mockReturnValue(false);
});

describe("useSaveFeedback", () => {
  it("announces a confirmation once, and no failure", async () => {
    const announce = vi.fn();
    let feedback: SaveFeedback | undefined;
    function Probe() {
      const value = useSaveFeedback();
      useEffect(() => {
        feedback = value;
      });
      return null;
    }
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    roots.push(root);
    act(() =>
      root.render(
        <LiveAnnouncerContext value={{ announce }}>
          <Probe />
        </LiveAnnouncerContext>,
      ),
    );
    await act(async () => {
      await feedback?.run(() => Promise.reject(new Error("No")));
    });
    expect(announce).not.toHaveBeenCalled();
    await act(async () => {
      await feedback?.run(async () => {}, "Key saved");
    });
    expect(announce.mock.calls).toEqual([["Key saved"]]);
  });

  it("tracks pending state, shows confirmation on success, and auto-clears after the timer", async () => {
    vi.useFakeTimers();
    const hook = mountHook(1500);

    let resolveTask: (() => void) | undefined;
    const taskPromise = new Promise<void>((resolve) => {
      resolveTask = resolve;
    });

    let runPromise: Promise<void | undefined> | undefined;
    act(() => {
      runPromise = hook.current.run(() => taskPromise, "Key saved");
    });

    expect(hook.current.pending).toBe(true);
    expect(hook.current.saved).toBeNull();
    expect(hook.current.error).toBeNull();

    await act(async () => {
      resolveTask?.();
      await runPromise;
    });

    expect(hook.current.pending).toBe(false);
    expect(hook.current.saved).toBe("Key saved");
    expect(hook.current.error).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1499);
    });
    expect(hook.current.saved).toBe("Key saved");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(hook.current.saved).toBeNull();
  });

  it("clears active confirmation and errors on clear() and fail()", async () => {
    vi.useFakeTimers();
    const hook = mountHook(2500);

    await act(async () => {
      await hook.current.run(async () => "ok");
    });
    expect(hook.current.saved).toBe("Saved");

    act(() => {
      hook.current.clear();
    });
    expect(hook.current.saved).toBeNull();
    expect(hook.current.error).toBeNull();

    await act(async () => {
      await hook.current.run(async () => "ok");
    });
    expect(hook.current.saved).toBe("Saved");

    act(() => {
      hook.current.fail("Invalid value");
    });
    expect(hook.current.saved).toBeNull();
    expect(hook.current.error).toBe("Invalid value");
  });

  it("captures non-auth-redirect errors and suppresses auth redirect errors", async () => {
    const hook = mountHook();

    await act(async () => {
      await hook.current.run(async () => {
        throw new Error("Server unavailable");
      });
    });
    expect(hook.current.pending).toBe(false);
    expect(hook.current.saved).toBeNull();
    expect(hook.current.error).toBe("Server unavailable");

    isAuthRedirectMock.mockReturnValue(true);
    await act(async () => {
      await hook.current.run(async () => {
        throw new Error("Redirecting");
      });
    });
    expect(hook.current.pending).toBe(false);
    expect(hook.current.error).toBeNull();
  });
});
