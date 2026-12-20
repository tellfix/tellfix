import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Annotations, Mark } from "@tellfix/core";
import { RecordOverlay } from "./RecordOverlay.tsx";

function makeAnnotations(initial: Mark[] = []): Annotations {
  let list = [...initial];
  return {
    show(m) {
      list.push(m);
    },
    undo() {
      return list.pop() !== undefined;
    },
    clear() {
      list = [];
    },
    count() {
      return list.length;
    },
    inView() {
      return [...list];
    },
    remove(id) {
      const before = list.length;
      list = list.filter((m) => m.id !== id);
      return list.length < before;
    },
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("RecordOverlay", () => {
  it("shows elapsed and cap time (0:00 / 1:00), turns red in the final 10s and says so once", () => {
    act(() => {
      root.render(
        <RecordOverlay
          annotations={makeAnnotations()}
          onStop={() => {}}
          onCancel={() => {}}
          maxMs={60_000}
          micActive={() => true}
          onMuteChange={() => {}}
        />,
      );
    });

    const status = () => container.querySelector('[role="status"]')?.textContent ?? "";
    expect(container.textContent).toContain("0:00 / 1:00");
    expect(container.textContent).not.toContain("Ending soon");

    // Advance 49 seconds -> 11s remaining, not yet ending soon
    act(() => {
      vi.advanceTimersByTime(49_000);
    });
    expect(container.textContent).toContain("0:49 / 1:00");
    expect(container.textContent).not.toContain("Ending soon");
    expect(status()).not.toContain("ending soon");

    // Advance 1 more second -> 50s elapsed, 10s remaining -> static Ending soon + text-error
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(container.textContent).toContain("0:50 / 1:00");
    const warning = Array.from(container.querySelectorAll("span")).find((el) => el.textContent === "Ending soon");
    expect(warning?.className).toContain("text-error");
    expect(warning?.parentElement?.className).toContain("text-error");
    // Spoken through the overlay's always-mounted status region, which a
    // screen reader reads on change, not from a region mounted with its text.
    expect(warning?.closest('[role="status"]')).toBeNull();
    expect(status().trim()).toBe("Recording ending soon.");

    // The clock holds at the cap rather than running past it.
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(container.textContent).toContain("1:00 / 1:00");
  });

  it("keeps the part-second before each pause, so the clock stays with the recording's cap", () => {
    const render = (paused: boolean) =>
      root.render(
        <RecordOverlay
          annotations={makeAnnotations()}
          onStop={() => {}}
          maxMs={60_000}
          micActive={() => true}
          onMuteChange={() => {}}
          paused={paused}
          onPauseToggle={() => {}}
        />,
      );
    act(() => render(false));
    // Ten stretches of 0.9 s, each followed by a pause: 9 s recorded in all,
    // though no stretch alone reaches a whole second.
    for (let i = 0; i < 10; i += 1) {
      act(() => {
        vi.advanceTimersByTime(900);
      });
      act(() => render(true));
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      act(() => render(false));
    }
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(container.textContent).toContain("0:09 / 1:00");
    // and stands still while paused
    act(() => render(true));
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(container.textContent).toContain("0:09 / 1:00");
  });

  it("only counts up when it isn't told the recording's cap", () => {
    act(() => {
      root.render(
        <RecordOverlay
          annotations={makeAnnotations()}
          onStop={() => {}}
          micActive={() => true}
          onMuteChange={() => {}}
        />,
      );
    });

    // A recording started with a longer cap than a guessed default must not
    // read "1:00 / 1:00" and "Ending soon" while it is still running.
    act(() => {
      vi.advanceTimersByTime(75_000);
    });
    expect(container.textContent).toContain("1:15");
    expect(container.textContent).not.toContain(" / ");
    expect(container.textContent).not.toContain("Ending soon");
  });

  it("renders a Discard button beside Stop and calls onCancel immediately within 3s without annotations", () => {
    const onCancel = vi.fn();
    const onStop = vi.fn();
    act(() => {
      root.render(
        <RecordOverlay
          annotations={makeAnnotations()}
          onStop={onStop}
          onCancel={onCancel}
          maxMs={30_000}
          micActive={() => false}
          onMuteChange={() => {}}
        />,
      );
    });

    expect(container.textContent).toContain("0:00 / 0:30");
    const buttons = Array.from(container.querySelectorAll("button"));
    const stopIdx = buttons.findIndex((b) => b.textContent?.trim() === "Stop");
    const discardBtn = buttons[stopIdx - 1];
    expect(discardBtn?.getAttribute("aria-label")).toBe("Discard recording");
    expect(discardBtn?.textContent?.trim()).toBe("Discard");

    act(() => discardBtn?.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onStop).not.toHaveBeenCalled();
  });

  it("prompts inline before discarding when recording exceeds 3 seconds or has page annotations", () => {
    const onCancel = vi.fn();
    const annotations = makeAnnotations();
    act(() => {
      root.render(
        <RecordOverlay
          annotations={annotations}
          onStop={() => {}}
          onCancel={onCancel}
          maxMs={60_000}
          micActive={() => false}
          onMuteChange={() => {}}
        />,
      );
    });

    const discardTrigger = () => container.querySelector<HTMLButtonElement>('button[aria-label="Discard recording"]');
    const findBtn = (label: string) =>
      Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);

    // Advance past 3s (4s elapsed): Discard prompts inline with Keep focused
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    act(() => discardTrigger()?.click());
    expect(onCancel).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain("Discard recording?");
    expect(document.activeElement).toBe(findBtn("Keep"));

    // Escape cancels the inline prompt and keeps recording
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
      );
    });
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();

    // Clicking Discard again and confirming calls onCancel
    act(() => discardTrigger()?.click());
    act(() => findBtn("Discard")?.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("prompts inline before discarding at 0s when page annotations exist", () => {
    const onCancel = vi.fn();
    const annotations = makeAnnotations([
      { kind: "box", id: "m1", color: "#ef4444", x: 10, y: 10, width: 60, height: 40 },
    ]);
    act(() => {
      root.render(
        <RecordOverlay
          annotations={annotations}
          onStop={() => {}}
          onCancel={onCancel}
          maxMs={60_000}
          micActive={() => false}
          onMuteChange={() => {}}
        />,
      );
    });

    const discardTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="Discard recording"]');
    act(() => discardTrigger?.click());
    expect(onCancel).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain("Discard recording?");
    const keepBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Keep");
    expect(document.activeElement).toBe(keepBtn);
    act(() => keepBtn?.click());
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("applies standard focus-visible rings to every interactive button including remove-mark buttons", () => {
    const annotations = makeAnnotations([
      { kind: "box", id: "m1", color: "#ef4444", x: 40, y: 60, width: 80, height: 50 },
    ]);
    act(() => {
      root.render(
        <RecordOverlay
          annotations={annotations}
          onStop={() => {}}
          onCancel={() => {}}
          micActive={() => true}
          onMuteChange={() => {}}
        />,
      );
    });
    // Trigger scroll to sync in-view remove button
    act(() => {
      window.dispatchEvent(new Event("resize"));
      vi.advanceTimersByTime(50);
    });

    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons.length).toBeGreaterThanOrEqual(11);
    for (const btn of buttons) {
      expect(btn.className.split(/\s+/)).toContain("focus-ring");
      expect(btn.className).not.toContain("outline-none");
    }
  });
});
