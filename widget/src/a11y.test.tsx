import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MARK_COLOR_NAMES, type Annotations, type Mark, type Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";
import { useTellfixWidget } from "./use-tellfix-widget.ts";
import { Chooser } from "./components/Chooser.tsx";
import { CommentOverlay } from "./components/CommentOverlay.tsx";
import { CommentPins } from "./components/CommentPins.tsx";
import { Composer } from "./components/Composer.tsx";
import { DiscardStrip } from "./components/DiscardStrip.tsx";
import { FeatureComposer } from "./components/FeatureComposer.tsx";
import { FixedNotice } from "./components/FixedNotice.tsx";
import { Launcher } from "./components/Launcher.tsx";
import { LiveAnnouncerProvider } from "./components/LiveAnnouncer.tsx";
import { MarkTextInput } from "./components/MarkShape.tsx";
import { MarkupOverlay } from "./components/MarkupOverlay.tsx";
import { MarkupToolbar } from "./components/MarkupToolbar.tsx";
import { RecordOverlay } from "./components/RecordOverlay.tsx";
import { Result } from "./components/Result.tsx";
import { VoiceNote } from "./components/VoiceNote.tsx";
import { pageOf, type CommentPin } from "./lib/comment-pins.ts";
import type { Position } from "./lib/position.ts";

vi.mock("../../packages/core/src/audio.ts", () => ({
  startAudioRecording: async () => {
    throw new Error("Permission denied");
  },
}));

const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const findButton = (label: string) =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "").startsWith(label),
  );
