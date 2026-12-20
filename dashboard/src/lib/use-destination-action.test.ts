import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { AuthRedirectError } from "./api";
import { useDestinationAction } from "./use-destination-action";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function SingleHarness({ onValue }: { onValue: (v: ReturnType<typeof useDestinationAction>) => void }) {
  const value = useDestinationAction();
  useEffect(() => {
    onValue(value);
  });
  return null;
}

function PairHarness({
  onValue,
}: {
  onValue: (card: ReturnType<typeof useDestinationAction>, form: ReturnType<typeof useDestinationAction>) => void;
}) {
  const card = useDestinationAction();
  const form = useDestinationAction({ pending: card.pending, setPending: card.setPending });
  useEffect(() => {
    onValue(card, form);
  });
  return null;
}

function mountSingle() {
  let latest!: ReturnType<typeof useDestinationAction>;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() =>
    root.render(
      createElement(SingleHarness, {
        onValue: (v) => {
          latest = v;
        },
      }),
    ),
  );
  return () => latest;
}

describe("useDestinationAction", () => {
  it("tracks which action is pending and clears errors on retry", async () => {
    const get = mountSingle();
    expect(get().busy).toBe(false);
    expect(get().pending).toBeNull();
    expect(get().error).toBeNull();

    const first = deferred();
    let pending!: Promise<void>;
    act(() => {
      pending = get().run("test", () => first.promise);
    });
    expect(get().busy).toBe(true);
    expect(get().pending).toBe("test");

    await act(async () => {
      first.reject(new Error("network failed"));
      await pending;
    });
    expect(get().busy).toBe(false);
    expect(get().pending).toBeNull();
    expect(get().error).toBe("network failed");

    await act(async () => {
      await get().run("save", async () => {});
    });
    expect(get().busy).toBe(false);
    expect(get().error).toBeNull();
  });

  it("keeps busy true and does not set error on auth redirect", async () => {
    const get = mountSingle();
    await act(async () => {
      await get().run("save", () => Promise.reject(new AuthRedirectError("sign in required")));
    });
    expect(get().busy).toBe(true);
    expect(get().error).toBeNull();
  });

  it("shares an external pending action while keeping independent errors", async () => {
    let card!: ReturnType<typeof useDestinationAction>;
    let form!: ReturnType<typeof useDestinationAction>;

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(PairHarness, {
          onValue: (c, f) => {
            card = c;
            form = f;
          },
        }),
      ),
    );

    const pendingAction = deferred();
    let running!: Promise<void>;
    act(() => {
      running = form.run("save", () => pendingAction.promise);
    });

    expect(card.busy).toBe(true);
    expect(card.pending).toBe("save");
    expect(form.busy).toBe(true);

    await act(async () => {
      pendingAction.reject(new Error("save failed"));
      await running;
    });

    expect(card.busy).toBe(false);
    expect(form.busy).toBe(false);
    expect(form.error).toBe("save failed");
    expect(card.error).toBeNull();
  });
});