const uiReady = () =>
  act(async () => {
    await import("./widget-ui.tsx");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function HostButton() {
  const { open } = useTellfixWidget();
  return <button onClick={open}>Open feedback</button>;
}

/** Pins as App renders them: gone with the last one. */
function PinsHarness({ initialPins }: { initialPins: CommentPin[] }) {
  const [pins, setPins] = useState(initialPins);
  return (
    <div>
      {pins.length > 0 && (
        <CommentPins pins={pins} onRemove={(id) => setPins((prev) => prev.filter((p) => p.id !== id))} />
      )}
      <Launcher position="bottom-right" onClick={() => {}} />
    </div>
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("widget keyboard accessibility and live regions", () => {
  it("moves focus into the Chooser when it opens and restores focus to Launcher on Escape", async () => {
    const transport: Transport = { send: async () => ({ id: "r1" }) };
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    const launcher = findButton("Send feedback")!;
    act(() => {
      launcher.focus();
      launcher.click();
    });
    await uiReady();

    // the panel's first tabbable element (modal-focus.ts)
    expect(shadow()?.activeElement).toBe(findButton("Close"));

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });

    const restoredLauncher = findButton("Send feedback");
    expect(restoredLauncher).toBeTruthy();
    expect(shadow()?.activeElement).toBe(restoredLauncher);
  });

  it("restores focus to the prior host element when dismissed via Escape in manual mode", async () => {
    const transport: Transport = { send: async () => ({ id: "r1" }) };
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <HostButton />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });

    const hostBtn = container.querySelector("button")!;
    act(() => {
      hostBtn.focus();
      hostBtn.click();
    });
    await uiReady();

    expect(findButton("Screenshot")).toBeTruthy();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });

    expect(findButton("Screenshot")).toBeUndefined();
    expect(document.activeElement).toBe(hostBtn);
  });

  it("dismisses FeatureComposer on Escape, ignores Escape during loading Result, and dismisses done Result", async () => {
    let resolveSend!: (value: { id: string }) => void;
    const transport: Transport = {
      send: () =>
        new Promise((resolve) => {
          resolveSend = resolve;
        }),
    };

    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    // Open Chooser -> Suggest a feature -> Escape dismisses FeatureComposer
    act(() => findButton("Send feedback")!.click());
    await uiReady();
    act(() => findButton("Suggest a feature")!.click());
    expect(shadow()?.querySelector("textarea")).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(findButton("Send feedback")).toBeTruthy();

    // Re-open FeatureComposer, submit, verify loading Result ignores Escape
    act(() => findButton("Send feedback")!.click());
    act(() => findButton("Suggest a feature")!.click());
    const textarea = shadow()?.querySelector("textarea") as HTMLTextAreaElement;
    act(() => typeInto(textarea, "Keyboard shortcuts"));
    act(() => findButton("Send idea")!.click());

    const status = shadow()?.querySelector('[role="status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.textContent).toContain("Sending");

    // Escape must NOT close while loading
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(shadow()?.querySelector('[role="status"]')).not.toBeNull();

    // Wait for draft.submit to reach transport.send, then resolve -> done state
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    vi.useFakeTimers();
    try {
      await act(async () => {
        resolveSend({ id: "feat-1" });
        await Promise.resolve();
      });

      const closeBtn = findButton("Close");
      expect(shadow()?.activeElement).toBe(closeBtn);
      expect(shadow()?.querySelector('[role="status"]')?.getAttribute("aria-live")).toBe("polite");

      // Done Result must stay mounted past 3000ms until explicit user dismissal.
      act(() => {
        vi.advanceTimersByTime(10000);
      });
      expect(findButton("Close")).toBe(closeBtn);
      expect(shadow()?.activeElement).toBe(closeBtn);
      expect(shadow()?.querySelector('[role="status"]')?.textContent).toContain("Thanks!");

      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      });
      expect(findButton("Send feedback")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("exposes role=alert and aria-live=assertive on error messages across Result, Composer, FeatureComposer, and VoiceNote", async () => {
    act(() => {
      root.render(
        <div>
          <Result kind="error" message="Upload failed" position="bottom-right" onClose={() => {}} />
          <Composer captureFailed position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />
          <FeatureComposer
            captureFailed
            position="bottom-right"
            onScreenshot={() => {}}
            onRemoveScreenshot={() => {}}
            onCancel={() => {}}
            onSubmit={() => {}}
          />
          <VoiceNote onChange={() => {}} />
        </div>,
      );
    });

    const alerts = Array.from(container.querySelectorAll('[role="alert"]'));
    expect(alerts).toHaveLength(3);
    for (const alert of alerts) {
      expect(alert.getAttribute("aria-live")).toBe("assertive");
    }

    // Trigger VoiceNote mic error and verify alert role appears
    const micButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Record a voice note"]'),
    );
    await act(async () => {
      micButtons[micButtons.length - 1]?.click();
      await Promise.resolve();
    });

    const alertsAfterMic = Array.from(container.querySelectorAll('[role="alert"]'));
    expect(alertsAfterMic.length).toBeGreaterThanOrEqual(4);
    expect(alertsAfterMic.some((el) => el.textContent?.includes("Mic blocked"))).toBe(true);
  });

  it("exposes accessible names on inputs, readable colour names, semantic h2 headings, and step-specific dialog labels", async () => {
    expect(MARK_COLOR_NAMES).toEqual({
      "#ff4d4f": "Red",
      "#faad14": "Yellow",
      "#52c41a": "Green",
      "#1677ff": "Blue",
      "#ffffff": "White",
    });

    // Composer textarea accessible name (bug typing & voiceCaptured) + h2 heading
    act(() => {
      root.render(
        <div>
          <Chooser position="bottom-right" canRecord onScreenshot={() => {}} onRecord={() => {}} onCancel={() => {}} />
          <Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />
          <Composer voiceCaptured position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />
          <FeatureComposer
            position="bottom-right"
            onScreenshot={() => {}}
            onRemoveScreenshot={() => {}}
            onCancel={() => {}}
            onSubmit={() => {}}
          />
          <MarkTextInput
            at={{ x: 10, y: 20, value: "" }}
            color="#ff4d4f"
            onChange={() => {}}
            onCommit={() => {}}
            onCancel={() => {}}
          />
        </div>,
      );
    });

    // Click "Prefer to type?" in the first Composer so its textarea mounts
    const preferToType = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Prefer to type?"),
    );
    act(() => preferToType?.click());

    const textareas = Array.from(container.querySelectorAll("textarea"));
    expect(textareas).toHaveLength(3);
    for (const ta of textareas) {
      expect(ta.getAttribute("aria-label")?.trim().length).toBeGreaterThan(0);
    }

    const noteInput = container.querySelector('input:not([type="file"])');
    expect(noteInput?.getAttribute("aria-label")).toBe("Annotation note");

    const fileInputs = Array.from(container.querySelectorAll('input[type="file"]'));
    expect(fileInputs).toHaveLength(3);
    for (const fileInput of fileInputs) {
      expect(fileInput.getAttribute("aria-label")).toBe("Attach files");
    }

    const headings = Array.from(container.querySelectorAll("h2")).map((h) => h.textContent?.trim());
    expect(headings).toEqual(["Send feedback", "Send feedback", "Send feedback", "Suggest a feature"]);

    // MarkupToolbar colour names (no raw hex codes)
    let currentColor = "#ff4d4f";
    const renderToolbar = () =>
      act(() => {
        root.render(
          <MarkupToolbar
            tool="box"
            color={currentColor}
            canUndo={false}
            canDelete={false}
            onTool={() => {}}
            onColor={(c) => {
              currentColor = c;
            }}
            onUndo={() => {}}
            onDelete={() => {}}
            onCancel={() => {}}
            onDone={() => {}}
          />,
        );
      });
    renderToolbar();
    const colorToggle = container.querySelector<HTMLButtonElement>('button[aria-label="Colour: Red"]');
    expect(colorToggle).not.toBeNull();
    act(() => colorToggle?.click());
    const swatchLabels = Array.from(container.querySelectorAll("button[aria-pressed]"))
      .map((b) => b.getAttribute("aria-label") ?? "")
      .filter((label) => Object.values(MARK_COLOR_NAMES).includes(label));
    expect(swatchLabels).toEqual(["Red", "Yellow", "Green", "Blue", "White"]);
    expect(
      Array.from(container.querySelectorAll("button")).some((b) => (b.getAttribute("aria-label") ?? "").includes("#")),
    ).toBe(false);

    // RecordOverlay colour name updates when cycled
    const annotations: Annotations = {
      show: () => {},
      undo: () => false,
      count: () => 0,
      inView: () => [],
      clear: () => {},
    };
    act(() => {
      root.render(
        <RecordOverlay annotations={annotations} onStop={() => {}} micActive={() => false} onMuteChange={() => {}} />,
      );
    });
    const recColour = container.querySelector<HTMLButtonElement>('button[aria-label="Colour: Red"]');
    expect(recColour).not.toBeNull();
    act(() => recColour?.click());
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Colour: Yellow"]')).not.toBeNull();

    // Step-specific DialogMark aria-label across widget steps
    const transport: Transport = { send: async () => ({ id: "r1" }) };
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    const host = document.getElementById("tellfix-widget")!;

    act(() => findButton("Send feedback")?.click());
    await uiReady();
    expect(host.getAttribute("aria-label")).toBe("Send feedback");

    act(() => findButton("Screenshot")?.click());
    expect(host.getAttribute("aria-label")).toBe("Markup screenshot");

    act(() => findButton("Cancel (Esc)")?.click());
    act(() => findButton("Send feedback")?.click());
    act(() => findButton("Suggest a feature")?.click());
    expect(host.getAttribute("aria-label")).toBe("Suggest a feature");

    const featureTa = shadow()?.querySelector("textarea") as HTMLTextAreaElement;
    act(() => typeInto(featureTa, "Step labels"));
    await act(async () => {
      findButton("Send idea")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.getAttribute("aria-label")).toBe("Idea sent");
  });

  it("heads the CommentOverlay Popover with an h2 and restores focus to the picked element or PickBar on close", () => {
    const pageEl = document.createElement("div");
    pageEl.innerHTML = `<button id="focusable-target">Buy now</button><p id="text-target">Plain paragraph</p>`;
    document.body.appendChild(pageEl);
    const buy = pageEl.querySelector<HTMLButtonElement>("#focusable-target")!;
    const para = pageEl.querySelector<HTMLParagraphElement>("#text-target")!;
    buy.getBoundingClientRect = () =>
      ({ left: 40, top: 40, width: 100, height: 32, right: 140, bottom: 72, x: 40, y: 40 }) as DOMRect;
    para.getBoundingClientRect = () =>
      ({ left: 40, top: 100, width: 200, height: 24, right: 240, bottom: 124, x: 40, y: 100 }) as DOMRect;

    try {
      act(() => {
        root.render(
          <div data-tellfix-host="">
            <CommentOverlay
              onPick={() => ({ element: 'button "Buy now"' })}
              onUnpick={() => {}}
              onSubmit={() => {}}
              onCancel={() => {}}
            />
          </div>,
        );
      });

      // Pick focusable button
      act(() => buy.click());
      // The widget's own modal trap holds Tab here (comment.test.tsx); the
      // popover adds no second one.
      const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog?.querySelector("h2")?.textContent?.trim()).toBe("Comment");

      // Escape restores focus to the focusable picked element (#focusable-target)
      act(() => {
        dialog!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(buy);

      // Pick non-focusable paragraph -> closing via button restores focus to PickBar button
      act(() => para.click());
      const closeBtn2 = container.querySelector<HTMLButtonElement>('button[aria-label="Pick something else"]')!;
      act(() => closeBtn2.click());
      const stopBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Stop commenting"]')!;
      expect(document.activeElement).toBe(stopBtn);
    } finally {
      pageEl.remove();
    }
  });

  it("traps focus inside CommentPins PinCard and restores focus on close and pin removal", () => {
    const a = document.createElement("button");
    a.id = "pin-el-a";
    a.textContent = "Alpha";
    const b = document.createElement("button");
    b.id = "pin-el-b";
    b.textContent = "Beta";
    document.body.append(a, b);
    a.getBoundingClientRect = () =>
      ({ left: 50, top: 50, width: 80, height: 30, right: 130, bottom: 80, x: 50, y: 50 }) as DOMRect;
    b.getBoundingClientRect = () =>
      ({ left: 50, top: 150, width: 80, height: 30, right: 130, bottom: 180, x: 50, y: 150 }) as DOMRect;

    const here = pageOf();
    const initialPins: CommentPin[] = [
      {
        id: "p1",
        text: "First note",
        comment: { element: 'button "Alpha"' },
        element: a,
        selector: "#pin-el-a",
        page: here,
      },
      {
        id: "p2",
        text: "Second note",
        comment: { element: 'button "Beta"' },
        element: b,
        selector: "#pin-el-b",
        page: here,
      },
    ];

    // Inside a shadow root, as the widget renders pins.
    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadowRoot = host.attachShadow({ mode: "open" });
    const pinsRoot = createRoot(shadowRoot);
    const buttonNamed = (label: string) =>
      Array.from(shadowRoot.querySelectorAll("button")).find((btn) =>
        (btn.getAttribute("aria-label") ?? btn.textContent?.trim() ?? "").startsWith(label),
      )!;
    const tab = (from: HTMLElement) =>
      act(() => {
        from.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true, composed: true, cancelable: true }),
        );
      });

    try {
      act(() => pinsRoot.render(<PinsHarness initialPins={initialPins} />));
      const pin1 = buttonNamed("Comment 1");
      act(() => pin1.click());

      const card = shadowRoot.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(card.getAttribute("aria-modal")).toBe("true");
      expect(card.querySelector("h2")?.textContent?.trim()).toBe("Comment 1");

      const closeBtn = buttonNamed("Close comment");
      const removeBtn = buttonNamed("Remove pin");
      expect(shadowRoot.activeElement).toBe(closeBtn);

      // Tab wraps between closeBtn and removeBtn
      act(() => removeBtn.focus());
      tab(removeBtn);
      expect(shadowRoot.activeElement).toBe(closeBtn);

      // Focus that strays outside the card is pulled back in
      act(() => buttonNamed("Send feedback").focus());
      expect(shadowRoot.activeElement).toBe(closeBtn);

      // Escape restores focus to trigger pin 1
      act(() => {
        card.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true }),
        );
      });
      expect(shadowRoot.activeElement).toBe(pin1);

      // Clicking the open card's own pin closes it with focus on that pin. The
      // press focuses the pin first, and the trap pulls that back to the card.
      act(() => pin1.click());
      expect(shadowRoot.activeElement).toBe(buttonNamed("Close comment"));
      act(() => pin1.focus());
      act(() => pin1.click());
      expect(shadowRoot.querySelector('[role="dialog"]')).toBeNull();
      expect(shadowRoot.activeElement).toBe(pin1);

      // Re-open pin 1 and remove it -> focus moves to remaining pin (pin 2)
      act(() => pin1.click());
      act(() => buttonNamed("Remove pin").click());
      const remainingPin = buttonNamed("Comment 1");
      expect(remainingPin.getAttribute("aria-label")).toContain("Second note");
      expect(shadowRoot.activeElement).toBe(remainingPin);

      // Remove the last pin -> focus moves to Launcher instead of document.body
      act(() => remainingPin.click());
      act(() => buttonNamed("Remove pin").click());
      expect(shadowRoot.activeElement).toBe(buttonNamed("Send feedback"));
    } finally {
      act(() => pinsRoot.unmount());
      host.remove();
      a.remove();
      b.remove();
    }
  });

  it("moves Launcher with arrow keys and announces each corner it moves to", () => {
    let pos: Position = "bottom-right";
    const onMove = vi.fn((next: Position) => {
      pos = next;
    });
    const renderLauncher = () =>
      act(() => {
        root.render(<Launcher position={pos} onClick={() => {}} onMove={onMove} />);
      });
    renderLauncher();

    const btn = container.querySelector<HTMLButtonElement>('button[aria-label="Send feedback"]')!;
    act(() => btn.focus());
    act(() => {
      btn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    });
    expect(onMove).toHaveBeenCalledWith("bottom-left");
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toContain("Bottom left");

    renderLauncher();
    act(() => {
      btn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    });
    expect(onMove).toHaveBeenCalledWith("top-left");
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toContain("Top left");

    // Already at the left edge: ArrowLeft goes nowhere and says nothing new.
    renderLauncher();
    onMove.mockClear();
    act(() => {
      btn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    });
    expect(onMove).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("Feedback button moved to Top left");
  });

  it("supports keyboard annotation in MarkupOverlay and RecordOverlay without pointer events", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });

    const surface = container.querySelector<HTMLElement>('[role="application"]')!;
    expect(surface.tabIndex).toBe(0);
    act(() => surface.focus());
    expect(surface.querySelector('[data-tellfix-reticle="true"]')).not.toBeNull();

    const pressSurface = (key: string, shiftKey = false) =>
      act(() => {
        surface.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
      });

    // Place a box mark with Enter -> Shift+ArrowRight -> Shift+ArrowDown -> Enter
    pressSurface("Enter");
    pressSurface("ArrowRight", true);
    pressSurface("ArrowDown", true);
    pressSurface("Enter");

    // Switch to arrow tool and place an arrow mark
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    });
    pressSurface(" ");
    pressSurface("ArrowRight", true);
    pressSurface(" ");

    // Switch to blur tool and place a blur mark
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "b" }));
    });
    pressSurface("Enter");
    pressSurface("ArrowLeft", true);
    pressSurface("ArrowUp", true);
    pressSurface("Enter");

    // Switch to text tool, open MarkTextInput at reticle with Enter, type and commit
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "t" }));
    });
    pressSurface("Enter");
    const textInput = container.querySelector<HTMLInputElement>('input[aria-label="Annotation note"]')!;
    expect(textInput).not.toBeNull();
    const setInputVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setInputVal?.call(textInput, "Keyboard note");
      textInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      textInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });

    // Select the committed Box 1 mark button, verify live announcement, and delete with Delete
    const boxMarkBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Box 1"]')!;
    expect(boxMarkBtn).not.toBeNull();
    act(() => boxMarkBtn.click());
    const liveStatus = container.querySelector('[role="status"]');
    expect(liveStatus?.textContent).toContain("Box 1 selected");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
    });
    expect(liveStatus?.textContent).toContain("Box 1 deleted");

    const nextBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Next")!;
    act(() => nextBtn.click());
    expect(onDone).toHaveBeenCalledTimes(1);
    const kinds = onDone.mock.calls[0]?.[0].map((m) => m.kind);
    expect(kinds).toEqual(["arrow", "blur", "text"]);

    // RecordOverlay keyboard annotation
    const recordedMarks: Mark[] = [];
    const annotations: Annotations = {
      show: (m) => void recordedMarks.push(m),
      undo: () => recordedMarks.pop() !== undefined,
      count: () => recordedMarks.length,
      inView: () => [...recordedMarks],
      clear: () => void recordedMarks.splice(0),
    };
    act(() => {
      root.render(
        <RecordOverlay annotations={annotations} onStop={() => {}} micActive={() => false} onMuteChange={() => {}} />,
      );
    });
    const boxToolBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Box"]')!;
    act(() => boxToolBtn.click());
    const recSurface = container.querySelector<HTMLElement>('[role="application"]')!;
    act(() => recSurface.focus());
    act(() => {
      recSurface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      recSurface.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true, cancelable: true }),
      );
      recSurface.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true, cancelable: true }),
      );
      recSurface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(recordedMarks).toHaveLength(1);
    expect(recordedMarks[0]?.kind).toBe("box");
  });

  it("mounts persistent empty polite and assertive live regions inside the Shadow DOM root", async () => {
    const transport: Transport = { send: async () => ({ id: "r1" }) };
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    const polite = shadow()?.querySelector('[data-tellfix-live="polite"]');
    const assertive = shadow()?.querySelector('[data-tellfix-live="assertive"]');
    expect(polite?.getAttribute("aria-live")).toBe("polite");
    expect(polite?.getAttribute("aria-atomic")).toBe("true");
    expect(polite?.textContent).toBe("");

    expect(assertive?.getAttribute("role")).toBe("alert");
    expect(assertive?.getAttribute("aria-live")).toBe("assertive");
    expect(assertive?.getAttribute("aria-atomic")).toBe("true");
    expect(assertive?.textContent).toBe("");
  });

  it("routes MarkupOverlay, Composer, and VoiceNote status messages through LiveAnnouncer without duplicate alerts", async () => {
    act(() => {
      root.render(
        <LiveAnnouncerProvider>
          <MarkupOverlay capturePending onDone={() => {}} onCancel={() => {}} />
        </LiveAnnouncerProvider>,
      );
    });
    const polite = () => container.querySelector('[data-tellfix-live="polite"]')?.textContent?.trim() ?? "";
    const assertive = () => container.querySelector('[data-tellfix-live="assertive"]')?.textContent?.trim() ?? "";
    expect(polite()).toBe("Freezing the page...");

    // Capture failure announces assertively once via LiveAnnouncer, with no duplicate visual role=alert
    act(() => {
      root.render(
        <LiveAnnouncerProvider>
          <MarkupOverlay captureFailed onDone={() => {}} onCancel={() => {}} />
        </LiveAnnouncerProvider>,
      );
    });
    expect(assertive()).toBe("Couldn't grab the screenshot");
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);

    expect(polite()).toBe("");
    const liveAlert = container.querySelector('[data-tellfix-live="assertive"]');
    const renderCapture = (pending: boolean) => {
      act(() => {
        root.render(
          <LiveAnnouncerProvider>
            <MarkupOverlay capturePending={pending} onDone={() => {}} onCancel={() => {}} />
          </LiveAnnouncerProvider>,
        );
      });
    };
    renderCapture(true);
    expect(assertive()).toBe("");
    expect(polite()).toBe("Freezing the page...");
    renderCapture(false);
    expect(polite()).toBe("");
    expect(container.querySelector('[data-tellfix-live="assertive"]')).toBe(liveAlert);
    expect(assertive()).toBe("");

    // Composer capturePending announces politely
    act(() => {
      root.render(
        <LiveAnnouncerProvider>
          <Composer capturePending position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />
        </LiveAnnouncerProvider>,
      );
    });
    expect(polite()).toBe("Grabbing the screenshot...");

    // VoiceNote requesting announces politely when mic permission is pending
    const coreAudio = await import("../../packages/core/src/audio.ts");
    const spy = vi.spyOn(coreAudio, "startAudioRecording").mockImplementation(() => new Promise(() => {}));
    try {
      act(() => {
        root.render(
          <LiveAnnouncerProvider>
            <VoiceNote onChange={() => {}} />
          </LiveAnnouncerProvider>,
        );
      });
      const micBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Record a voice note"]');
      act(() => {
        micBtn?.click();
      });
      expect(polite()).toBe("Waiting for the microphone...");
    } finally {
      spy.mockRestore();
    }
  });

  it("exposes sr-only Recording text and announces Recording started once without live-announcing timer ticks", () => {
    vi.useFakeTimers();
    try {
      const annotations: Annotations = {
        show: () => {},
        undo: () => false,
        count: () => 0,
        inView: () => [],
        clear: () => {},
      };
      act(() => {
        root.render(
          <LiveAnnouncerProvider>
            <RecordOverlay
              annotations={annotations}
              onStop={() => {}}
              micActive={() => false}
              onMuteChange={() => {}}
            />
          </LiveAnnouncerProvider>,
        );
      });

      const polite = container.querySelector('[data-tellfix-live="polite"]');
      expect(polite?.textContent?.trim()).toBe("Recording started");

      // Visually hidden "Recording" text beside the decorative red dot
      const srLabels = Array.from(container.querySelectorAll("span.sr-only")).map((el) => el.textContent?.trim());
      expect(srLabels).toContain("Recording");

      // Ticking timer must not live inside any ARIA live region
      const timer = container.querySelector("span.tabular-nums");
      expect(timer?.textContent).toBe("0:00");
      expect(timer?.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();

      const beforeTicks = polite?.textContent;
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(timer?.textContent).toBe("0:05");
      expect(polite?.textContent).toBe(beforeTicks);
      act(() => root.render(<LiveAnnouncerProvider>{null}</LiveAnnouncerProvider>));
      expect(container.querySelector('[data-tellfix-live="polite"]')).toBe(polite);
      expect(polite?.textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("enforces 24x24px desktop and 44x44px coarse-pointer target sizes and focus-ring across widget buttons and crop handles", async () => {
    const assertCoarseTarget44 = (
      el: HTMLElement | null | undefined,
      label: string,
      { widthOptional = false } = {},
    ) => {
      expect(el, label).toBeTruthy();
      const classes = (el?.className ?? "").split(/\s+/);
      const hasPseudoHitArea =
        classes.includes("pointer-coarse:before:absolute") &&
        classes.includes("pointer-coarse:before:content-['']") &&
        (classes.includes("pointer-coarse:before:-inset-[11px]") ||
          classes.includes("pointer-coarse:before:-inset-[12px]"));
      const hasCoarseHeight =
        hasPseudoHitArea ||
        classes.includes("pointer-coarse:min-h-[44px]") ||
        classes.includes("pointer-coarse:h-[44px]");
      const hasCoarseWidth =
        widthOptional ||
        hasPseudoHitArea ||
        classes.includes("pointer-coarse:min-w-[44px]") ||
        classes.includes("pointer-coarse:w-[44px]");
      expect(hasCoarseHeight, `${label} >= 44px coarse height (${el?.className})`).toBe(true);
      expect(hasCoarseWidth, `${label} >= 44px coarse width (${el?.className})`).toBe(true);
    };

    const assertMinTarget24 = (btn: HTMLButtonElement | null | undefined, label: string) => {
      expect(btn, label).toBeTruthy();
      const classes = (btn?.className ?? "").split(/\s+/);
      expect(btn?.type, `${label} type`).toBe("button");
      expect(classes, `${label} focus-ring`).toContain("focus-ring");
      const hasMinHeight =
        classes.includes("min-h-[24px]") ||
        classes.includes("h-[24px]") ||
        classes.includes("h-6") ||
        classes.includes("h-7") ||
        classes.includes("h-8") ||
        classes.includes("h-9");
      const hasMinWidth =
        classes.includes("min-w-[24px]") ||
        classes.includes("w-[24px]") ||
        classes.includes("w-6") ||
        classes.includes("w-7") ||
        classes.includes("w-8") ||
        classes.includes("w-9");
      expect(hasMinHeight, `${label} >= 24px height (${btn?.className})`).toBe(true);
      expect(hasMinWidth, `${label} >= 24px width (${btn?.className})`).toBe(true);
      assertCoarseTarget44(btn, label);
    };

    const prevCreateObjectURL = URL.createObjectURL;
    const prevRevokeObjectURL = URL.revokeObjectURL;
    Object.assign(URL, { createObjectURL: () => "blob:test-clip", revokeObjectURL: () => {} });

    const pageEl = document.createElement("button");
    pageEl.id = "target-size-el";
    pageEl.textContent = "Target";
    document.body.appendChild(pageEl);
    pageEl.getBoundingClientRect = () =>
      ({ left: 60, top: 60, width: 100, height: 32, right: 160, bottom: 92, x: 60, y: 60 }) as DOMRect;

    const pin: CommentPin = {
      id: "pin-target-size",
      text: "Check target size",
      comment: { element: 'button "Target"' },
      element: pageEl,
      selector: "#target-size-el",
      page: pageOf(),
    };

    try {
      // 1. Chooser, Composer, FeatureComposer (with & without screenshot), Result (success & error), VoiceNote, FixedNotice
      act(() => {
        root.render(
          <div>
            <Chooser
              position="bottom-right"
              canRecord
              onScreenshot={() => {}}
              onRecord={() => {}}
              onCancel={() => {}}
            />
            <Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />
            <FeatureComposer
              position="bottom-right"
              onScreenshot={() => {}}
              onRemoveScreenshot={() => {}}
              onCancel={() => {}}
              onSubmit={() => {}}
            />
            <FeatureComposer
              position="bottom-right"
              screenshotUrl="blob:shot"
              onScreenshot={() => {}}
              onRemoveScreenshot={() => {}}
              onCancel={() => {}}
              onSubmit={() => {}}
            />
            <Result kind="success" position="bottom-right" onClose={() => {}} />
            <Result kind="success" url="https://app.test/projects/p/issues/i" position="bottom-right" />
            <Result kind="error" message="Failed" position="bottom-right" onRetry={() => {}} onClose={() => {}} />
            <VoiceNote clip={new Blob(["voice"])} onChange={() => {}} />
            <FixedNotice count={1} message={null} position="bottom-right" aboveLauncher={false} onClose={() => {}} />
          </div>,
        );
      });

      const buttons = Array.from(container.querySelectorAll("button"));
      const byText = (text: string) => buttons.find((b) => b.textContent?.trim() === text);
      const closeIconButtons = buttons.filter((b) => b.getAttribute("aria-label") === "Close");
      expect(closeIconButtons).toHaveLength(4);
      for (const closeBtn of closeIconButtons) assertMinTarget24(closeBtn, "PanelHeader Close");

      assertMinTarget24(
        container.querySelector<HTMLButtonElement>('button[aria-label="Delete voice note"]'),
        "VoiceNote Delete",
      );
      assertMinTarget24(byText("Prefer to type?"), "Composer Prefer to type?");
      assertMinTarget24(byText("Add a screenshot"), "FeatureComposer Add a screenshot");
      assertMinTarget24(byText("Remove"), "FeatureComposer Remove");
      assertMinTarget24(byText("Close"), "Result Close");
      assertMinTarget24(byText("Copy link"), "Result Copy link");
      const openReport = container.querySelector<HTMLAnchorElement>('a[href="https://app.test/projects/p/issues/i"]');
      expect(openReport?.className.split(/\s+/)).toEqual(
        expect.arrayContaining(["min-h-[24px]", "min-w-[24px]", "focus-ring"]),
      );
      assertCoarseTarget44(openReport, "Result Open report");
      assertMinTarget24(byText("Try again"), "Result Try again");
      const dismissButtons = buttons.filter((b) => b.textContent?.trim() === "Dismiss");
      expect(dismissButtons).toHaveLength(2);
      for (const dismissBtn of dismissButtons) assertMinTarget24(dismissBtn, "Dismiss");

      // 2. CommentOverlay Popover close button ("Pick something else")
      act(() => {
        root.render(
          <div data-tellfix-host="">
            <CommentOverlay
              onPick={() => ({ element: 'button "Target"' })}
              onUnpick={() => {}}
              onSubmit={() => {}}
              onCancel={() => {}}
            />
          </div>,
        );
      });
      act(() => pageEl.click());
      assertMinTarget24(
        container.querySelector<HTMLButtonElement>('button[aria-label="Pick something else"]'),
        "CommentOverlay Pick something else",
      );

      // 3. CommentPins pin button, PinCard close ("Close comment"), and compact action ("Remove pin")
      act(() => {
        root.render(<CommentPins pins={[pin]} onRemove={() => {}} />);
      });
      const pinBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Comment 1"]');
      assertMinTarget24(pinBtn, "CommentPins pin button");
      act(() => pinBtn?.click());
      assertMinTarget24(
        container.querySelector<HTMLButtonElement>('button[aria-label="Close comment"]'),
        "CommentPins Close comment",
      );
      const removePinBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === "Remove pin",
      );
      assertMinTarget24(removePinBtn, "CommentPins Remove pin");

      // 4. RecordOverlay mark-removal button (24x24px + 44px coarse hit area + viewport clamping) and toolbar controls
      const edgeMark: Mark = {
        kind: "box",
        id: "edge-mark",
        color: "#ff4d4f",
        x: window.innerWidth,
        y: window.innerHeight + 40,
        width: 50,
        height: 40,
      };
      const annotations: Annotations = {
        show: () => {},
        undo: () => false,
        count: () => 1,
        inView: () => [edgeMark],
        clear: () => {},
        remove: () => true,
      };
      act(() => {
        root.render(
          <RecordOverlay
            annotations={annotations}
            onStop={() => {}}
            onCancel={() => {}}
            onPauseToggle={() => {}}
            micActive={() => false}
            onMuteChange={() => {}}
          />,
        );
      });
      await act(async () => {
        window.dispatchEvent(new Event("resize"));
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      const removeMarkBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Remove mark"]');
      assertMinTarget24(removeMarkBtn, "RecordOverlay Remove mark");
      expect(removeMarkBtn?.style.left).toBe(`${window.innerWidth - 28}px`);
      expect(removeMarkBtn?.style.top).toBe(`${window.innerHeight - 28}px`);
      const recordButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
      for (const btn of recordButtons) {
        assertCoarseTarget44(btn, `RecordOverlay ${btn.getAttribute("aria-label") ?? btn.textContent?.trim()}`);
      }
      for (const actionLabel of ["Pause recording", "Discard recording"]) {
        assertMinTarget24(
          container.querySelector<HTMLButtonElement>(`button[aria-label="${actionLabel}"]`),
          `RecordOverlay ${actionLabel}`,
        );
      }
      assertMinTarget24(
        recordButtons.find((b) => b.textContent?.trim() === "Stop"),
        "RecordOverlay Stop",
      );

      // 5. DiscardStrip confirmation buttons
      act(() => {
        root.render(<DiscardStrip message="Discard changes?" onKeep={() => {}} onDiscard={() => {}} />);
      });
      const discardStripButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
      expect(discardStripButtons).toHaveLength(2);
      for (const btn of discardStripButtons) {
        assertMinTarget24(btn, `DiscardStrip ${btn.textContent?.trim()}`);
      }

      // 6. MarkupToolbar buttons, color swatches, shortcut menu items, and pointer-fine scoped narrow shrink
      act(() => {
        root.render(
          <MarkupToolbar
            tool="box"
            color="#ff4d4f"
            canUndo
            canRedo
            canDelete
            onTool={() => {}}
            onColor={() => {}}
            onUndo={() => {}}
            onRedo={() => {}}
            onDelete={() => {}}
            onCancel={() => {}}
            onDone={() => {}}
          />,
        );
      });
      const dock = container.querySelector<HTMLElement>('[data-tellfix-dock="true"]');
      const bar = dock?.lastElementChild as HTMLElement | null;
      const barClasses = (bar?.className ?? "").split(/\s+/);
      expect(barClasses).toContain("pointer-fine:max-[24rem]:[&>button]:min-w-8");
      expect(barClasses).toContain("pointer-fine:max-[24rem]:[&>button[aria-label]]:w-8");
      expect(barClasses).toContain("pointer-coarse:flex-wrap");
      expect(barClasses).not.toContain("max-[24rem]:[&>button]:min-w-8");
      expect(barClasses).not.toContain("max-[24rem]:[&>button[aria-label]]:w-8");

      for (const btn of Array.from(bar?.querySelectorAll<HTMLButtonElement>("button") ?? [])) {
        assertCoarseTarget44(btn, `MarkupToolbar ${btn.getAttribute("aria-label") ?? btn.textContent?.trim()}`);
      }
      const colourBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Colour"]');
      act(() => colourBtn?.click());
      const swatches = Array.from(container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")).filter((b) =>
        Object.values(MARK_COLOR_NAMES).includes(b.getAttribute("aria-label") ?? ""),
      );
      expect(swatches.length).toBeGreaterThan(0);
      for (const swatch of swatches) {
        assertMinTarget24(swatch, `MarkupToolbar swatch ${swatch.getAttribute("aria-label")}`);
      }
      const shortcutsBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Keyboard shortcuts"]');
      act(() => shortcutsBtn?.click());
      const menuItems = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]'));
      expect(menuItems.length).toBeGreaterThan(0);
      for (const item of menuItems) {
        assertCoarseTarget44(item, `MarkupToolbar shortcut ${item.textContent?.trim()}`, { widthOptional: true });
      }

      // 7. CropHandles in MarkupOverlay: 24x24px desktop, 44x44px coarse hit area wrapping 14x14px visual square
      act(() => {
        root.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
      });
      const surface = container.firstElementChild as HTMLElement | null;
      expect(surface).toBeTruthy();
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
      });
      const dispatchPointer = (type: string, clientX: number, clientY: number) => {
        const ev = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(ev, {
          clientX: { value: clientX },
          clientY: { value: clientY },
          pointerId: { value: 1 },
          isPrimary: { value: true },
          pointerType: { value: "mouse" },
          button: { value: 0 },
        });
        act(() => {
          surface?.dispatchEvent(ev);
        });
      };
      dispatchPointer("pointerdown", 20, 30);
      dispatchPointer("pointermove", 220, 180);
      dispatchPointer("pointerup", 220, 180);

      const expectedCorners: Record<string, { left: string; top: string }> = {
        nw: { left: "20px", top: "30px" },
        ne: { left: "220px", top: "30px" },
        sw: { left: "20px", top: "180px" },
        se: { left: "220px", top: "180px" },
      };
      for (const [corner, pos] of Object.entries(expectedCorners)) {
        const handle = surface?.querySelector<HTMLElement>(`[data-crop-handle="${corner}"]`);
        expect(handle, `CropHandle ${corner}`).toBeTruthy();
        expect(handle?.getAttribute("aria-hidden")).toBe("true");
        expect(handle?.style.left).toBe(pos.left);
        expect(handle?.style.top).toBe(pos.top);
        const classes = (handle?.className ?? "").split(/\s+/);
        expect(classes).toContain("h-[24px]");
        expect(classes).toContain("w-[24px]");
        expect(classes).toContain("-translate-x-1/2");
        expect(classes).toContain("-translate-y-1/2");
        assertCoarseTarget44(handle, `CropHandle ${corner}`);
        const knob = handle?.querySelector("span");
        expect(knob, `CropHandle ${corner} visual knob`).toBeTruthy();
        const knobClasses = (knob?.className ?? "").split(/\s+/);
        expect(knobClasses).toContain("h-[14px]");
        expect(knobClasses).toContain("w-[14px]");
      }
    } finally {
      Object.assign(URL, { createObjectURL: prevCreateObjectURL, revokeObjectURL: prevRevokeObjectURL });
      pageEl.remove();
    }
  });

  it("exposes accessible single-pointer corner buttons in Chooser with aria-pressed, live announcements, 24x24 targets, and focus retention", async () => {
    const transport: Transport = { send: async () => ({ id: "r1" }) };
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    act(() => {
      findButton("Send feedback")!.click();
    });
    await uiReady();

    // Out of the way until asked for.
    const toggle = findButton("Move feedback button")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(shadow()?.querySelector('[role="group"]')).toBeNull();
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const group = shadow()?.querySelector('[role="group"]');
    expect(group?.getAttribute("aria-labelledby")).toBe(toggle.id);
    const said = () => shadow()?.querySelector('[data-tellfix-live="polite"]')?.textContent?.trim();

    const buttons = Array.from(group!.querySelectorAll<HTMLButtonElement>("button"));
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(["Top left", "Top right", "Bottom left", "Bottom right"]);

    for (const btn of buttons) {
      const classes = btn.className.split(/\s+/);
      expect(btn.type).toBe("button");
      expect(classes).toContain("focus-ring");
      expect(classes).toContain("min-h-[24px]");
      expect(classes).toContain("min-w-[24px]");
    }

    const [topLeft, topRight, bottomLeft, bottomRight] = buttons;
    expect(bottomRight!.getAttribute("aria-pressed")).toBe("true");
    expect(topLeft!.getAttribute("aria-pressed")).toBe("false");
    expect(topRight!.getAttribute("aria-pressed")).toBe("false");
    expect(bottomLeft!.getAttribute("aria-pressed")).toBe("false");

    // The corner it is in already: nothing moves, so nothing is said.
    act(() => bottomRight!.click());
    expect(said()).toBe("");

    // Focus and activate Top left; focus must stay on the clicked button inside the Shadow DOM
    act(() => {
      topLeft!.focus();
      topLeft!.click();
    });

    expect(topLeft!.getAttribute("aria-pressed")).toBe("true");
    expect(bottomRight!.getAttribute("aria-pressed")).toBe("false");
    expect(shadow()?.activeElement).toBe(topLeft);
    expect(said()).toBe("Feedback button moved to Top left");

    // Move again to Bottom left and verify announcement updates and focus stays
    act(() => {
      bottomLeft!.focus();
      bottomLeft!.click();
    });

    expect(bottomLeft!.getAttribute("aria-pressed")).toBe("true");
    expect(topLeft!.getAttribute("aria-pressed")).toBe("false");
    expect(shadow()?.activeElement).toBe(bottomLeft);
    expect(said()).toBe("Feedback button moved to Bottom left");

    act(() => findButton("Close")!.click());
    expect(said()).toBe("");
  });
});
