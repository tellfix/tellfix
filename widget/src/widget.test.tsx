import { StrictMode, act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { optInChoice, shortcutModePreference, tellfixTransport, type Report, type Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { loadStoredDraft, saveStoredDraft } from "./lib/draft-storage.ts";
import { loadReporterEmail, loadReporterName, saveReporterEmail, saveReporterName } from "./lib/email.ts";
import { TellfixWidget } from "./widget.tsx";
import { useTellfixWidget } from "./use-tellfix-widget.ts";
import { Result } from "./components/Result.tsx";
import { BUSY_ATTRIBUTE, OPEN_ATTRIBUTE, TELLFIX_HOST_ID, isTellfixEvent } from "./lib/shadow-host.ts";

// jsdom has no mic. A recording that caught voice opens the composer with
// its textarea already up (and autofocused), the case a focus trap catches.
vi.mock("../../packages/core/src/audio.ts", () => ({
  startAudioRecording: async () => ({
    stream: { getAudioTracks: () => [], getTracks: () => [] },
    pause: () => {},
    resume: () => {},
    stop: async () => new Blob(["voice"]),
  }),
}));

const transport: Transport = { send: async () => ({ id: "r1" }) };
const originalConsoleError = console.error;

/** What the widget put on the page, read through its shadow root. */
const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const buttons = () =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).map(
    (b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "",
  );

/** A host's own trigger, plus what it sees of the widget's state. */
function HostControls() {
  const { isOpen, open, close } = useTellfixWidget();
  return (
    <>
      <button onClick={open}>Report a problem</button>
      <button onClick={close}>Never mind</button>
      <output>{isOpen ? "open" : "closed"}</output>
    </>
  );
}
/** Let the widget's lazily loaded UI chunk (`widget-ui.tsx`) arrive and render. */
const uiReady = () =>
  act(async () => {
    await import("./widget-ui.tsx");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
/** Let the widget work until `check` stops throwing. For work that takes as long
 *  as the machine takes, where a fixed sleep fails on a slow one. */
const eventually = (check: () => void) => act(() => vi.waitFor(check, { timeout: 4_000, interval: 5 }));
/** A button inside the widget, by the start of its label. */
const findButton = (label: string) =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "").startsWith(label),
  );
/** Type into a React-controlled field the way the browser would. */
function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
const hostSees = () => container.querySelector("output")?.textContent;
const hostClick = (label: string) =>
  Array.from(container.querySelectorAll("button"))
    .find((b) => b.textContent === label)
    ?.click();

let container: HTMLDivElement;
let root: Root;

// The screens are a lazy chunk, and the first time this file's widget opens
// it suspends for a tick or more however early the chunk was imported. Open
// one once before the tests, so none depends on running after another that
// opened it (they run in random order) and each sees a widget whose screens
// render on the click that opens it.
beforeAll(async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const warm = createRoot(host);
  function OpenOnMount() {
    const { open } = useTellfixWidget();
    useEffect(() => open(), [open]);
    return null;
  }
  act(() => {
    warm.render(
      <TellfixProvider transport={transport}>
        <OpenOnMount />
        <TellfixWidget />
      </TellfixProvider>,
    );
  });
  for (let i = 0; !shadow()?.querySelector('[role="dialog"], button[aria-label="Close"]') && i < 200; i++) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
  }
  act(() => warm.unmount());
  host.remove();
});

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("TellfixWidget", () => {
  it.each([undefined, "", "<Acme>"])("uses the server's widget footer %s", async (widgetBrand) => {
    const branded: Transport = { ...transport, access: async () => ({ show: true, review: "none", widgetBrand }) };
    await act(async () => {
      root.render(
        <TellfixProvider transport={branded}>
          <HostControls />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });
    act(() => hostClick("Report a problem"));
    await uiReady();
    expect(findButton("Screenshot")).toBeDefined();
    const link = shadow()?.querySelector('a[href*="tellfix.app"]');
    if (widgetBrand === undefined) expect(link?.textContent).toBe("Powered by Tellfix");
    else {
      expect(link).toBeNull();
      expect(shadow()?.textContent?.includes("<Acme>")).toBe(widgetBrand !== "");
    }
  });

  it("says once that a report this browser sent was fixed, even with no launcher of its own", async () => {
    const dismiss = vi.fn();
    const fixedTransport: Transport = {
      send: async () => ({ id: "r1" }),
      fixedReports: async () => ({ count: 1, message: "Shipped in 2.4.", dismiss }),
    };
    act(() => {
      root.render(
        <TellfixProvider transport={fixedTransport}>
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await uiReady();
    const notice = shadow()?.querySelector('[role="status"]');
    expect(notice?.textContent).toContain("Fixed since you reported it");
    expect(notice?.textContent).toContain("Shipped in 2.4.");
    // dismissed as soon as it shows, so the next page doesn't repeat it
    expect(dismiss).toHaveBeenCalledTimes(1);
    // keyboard focus shows as an outline, which forced-colors mode keeps
    expect(findButton("Dismiss")?.className.split(/\s+/)).toContain("focus-ring");
    act(() => findButton("Dismiss")?.click());
    expect(shadow()?.querySelector('[role="status"]')).toBeNull();
  });

  it("shows no notice when the transport has nothing fixed to tell", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={{ send: transport.send, fixedReports: async () => null }}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(shadow()?.querySelector('[role="status"]')).toBeNull();
    expect(buttons()).toEqual(["Send feedback"]);
  });

  it("renders into a shadow host on <body> that recordings skip, and removes it on unmount", async () => {
    act(() => {
      root.render(
        <StrictMode>
          <TellfixProvider transport={transport}>
            <TellfixWidget />
          </TellfixProvider>
        </StrictMode>,
      );
    });
    await uiReady();

    const host = document.getElementById("tellfix-widget");
    expect(host?.parentElement).toBe(document.body);
    expect(host?.classList.contains("rr-block")).toBe(true);
    expect(document.querySelectorAll("#tellfix-widget")).toHaveLength(1);
    expect(buttons()).toEqual(["Send feedback"]);

    act(() => root.unmount());
    expect(document.getElementById("tellfix-widget")).toBeNull();
    expect(console.error).toBe(originalConsoleError);
  });

  it("stays off the page view a link-only project doesn't show it on, even when opened", async () => {
    const hidden: Transport = { ...transport, access: async () => ({ show: false, review: "none" }) };
    act(() => {
      root.render(
        <TellfixProvider transport={hidden}>
          <HostControls />
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(buttons()).toEqual([]);
    act(() => hostClick("Report a problem"));
    await uiReady();
    expect(buttons()).toEqual([]);
  });

  it("shows its launcher at once, and takes it away if the transport then says no", async () => {
    let answer: (show: boolean) => void = () => {};
    const asking: Transport = {
      ...transport,
      access: () =>
        new Promise((resolve) => {
          answer = (show) => resolve({ show, review: "none" });
        }),
    };
    act(() => {
      root.render(
        <TellfixProvider transport={asking}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(buttons()).toEqual(["Send feedback"]);
    await act(async () => answer(false));
    await uiReady();
    expect(buttons()).toEqual([]);
  });

  it("holds its launcher back until the transport answers, when the transport says to", async () => {
    let answer: (show: boolean) => void = () => {};
    const holding: Transport = {
      ...transport,
      holdForAccess: () => true,
      access: () =>
        new Promise((resolve) => {
          answer = (show) => resolve({ show, review: show ? "valid" : "none" });
        }),
    };
    act(() => {
      root.render(
        <TellfixProvider transport={holding}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(buttons()).toEqual([]);
    await act(async () => answer(true));
    await uiReady();
    expect(buttons()).toEqual(["Send feedback"]);
  });

  it("doesn't tell a user who opted out that a report was fixed", async () => {
    const fixedReports = vi.fn(async () => ({ count: 1, message: null, dismiss: vi.fn() }));
    act(() => {
      root.render(
        <TellfixProvider transport={{ ...transport, fixedReports }}>
          <TellfixWidget optIn optInScope="pk_widget_fixed_opted_out" />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(fixedReports).not.toHaveBeenCalled();
    expect(shadow()?.querySelector('[role="status"]')).toBeNull();
  });

  it("takes the fixed notice down once the widget opens over it, for the rest of the page view", async () => {
    const dismiss = vi.fn();
    act(() => {
      root.render(
        <TellfixProvider transport={{ ...transport, fixedReports: async () => ({ count: 1, message: null, dismiss }) }}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await uiReady();
    expect(shadow()?.querySelector('[role="status"]')?.textContent).toContain("Fixed since you reported it");
    act(() => findButton("Send feedback")?.click());
    expect(shadow()?.querySelector('[role="status"]')).toBeNull();
    act(() => findButton("Close")?.click());
    expect(buttons()).toContain("Send feedback");
    expect(shadow()?.querySelector('[role="status"]')).toBeNull();
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("asks after fixed reports only on a page view that gets the widget", async () => {
    let answer: (show: boolean) => void = () => {};
    const dismiss = vi.fn();
    const fixedReports = vi.fn(async () => ({ count: 1, message: null, dismiss }));
    const holding: Transport = {
      ...transport,
      holdForAccess: () => true,
      access: () =>
        new Promise((resolve) => {
          answer = (show) => resolve({ show, review: "none" });
        }),
      fixedReports,
    };
    act(() => {
      root.render(
        <TellfixProvider transport={holding}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    await act(async () => answer(false));
    await uiReady();
    // Nothing asked, so nothing dismissed unseen: a later page view still tells.
    expect(fixedReports).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
    expect(shadow()?.querySelector('[role="status"]')).toBeNull();
  });

  it("opens from a host button anywhere under the provider, and closes again", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <HostControls />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });
    // manual trigger: no launcher of our own
    expect(buttons()).toEqual([]);
    expect(hostSees()).toBe("closed");

    act(() => hostClick("Report a problem"));
    await uiReady();
    expect(hostSees()).toBe("open");
    expect(buttons()).toContain("Close");
    expect(buttons().some((b) => b.startsWith("Screenshot"))).toBe(true);

    act(() => hostClick("Never mind"));
    expect(hostSees()).toBe("closed");
    expect(buttons()).toEqual([]);
  });

  it("starts a screenshot straight from a host's own control, skipping the chooser", async () => {
    function HostScreenshot() {
      const { start } = useTellfixWidget();
      return <button onClick={() => start("screenshot")}>Screenshot it</button>;
    }
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <HostControls />
          <HostScreenshot />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });

    act(() => hostClick("Screenshot it"));
    await uiReady();
    expect(hostSees()).toBe("open");
    // The markup toolbar, not the chooser's two options.
    expect(buttons()).toContain("Select");
    expect(buttons()).toContain("Next");
    expect(buttons().some((b) => b.startsWith("Screenshot"))).toBe(false);
  });

  it('opens a feature request from a host\'s start("feature") and sends it as one', async () => {
    const sent: Report[] = [];
    const capturing: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "f1" };
      },
    };
    function HostIdea() {
      const { start } = useTellfixWidget();
      return <button onClick={() => start("feature")}>Request a feature</button>;
    }
    act(() => {
      root.render(
        <TellfixProvider transport={capturing}>
          <HostIdea />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });

    act(() => hostClick("Request a feature"));
    await uiReady();
    // the form, not the chooser
    expect(buttons().some((b) => b.startsWith("Screenshot"))).toBe(false);
    // the mic asks for an idea, not a bug
    expect(shadow()?.textContent).toContain("Or say it out loud");
    expect(shadow()?.textContent).not.toContain("Say what went wrong");
    const send = () => findButton("Send idea");
    expect(send()?.disabled).toBe(false);
    act(() => send()?.click());
    expect(sent).toHaveLength(0);
    expect(shadow()?.textContent).toContain("Describe your idea or record a voice note.");

    act(() => typeInto(shadow()!.querySelector("textarea")!, "Export invoices to CSV"));
    expect(shadow()?.textContent).not.toContain("Describe your idea or record a voice note.");
    act(() => findButton("Important")?.click());
    expect(findButton("Important")?.getAttribute("aria-pressed")).toBe("true");
    expect(send()?.disabled).toBe(false);

    await act(async () => send()?.click());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "feature", importance: "important", text: "Export invoices to CSV" });
    expect(sent[0]?.screenshot).toBeUndefined();
    expect(shadow()?.textContent).toContain("Thanks! Your idea was sent.");
  });

  it("offers Suggest a feature in the chooser, unless featureRequests is off", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <HostControls />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });
    act(() => hostClick("Report a problem"));
    await uiReady();
    act(() => findButton("Suggest a feature")?.click());
    expect(shadow()?.querySelector("textarea")?.getAttribute("aria-label")).toBe("Your idea");

    act(() => hostClick("Never mind"));
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <HostControls />
          <TellfixWidget trigger="manual" featureRequests={false} />
        </TellfixProvider>,
      );
    });
    act(() => hostClick("Report a problem"));
    await uiReady();
    expect(buttons().some((b) => b.startsWith("Screenshot"))).toBe(true);
    expect(buttons().some((b) => b.startsWith("Suggest a feature"))).toBe(false);
  });

  it("keeps its clicks from the host page, so the host's open menus stay open", async () => {
    let outsideClicks = 0;
    const closeMenusOnOutsideClick = () => {
      outsideClicks += 1;
    };
    document.addEventListener("mousedown", closeMenusOnOutsideClick);
    try {
      act(() => {
        root.render(
          <TellfixProvider transport={transport}>
            <HostControls />
            <TellfixWidget trigger="manual" />
          </TellfixProvider>,
        );
      });
      act(() => hostClick("Report a problem"));
      await uiReady();

      const close = shadow()?.querySelector<HTMLButtonElement>('[aria-label="Close"]');
      act(() => {
        close?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, composed: true }));
      });
      expect(outsideClicks).toBe(0);

      // The widget's own buttons still work, and the host page still hears its own clicks.
      act(() => close?.click());
      expect(hostSees()).toBe("closed");
      container.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      expect(outsideClicks).toBe(1);
    } finally {
      document.removeEventListener("mousedown", closeMenusOnOutsideClick);
    }
  });

  it("with optIn, keeps our launcher hidden until the user opts in, and remembers the choice", async () => {
    const choice = optInChoice("pk_widget_opt_in");
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <HostControls />
          <TellfixWidget optIn optInScope="pk_widget_opt_in" />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(buttons()).toEqual([]);

    act(() => choice.enable());
    await uiReady();
    expect(buttons()).toEqual(["Send feedback"]);
    expect(localStorage.getItem("tellfix:opt-in:pk_widget_opt_in")).toBe("on");

    // opting out hides it, and closes the widget the user had open
    act(() => shadow()?.querySelector<HTMLButtonElement>('[aria-label="Send feedback"]')?.click());
    await uiReady();
    expect(hostSees()).toBe("open");
    act(() => choice.disable());
    expect(hostSees()).toBe("closed");
    expect(buttons()).toEqual([]);

    // the host's own button still opens it while opted out
    act(() => hostClick("Report a problem"));
    expect(hostSees()).toBe("open");
    expect(buttons()).toContain("Close");
  });

  it("with optIn, shows our launcher at once to a user who opted in on an earlier visit", async () => {
    localStorage.setItem("tellfix:opt-in:pk_widget_returning", "on");
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget optIn optInScope="pk_widget_returning" />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(buttons()).toEqual(["Send feedback"]);
  });

  it("with optIn, takes ?tellfix=on from the address, unless optInLink is off", async () => {
    window.history.replaceState(null, "", "/?tellfix=on");
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget optIn optInLink={false} optInScope="pk_widget_link_off" />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(buttons()).toEqual([]);
    expect(location.search).toBe("?tellfix=on");

    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget optIn optInScope="pk_widget_link_on" />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(buttons()).toEqual(["Send feedback"]);
    expect(location.search).toBe("");
    expect(optInChoice("pk_widget_link_on").isEnabled()).toBe(true);
  });

  it("without optIn, shows our launcher whatever the stored choice", async () => {
    optInChoice("pk_widget_no_opt_in").disable();
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget optInScope="pk_widget_no_opt_in" />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(buttons()).toEqual(["Send feedback"]);
  });

  it("reports open when the user opens it from our launcher", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <HostControls />
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    act(() => shadow()?.querySelector<HTMLButtonElement>('[aria-label="Send feedback"]')?.click());
    await uiReady();
    expect(hostSees()).toBe("open");

    act(() => shadow()?.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click());
    expect(hostSees()).toBe("closed");
    expect(buttons()).toEqual(["Send feedback"]);
  });

  it("gets its keys past a host modal's focus trap (#100)", async () => {
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.appendChild(modal);
    const cancelled: string[] = [];
    // The usual trap: cancel Space, Enter and Tab aimed outside its modal.
    // A careful one also lets other dialogs through; a host can use ours.
    const trap = (exempt: (e: KeyboardEvent) => boolean) => (e: KeyboardEvent) => {
      if (e.target instanceof Node && modal.contains(e.target)) return;
      if (exempt(e)) return;
      if ([" ", "Enter", "Tab"].includes(e.key)) {
        e.preventDefault();
        cancelled.push(e.key);
      }
    };
    const inAnotherDialog = trap(
      (e) => e.target instanceof Element && e.target.closest('[aria-modal="true"]') !== null,
    );
    const viaHelper = trap(isTellfixEvent);
    try {
      act(() => {
        root.render(
          <TellfixProvider transport={transport}>
            <HostControls />
            <TellfixWidget trigger="manual" />
          </TellfixProvider>,
        );
      });
      const host = document.getElementById(TELLFIX_HOST_ID);
      expect(host?.getAttribute("aria-modal")).toBeNull();

      act(() => hostClick("Report a problem"));
      await uiReady();
      expect(host?.getAttribute("role")).toBe("dialog");
      expect(host?.getAttribute("aria-modal")).toBe("true");

      const press = (key: string) => {
        const target = shadow()?.querySelector("button");
        const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, composed: true });
        target?.dispatchEvent(ev);
        return ev;
      };
      for (const listener of [inAnotherDialog, viaHelper]) {
        document.addEventListener("keydown", listener, true);
        press(" ");
        press("Enter");
        press("Tab");
        document.removeEventListener("keydown", listener, true);
      }
      expect(cancelled).toEqual([]);

      // The helper still says no to the host's own keys, even after dispatch.
      const outside = new KeyboardEvent("keydown", { key: " ", bubbles: true });
      container.dispatchEvent(outside);
      expect(isTellfixEvent(outside)).toBe(false);
      expect(isTellfixEvent(press("x"))).toBe(true);

      act(() => hostClick("Never mind"));
      expect(host?.hasAttribute("role")).toBe(false);
      expect(host?.hasAttribute("aria-modal")).toBe(false);
    } finally {
      modal.remove();
    }
  });

  it("is already a dialog when the composer takes focus after a recording", async () => {
    // jsdom's Blob has no stream(); take the session's uncompressed path.
    vi.stubGlobal("CompressionStream", undefined);
    function HostRecord() {
      const { start } = useTellfixWidget();
      return <button onClick={() => start("record")}>Record it</button>;
    }
    // What a host's focusin trap would see as focus lands in the widget.
    const seen: (string | null)[] = [];
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof Element && e.target.id === TELLFIX_HOST_ID) {
        seen.push(e.target.getAttribute("aria-modal"));
      }
    };
    document.addEventListener("focusin", onFocusIn, true);
    try {
      act(() => {
        root.render(
          <TellfixProvider transport={transport}>
            <HostRecord />
            <TellfixWidget trigger="manual" />
          </TellfixProvider>,
        );
      });
      act(() => hostClick("Record it"));
      await uiReady();
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      // Recording: the user works in the host page, so not a dialog.
      expect(document.getElementById(TELLFIX_HOST_ID)?.hasAttribute("aria-modal")).toBe(false);

      const stop = Array.from(shadow()?.querySelectorAll("button") ?? []).find((b) => b.textContent?.includes("Stop"));
      await act(async () => {
        stop?.click();
        await new Promise((resolve) => setTimeout(resolve, 300));
      });

      expect(shadow()?.activeElement?.tagName).toBe("TEXTAREA");
      expect(seen).not.toHaveLength(0);
      expect(seen.every((v) => v === "true")).toBe(true);
    } finally {
      document.removeEventListener("focusin", onFocusIn, true);
      vi.unstubAllGlobals();
    }
  });

  it("plays back the voice a recording caught, and a deleted one stays out of the report", async () => {
    vi.stubGlobal("CompressionStream", undefined);
    const sent: Report[] = [];
    const capturing: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "rec1" };
      },
    };
    const made: string[] = [];
    const revoked: string[] = [];
    const { createObjectURL, revokeObjectURL } = URL;
    Object.assign(URL, {
      createObjectURL: () => {
        made.push(`blob:rec-${made.length + 1}`);
        return made.at(-1);
      },
      revokeObjectURL: (url: string) => revoked.push(url),
    });
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    function HostRecord() {
      const { start } = useTellfixWidget();
      return <button onClick={() => start("record")}>Record it</button>;
    }
    try {
      act(() => {
        root.render(
          <TellfixProvider transport={capturing}>
            <HostRecord />
            <TellfixWidget trigger="manual" />
          </TellfixProvider>,
        );
      });
      act(() => hostClick("Record it"));
      await uiReady();
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      const stop = Array.from(shadow()?.querySelectorAll("button") ?? []).find((b) => b.textContent?.includes("Stop"));
      await act(async () => {
        stop?.click();
        await new Promise((resolve) => setTimeout(resolve, 300));
      });

      expect(shadow()?.textContent).toContain("Session recorded with voice");
      const audio = shadow()?.querySelector("audio");
      const voiceUrl = audio?.getAttribute("src");
      expect(voiceUrl).toMatch(/^blob:rec-/);
      expect(findButton("Play voice note")).toBeDefined();

      act(() => findButton("Delete voice note")?.click());
      expect(pause).toHaveBeenCalled();
      expect(revoked).toContain(voiceUrl);
      expect(shadow()?.querySelector("audio")).toBeNull();
      expect(shadow()?.textContent).not.toContain("with voice");
      expect(findButton("Record a voice note")).toBeDefined();

      const textarea = shadow()?.querySelector<HTMLTextAreaElement>("textarea");
      act(() => typeInto(textarea!, "Typed instead"));
      await act(async () => {
        findButton("Send")?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(sent).toHaveLength(1);
      expect(sent[0]?.text).toBe("Typed instead");
      expect(sent[0]?.session).toBeDefined();
      expect(sent[0]?.audio).toBeUndefined();
    } finally {
      pause.mockRestore();
      Object.assign(URL, { createObjectURL, revokeObjectURL });
    }
  });

  it("lets go of the recording's voice when the report is sent or the widget unmounts", async () => {
    vi.stubGlobal("CompressionStream", undefined);
    const made: string[] = [];
    const revoked: string[] = [];
    const { createObjectURL, revokeObjectURL } = URL;
    Object.assign(URL, {
      createObjectURL: () => {
        made.push(`blob:rec-${made.length + 1}`);
        return made.at(-1);
      },
      revokeObjectURL: (url: string) => revoked.push(url),
    });
    function HostRecord() {
      const { start } = useTellfixWidget();
      return <button onClick={() => start("record")}>Record it</button>;
    }
    const record = async () => {
      act(() => hostClick("Record it"));
      await uiReady();
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      const stop = Array.from(shadow()?.querySelectorAll("button") ?? []).find((b) => b.textContent?.includes("Stop"));
      await act(async () => {
        stop?.click();
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      return shadow()?.querySelector("audio")?.getAttribute("src");
    };
    try {
      act(() => {
        root.render(
          <TellfixProvider transport={transport}>
            <HostRecord />
            <TellfixWidget trigger="manual" />
          </TellfixProvider>,
        );
      });
      const first = await record();
      expect(first).toMatch(/^blob:rec-/);
      await act(async () => {
        findButton("Send")?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(revoked).toContain(first);

      act(() => findButton("Close")?.click());
      const second = await record();
      expect(second).toMatch(/^blob:rec-/);
      expect(revoked).not.toContain(second);
      act(() => root.unmount());
      expect(revoked).toContain(second);
      root = createRoot(container);
    } finally {
      Object.assign(URL, { createObjectURL, revokeObjectURL });
    }
  });
});

describe("reporter contact privacy", () => {
  const email = () => shadow()!.querySelector<HTMLInputElement>('input[type="email"]')!;
  const name = () => shadow()!.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
  const scope = "pk_contact";

  function renderContact(project: string, identity?: { id: string; name?: string }, destination = transport) {
    act(() => {
      root.render(
        <TellfixProvider transport={destination} identity={identity}>
          <HostControls />
          <TellfixWidget trigger="manual" optInScope={project} emailCapture="optional" nameCapture />
        </TellfixProvider>,
      );
    });
  }

  async function startIdea() {
    act(() => hostClick("Report a problem"));
    await uiReady();
    act(() => findButton("Suggest a feature")?.click());
  }

  beforeEach(() => {
    saveReporterEmail("guest@example.org", scope);
    saveReporterName("Guest", scope);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("resets an open form for each account and never saves its details as guest defaults", async () => {
    const sent: Report[] = [];
    const destination: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "idea" };
      },
    };
    renderContact(scope, undefined, destination);
    await startIdea();
    expect(email().value).toBe("guest@example.org");
    expect(name().value).toBe("Guest");
    act(() => typeInto(shadow()!.querySelector("textarea")!, "Export invoices"));

    renderContact(scope, { id: "a" }, destination);
    expect(email().value).toBe("");
    expect(name().value).toBe("");
    act(() => typeInto(email(), "a@example.org"));
    act(() => typeInto(name(), "Alice"));
    renderContact(scope, { id: "b" }, destination);
    expect(email().value).toBe("");
    expect(name().value).toBe("");
    renderContact(scope, { id: "b", name: "Bob" }, destination);
    expect(name()).toBeNull();
    expect(email().value).toBe("");
    act(() => typeInto(email(), "b@example.org"));
    await act(async () => findButton("Send idea")?.click());
    expect(sent[0]?.metadata.identity).toEqual({ id: "b", name: "Bob", email: "b@example.org" });
    expect(loadReporterEmail(scope)).toBe("guest@example.org");
    expect(loadReporterName(scope)).toBe("Guest");
  });

  it("uses the current project on an open form and forgets explicitly cleared guest details", async () => {
    renderContact(scope);
    await startIdea();
    act(() => typeInto(email(), "unsent@example.org"));
    renderContact("pk_other");
    expect(email().value).toBe("");
    expect(name().value).toBe("");
    renderContact(scope);
    expect(email().value).toBe("guest@example.org");
    expect(name().value).toBe("Guest");
    act(() => typeInto(email(), ""));
    act(() => typeInto(name(), ""));
    act(() => typeInto(shadow()!.querySelector("textarea")!, "Export invoices"));
    await act(async () => findButton("Send idea")?.click());
    expect(loadReporterEmail(scope)).toBe("");
    expect(loadReporterName(scope)).toBe("");
  });

  it("keeps guest details private while checking a named review link and after it resolves", async () => {
    let finish!: () => void;
    const destination: Transport = {
      send: transport.send,
      access: () =>
        new Promise((resolve) => {
          finish = () => resolve({ show: true, review: "valid", reviewer: { name: "Reviewer" } });
        }),
    };
    renderContact(scope, undefined, destination);
    await startIdea();
    expect(email().value).toBe("");
    expect(name().value).toBe("");
    await act(async () => finish());
    expect(email().value).toBe("");
    expect(name()).toBeNull();
    act(() => typeInto(shadow()!.querySelector("textarea")!, "Add CSV"));
    act(() => typeInto(email(), "reviewer@example.org"));
    await act(async () => findButton("Send idea")?.click());
    expect(loadReporterEmail(scope)).toBe("guest@example.org");
    expect(loadReporterName(scope)).toBe("Guest");
  });
});

describe("TellfixWidget flow", () => {
  /** A host button that calls `start(mode)` for each mode, in one click. */
  function HostStart({ modes, label }: { modes: ("screenshot" | "record" | "feature")[]; label: string }) {
    const { start } = useTellfixWidget();
    return <button onClick={() => modes.forEach((m) => start(m))}>{label}</button>;
  }
  const settle = (ms = 0) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

  it("puts a report with the user's work in it away on the host's close(), and brings it back on open()", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <HostControls />
          <HostStart modes={["feature"]} label="Idea" />
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    const textarea = () => shadow()?.querySelector<HTMLTextAreaElement>("textarea");
    const visibleTextarea = () => {
      const el = textarea();
      return el && !el.closest("[hidden]") ? el : null;
    };

    // A bug report's screenshot alone is the flow's, not the user's: close() throws it out.
    act(() => findButton("Send feedback")?.click());
    await uiReady();
    act(() => findButton("Screenshot")?.click());
    act(() => findButton("Next")?.click());
    expect(findButton("Send")).toBeDefined();
    act(() => hostClick("Never mind"));
    expect(hostSees()).toBe("closed");
    act(() => hostClick("Report a problem"));
    expect(findButton("Screenshot")).toBeDefined();
    expect(textarea()).toBeFalsy();

    // Words typed: close() puts the composer away, the launcher comes back...
    act(() => findButton("Screenshot")?.click());
    act(() => findButton("Next")?.click());
    act(() => findButton("Prefer to type?")?.click());
    act(() => typeInto(textarea()!, "Checkout button stays disabled"));
    act(() => hostClick("Never mind"));
    expect(hostSees()).toBe("closed");
    expect(visibleTextarea()).toBeNull();
    expect(buttons()).toContain("Send feedback");
    expect(document.getElementById("tellfix-widget")?.getAttribute("role")).toBeNull();

    // ...and open(), even a start(mode), brings it back as it was.
    act(() => hostClick("Idea"));
    expect(hostSees()).toBe("open");
    expect(visibleTextarea()?.value).toBe("Checkout button stays disabled");
    expect(shadow()?.textContent).toContain("Send feedback");

    // The user's own Close prompts to confirm discard, and confirming throws it away.
    act(() => findButton("Close")?.click());
    expect(findButton("Discard")).toBeDefined();
    act(() => findButton("Discard")?.click());
    expect(hostSees()).toBe("closed");
    act(() => hostClick("Report a problem"));
    expect(findButton("Screenshot")).toBeDefined();
    expect(textarea()).toBeFalsy();

    // The same for an idea.
    act(() => findButton("Suggest a feature")?.click());
    act(() => typeInto(textarea()!, "Add keyboard shortcuts"));
    act(() => hostClick("Never mind"));
    expect(visibleTextarea()).toBeNull();
    act(() => hostClick("Report a problem"));
    expect(visibleTextarea()?.value).toBe("Add keyboard shortcuts");
  });

  it("starts one report when a host calls start() twice in one tick", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <HostControls />
          <HostStart modes={["screenshot", "record"]} label="Both" />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });
    // the UI loaded and listening, on the chooser
    act(() => hostClick("Report a problem"));
    await uiReady();
    act(() => hostClick("Both"));
    // the markup the first asked for, not a recording started over it
    expect(buttons()).toContain("Next");
    expect(findButton("Stop")).toBeUndefined();
  });

  it("brings a failed send back to the form, as it was, to try again", async () => {
    const sent: Report[] = [];
    let attempts = 0;
    const flaky: Transport = {
      send: async (report) => {
        attempts += 1;
        if (attempts === 1) throw new Error("Offline");
        sent.push(report);
        return { id: "f2" };
      },
    };
    act(() => {
      root.render(
        <TellfixProvider transport={flaky}>
          <HostControls />
          <HostStart modes={["feature"]} label="Idea" />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });
    act(() => hostClick("Idea"));
    await uiReady();
    act(() => typeInto(shadow()!.querySelector("textarea")!, "Bulk export"));
    await act(async () => findButton("Send idea")?.click());

    expect(shadow()?.textContent).toContain("Offline");
    expect(findButton("Dismiss")).toBeDefined();
    act(() => findButton("Try again")?.click());
    expect(shadow()?.querySelector("textarea")?.value).toBe("Bulk export");

    await act(async () => findButton("Send idea")?.click());
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBe("Bulk export");
    expect(shadow()?.textContent).toContain("Thanks! Your idea was sent.");
  });

  it("says when to try again after too many reports, and keeps the report for it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "Too many reports. Try again later.", retryAfter: 120 }), {
            status: 429,
            headers: { "Retry-After": "120" },
          }),
      ),
    );
    act(() => {
      root.render(
        <TellfixProvider transport={tellfixTransport({ endpoint: "http://x/ingest", projectKey: "pk_x" })}>
          <HostStart modes={["feature"]} label="Idea" />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });
    act(() => hostClick("Idea"));
    await uiReady();
    act(() => typeInto(shadow()!.querySelector("textarea")!, "Bulk export"));
    await act(async () => findButton("Send idea")?.click());

    expect(shadow()?.textContent).toContain("Too many reports were sent just now. Try again in 2 minutes.");
    act(() => findButton("Try again")?.click());
    expect(shadow()?.querySelector("textarea")?.value).toBe("Bulk export");
  });

  it("turns the sending panel into the sent one, rather than putting up a new one", async () => {
    let finish: (id: string) => void = () => {};
    const slow: Transport = {
      send: () => new Promise((resolve) => (finish = (id) => resolve({ id }))),
    };
    act(() => {
      root.render(
        <TellfixProvider transport={slow}>
          <HostStart modes={["feature"]} label="Idea" />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });
    act(() => hostClick("Idea"));
    await uiReady();
    act(() => typeInto(shadow()!.querySelector("textarea")!, "Dark mode"));
    await act(async () => findButton("Send idea")?.click());
    const panel = () =>
      // every corner panel carries panelClass(), which ends in this
      Array.from(shadow()?.querySelectorAll(".overscroll-contain") ?? []).find((el) => !el.closest("[hidden]"));
    const sending = panel();
    expect(sending?.textContent).toContain("Sending");

    finish("f3");
    await settle();
    // the same element, changing its words in place
    expect(panel()).toBe(sending);
    expect(sending?.textContent).toContain("Thanks! Your idea was sent.");
  });

  it("stops an upload waiting for Retry-After when the host closes the widget", async () => {
    const { send } = tellfixTransport({ endpoint: "http://x/ingest", projectKey: "pk_x" });
    act(() => {
      root.render(
        <TellfixProvider transport={{ send }}>
          <HostControls />
          <HostStart modes={["feature"]} label="Idea" />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });
    act(() => hostClick("Idea"));
    await uiReady();
    act(() => typeInto(shadow()!.querySelector("textarea")!, "Dark mode"));
    vi.useFakeTimers();
    try {
      const upload = vi.fn(async () => new Response("busy", { status: 503, headers: { "Retry-After": "2" } }));
      vi.stubGlobal("fetch", upload);
      await act(async () => findButton("Send idea")?.click());
      expect(upload).toHaveBeenCalledTimes(1);
      expect(shadow()?.textContent).toContain("Sending");

      act(() => hostClick("Never mind"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(upload).toHaveBeenCalledTimes(1);
      expect(hostSees()).toBe("closed");
      expect(buttons()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays closed when a send the host closed over finishes late", async () => {
    let finish: (id: string) => void = () => {};
    const slow: Transport = {
      send: () => new Promise((resolve) => (finish = (id) => resolve({ id }))),
    };
    act(() => {
      root.render(
        <TellfixProvider transport={slow}>
          <HostControls />
          <HostStart modes={["feature"]} label="Idea" />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });
    act(() => hostClick("Idea"));
    await uiReady();
    act(() => typeInto(shadow()!.querySelector("textarea")!, "Dark mode"));
    await act(async () => findButton("Send idea")?.click());
    expect(shadow()?.textContent).toContain("Sending");

    act(() => hostClick("Never mind"));
    finish("late");
    await settle();
    expect(hostSees()).toBe("closed");
    expect(buttons()).toEqual([]);

    // and opening again starts fresh, not on the late "sent"
    act(() => hostClick("Report a problem"));
    expect(hostSees()).toBe("open");
    expect(buttons().some((b) => b.startsWith("Screenshot"))).toBe(true);
    expect(shadow()?.textContent).not.toContain("Thanks");
  });

  it("shows the recording finishing, then the composer", async () => {
    vi.stubGlobal("CompressionStream", undefined);
    try {
      act(() => {
        root.render(
          <TellfixProvider transport={transport}>
            <HostStart modes={["record"]} label="Record it" />
            <TellfixWidget trigger="manual" />
          </TellfixProvider>,
        );
      });
      act(() => hostClick("Record it"));
      await uiReady();
      await settle(50);

      act(() => findButton("Stop")?.click());
      expect(shadow()?.textContent).toContain("Finishing the recording");
      expect(findButton("Stop")).toBeUndefined();

      await settle(300);
      expect(shadow()?.textContent).not.toContain("Finishing the recording");
      expect(findButton("Send")).toBeDefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says straight away when the recorder can't load, with nothing to retry", async () => {
    const offline = () => Promise.reject(new Error("Couldn't load widget-capture.js"));
    act(() => {
      root.render(
        <TellfixProvider transport={transport} loader={{ recorder: offline, rasteriser: offline }}>
          <HostControls />
          <HostStart modes={["record"]} label="Record it" />
          <TellfixWidget trigger="manual" />
        </TellfixProvider>,
      );
    });
    saveStoredDraft("default", { kind: "feature", text: "Export CSV" });
    act(() => hostClick("Record it"));
    await uiReady();
    await settle();

    expect(shadow()?.textContent).toContain("Couldn't load widget-capture.js");
    expect(findButton("Try again")).toBeUndefined();
    act(() => findButton("Dismiss")?.click());
    expect(hostSees()).toBe("closed");
    expect(loadStoredDraft("default", "feature")?.text).toBe("Export CSV");
  });
});

describe("TellfixWidget keyboard focus and Escape layering", () => {
  const pressKey = (target: EventTarget | null | undefined, key: string, opts: KeyboardEventInit = {}) => {
    const ev = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      composed: true,
      ...opts,
    });
    act(() => {
      target?.dispatchEvent(ev);
    });
    return ev;
  };

  const settle = (ms = 0) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

  const must = <T,>(value: T | null | undefined, label = "element"): T => {
    if (value == null) throw new Error(`Expected ${label} to exist`);
    return value;
  };

  it("moves focus from floating Launcher into Chooser, traps Tab/Shift+Tab, and restores focus on Escape and Close", async () => {
    const hostButton = document.createElement("button");
    hostButton.textContent = "Host button";
    container.appendChild(hostButton);

    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    const launcher = must(findButton("Send feedback"), "launcher");
    launcher.focus();
    expect(shadow()?.activeElement).toBe(launcher);

    act(() => launcher.click());
    await uiReady();
    const closeBtn = must(findButton("Close"), "Close button");
    const lastLink = must(shadow()?.querySelector<HTMLAnchorElement>("a[href]"), "footer link");
    expect(shadow()?.activeElement).toBe(closeBtn);

    // Shift+Tab from first wraps to last tabbable inside Chooser.
    const shiftTab = pressKey(closeBtn, "Tab", { shiftKey: true });
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(shadow()?.activeElement).toBe(lastLink);

    // Tab from last wraps back to first tabbable inside Chooser.
    const tab = pressKey(lastLink, "Tab");
    expect(tab.defaultPrevented).toBe(true);
    expect(shadow()?.activeElement).toBe(closeBtn);

    // focusin guard pulls stray host focus back into the modal.
    act(() => hostButton.focus());
    expect(shadow()?.activeElement).not.toBeNull();
    expect(document.activeElement).toBe(document.getElementById(TELLFIX_HOST_ID));

    // Escape closes Chooser and restores focus to the remounted Launcher.
    pressKey(shadow()?.activeElement, "Escape");
    const remountedLauncher = must(findButton("Send feedback"), "remounted launcher");
    expect(shadow()?.activeElement).toBe(remountedLauncher);

    // Opening again and clicking Close also restores focus to Launcher.
    act(() => remountedLauncher.click());
    expect(shadow()?.activeElement).toBe(findButton("Close"));
    act(() => findButton("Close")?.click());
    expect(shadow()?.activeElement).toBe(findButton("Send feedback"));
  });

  it("focuses an interactive control in screenshot Composer and traps Tab inside it", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    act(() => findButton("Send feedback")?.click());
    await uiReady();
    act(() => findButton("Screenshot")?.click());
    // MarkupOverlay is open and focus moved into its toolbar.
    expect(shadow()?.activeElement?.tagName).toBe("BUTTON");

    // Advance to Composer (screenshot flow where typing starts false).
    act(() => findButton("Next")?.click());
    const active = shadow()?.activeElement as HTMLElement | null;
    expect(active).not.toBeNull();
    expect(active?.getAttribute("aria-label")).toBe("Record a voice note");

    // Tab wraps from Send (last) to Close (first) inside Composer.
    const sendBtn = must(findButton("Send"), "Send button");
    const closeBtn = must(findButton("Close"), "Close button");
    sendBtn.focus();
    pressKey(sendBtn, "Tab");
    expect(shadow()?.activeElement).toBe(closeBtn);

    // Escape closes Composer and restores focus to Launcher.
    pressKey(closeBtn, "Escape");
    expect(shadow()?.activeElement).toBe(findButton("Send feedback"));
  });

  it("handles Escape across MarkupOverlay popover, bug flow, and feature flow, and refocuses unhidden FeatureComposer", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    // Bug flow: MarkupOverlay -> open colour popover -> Escape closes popover only -> Escape closes widget.
    act(() => findButton("Send feedback")?.click());
    await uiReady();
    act(() => findButton("Screenshot")?.click());
    const colourBtn = must(findButton("Colour"), "Colour button");
    act(() => colourBtn.click());
    expect(colourBtn.getAttribute("aria-expanded")).toBe("true");

    pressKey(shadow()?.activeElement, "Escape");
    expect(colourBtn.getAttribute("aria-expanded")).toBe("false");
    expect(shadow()?.activeElement).toBe(colourBtn);
    expect(findButton("Next")).toBeDefined();

    // Second Escape cancels bug MarkupOverlay back to idle + Launcher focus.
    pressKey(colourBtn, "Escape");
    expect(shadow()?.activeElement).toBe(findButton("Send feedback"));

    // Feature flow: FeatureComposer -> Add a screenshot -> Escape returns to FeatureComposer and focuses textarea.
    act(() => findButton("Send feedback")?.click());
    act(() => findButton("Suggest a feature")?.click());
    const textarea = must(shadow()?.querySelector<HTMLTextAreaElement>("textarea"), "textarea");
    expect(shadow()?.activeElement).toBe(textarea);
    act(() => typeInto(textarea, "Keyboard shortcuts"));
    pressKey(textarea, "Escape");
    expect(findButton("Keep editing")).toBeDefined();

    act(() => findButton("Add a screenshot")?.click());
    expect(findButton("Keep editing")).toBeUndefined();
    expect(findButton("Next")).toBeDefined();
    // Hidden FeatureComposer textarea is not focused while marking.
    expect(shadow()?.activeElement).not.toBe(textarea);

    // Escape in feature markup drops screenshot and returns focus to the unhidden textarea.
    pressKey(shadow()?.activeElement, "Escape");
    expect(findButton("Next")).toBeUndefined();
    expect(shadow()?.activeElement).toBe(textarea);
    expect(textarea.value).toBe("Keyboard shortcuts");

    // Escape on dirty FeatureComposer opens discard confirmation; Discard closes the widget.
    pressKey(textarea, "Escape");
    expect(shadow()?.activeElement).toBe(findButton("Keep editing"));
    act(() => findButton("Discard")?.click());
    expect(shadow()?.activeElement).toBe(findButton("Send feedback"));
  });

  it("refocuses the unhidden form on Result Try again, ignores Escape while submitting, and routes retryable Result error Escape back to the form", async () => {
    let failSend: (err: Error) => void = () => {};
    const controlled: Transport = {
      send: () => new Promise((_, reject) => (failSend = reject)),
    };
    act(() => {
      root.render(
        <TellfixProvider transport={controlled}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    act(() => findButton("Send feedback")?.click());
    await uiReady();
    act(() => findButton("Suggest a feature")?.click());
    const textarea = must(shadow()?.querySelector<HTMLTextAreaElement>("textarea"), "textarea");
    act(() => typeInto(textarea, "Retry focus check"));
    await act(async () => findButton("Send idea")?.click());

    // Loading state has no buttons; focus lands on the tabindex=-1 Result panel.
    expect(shadow()?.textContent).toContain("Sending");
    expect((shadow()?.activeElement as HTMLElement | null)?.getAttribute("tabindex")).toBe("-1");

    // Escape is a no-op during submitting.
    pressKey(shadow()?.activeElement, "Escape");
    expect(shadow()?.textContent).toContain("Sending");

    // Error state moves focus to Try again button.
    failSend(new Error("Network down"));
    await settle();
    expect(shadow()?.activeElement).toBe(findButton("Try again"));

    // Try again unhides FeatureComposer and returns focus to its textarea.
    act(() => findButton("Try again")?.click());
    expect(shadow()?.activeElement).toBe(textarea);

    // Submit again, fail, and press Escape on retryable error -> restores form with draft intact.
    await act(async () => findButton("Send idea")?.click());
    failSend(new Error("Still down"));
    await settle();
    pressKey(shadow()?.activeElement, "Escape");
    expect(shadow()?.activeElement).toBe(textarea);
    expect(textarea.value).toBe("Retry focus check");
    expect(shadow()?.textContent).not.toContain("Still down");

    // Dismissing via Dismiss button prompts inline; Discard clears and restores focus to Launcher.
    await act(async () => findButton("Send idea")?.click());
    failSend(new Error("Still down"));
    await settle();
    act(() => findButton("Dismiss")?.click());
    expect(shadow()?.activeElement).toBe(findButton("Keep editing"));
    act(() => findButton("Discard")?.click());
    expect(shadow()?.activeElement).toBe(findButton("Send feedback"));
  });

  it("leaves the page usable while the success panel waits, and starts the next report from it", async () => {
    const field = document.createElement("input");
    document.body.appendChild(field);
    let ui: ReturnType<typeof useTellfixWidget> | undefined;
    function Grab() {
      const widget = useTellfixWidget();
      useEffect(() => {
        ui = widget;
      });
      return null;
    }
    try {
      act(() => {
        root.render(
          <TellfixProvider transport={transport}>
            <Grab />
            <TellfixWidget trigger="manual" />
          </TellfixProvider>,
        );
      });
      const box = () => shadow()?.querySelector<HTMLTextAreaElement>("textarea") ?? null;
      const send = async (text: string) => {
        await uiReady();
        act(() => typeInto(must(box(), "textarea"), text));
        await act(async () => findButton("Send idea")?.click());
        await settle();
        expect(shadow()?.textContent).toContain("Thanks! Your idea was sent.");
      };
      const host = must(document.getElementById("tellfix-widget"), "host");

      act(() => ui?.start("feature"));
      await uiReady();
      expect(host.getAttribute("aria-modal")).toBe("true");
      await send("First");

      // Still named for a screen reader, but no longer in the way.
      expect(host.getAttribute("role")).toBe("dialog");
      expect(host.getAttribute("aria-modal")).toBeNull();
      act(() => field.focus());
      expect(document.activeElement).toBe(field);

      // The host's own button starts afresh, with nothing left of the last one.
      act(() => ui?.start("feature"));
      expect(shadow()?.textContent).not.toContain("Thanks!");
      expect(box()?.value).toBe("");
      await send("Second");
      act(() => ui?.open());
      expect(shadow()?.textContent).not.toContain("Thanks!");
      expect(findButton("Suggest a feature")).toBeDefined();

      // Closed after going back to the page, it leaves focus there.
      act(() => ui?.start("feature"));
      await send("Third");
      act(() => field.focus());
      act(() => ui?.close());
      expect(ui?.isOpen).toBe(false);
      expect(document.activeElement).toBe(field);
    } finally {
      field.remove();
    }
  });

  it("keeps the success dialog open past 3000ms and restores focus to a manual host trigger (even inside a host shadow root) on Close or Escape", async () => {
    const hostShadowEl = document.createElement("div");
    const hostShadow = hostShadowEl.attachShadow({ mode: "open" });
    const nestedTrigger = document.createElement("button");
    nestedTrigger.textContent = "Nested open";
    hostShadow.appendChild(nestedTrigger);
    document.body.appendChild(hostShadowEl);

    function BindNestedTrigger() {
      const { start } = useTellfixWidget();
      useEffect(() => {
        const onClick = () => start("feature");
        nestedTrigger.addEventListener("click", onClick);
        return () => nestedTrigger.removeEventListener("click", onClick);
      }, [start]);
      return null;
    }

    vi.useFakeTimers();
    try {
      act(() => {
        root.render(
          <TellfixProvider transport={transport}>
            <BindNestedTrigger />
            <TellfixWidget trigger="manual" />
          </TellfixProvider>,
        );
      });
      await act(async () => {
        await import("./widget-ui.tsx");
        vi.advanceTimersByTime(0);
      });

      nestedTrigger.focus();
      expect(hostShadow.activeElement).toBe(nestedTrigger);

      act(() => nestedTrigger.click());
      await act(async () => {
        vi.advanceTimersByTime(0);
      });

      const textarea = must(shadow()?.querySelector<HTMLTextAreaElement>("textarea"), "textarea");
      expect(shadow()?.activeElement).toBe(textarea);
      act(() => typeInto(textarea, "Manual dismiss check"));

      await act(async () => {
        findButton("Send idea")?.click();
        await Promise.resolve();
      });

      expect(shadow()?.textContent).toContain("Thanks! Your idea was sent.");
      expect(shadow()?.activeElement).toBe(findButton("Close"));

      // Advancing past 3000ms leaves the success dialog open with focus on Close.
      act(() => {
        vi.advanceTimersByTime(10000);
      });
      expect(shadow()?.textContent).toContain("Thanks! Your idea was sent.");
      expect(shadow()?.activeElement).toBe(findButton("Close"));

      // Clicking Close dismisses the dialog and restores focus to the host shadow trigger.
      act(() => findButton("Close")?.click());
      expect(shadow()?.textContent).not.toContain("Thanks! Your idea was sent.");
      expect(hostShadow.activeElement).toBe(nestedTrigger);

      // Re-open, submit again, and confirm Escape also dismisses and restores focus.
      act(() => nestedTrigger.click());
      await act(async () => {
        vi.advanceTimersByTime(0);
      });
      const textarea2 = must(shadow()?.querySelector<HTMLTextAreaElement>("textarea"), "textarea");
      act(() => typeInto(textarea2, "Escape dismiss check"));
      await act(async () => {
        findButton("Send idea")?.click();
        await Promise.resolve();
      });
      expect(shadow()?.textContent).toContain("Thanks! Your idea was sent.");
      expect(shadow()?.activeElement).toBe(findButton("Close"));

      act(() => {
        vi.advanceTimersByTime(10000);
      });
      expect(shadow()?.textContent).toContain("Thanks! Your idea was sent.");

      pressKey(shadow()?.activeElement, "Escape");
      expect(shadow()?.textContent).not.toContain("Thanks! Your idea was sent.");
      expect(hostShadow.activeElement).toBe(nestedTrigger);
    } finally {
      vi.useRealTimers();
      hostShadowEl.remove();
    }
  });

  it("applies focus trapping and Escape dismissal to custom slot overrides", async () => {
    function CustomChooser({ onScreenshot, onCancel }: { onScreenshot: () => void; onCancel: () => void }) {
      return (
        <div>
          <button onClick={onScreenshot}>Custom shot</button>
          <button onClick={onCancel}>Custom close</button>
        </div>
      );
    }

    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget components={{ Chooser: CustomChooser }} />
        </TellfixProvider>,
      );
    });
    await uiReady();

    act(() => findButton("Send feedback")?.click());
    await uiReady();
    const shot = must(findButton("Custom shot"), "Custom shot");
    const close = must(findButton("Custom close"), "Custom close");
    expect(shadow()?.activeElement).toBe(shot);

    // Shift+Tab from first wraps to last; Tab from last wraps to first.
    pressKey(shot, "Tab", { shiftKey: true });
    expect(shadow()?.activeElement).toBe(close);
    pressKey(close, "Tab");
    expect(shadow()?.activeElement).toBe(shot);

    // Escape closes custom chooser and restores focus to Launcher.
    pressKey(shot, "Escape");
    expect(shadow()?.activeElement).toBe(findButton("Send feedback"));
  });

  it("re-edits markup from Composer without losing typed text, and cancels back to Composer", async () => {
    const origCreateUrl = URL.createObjectURL;
    const origRevokeUrl = URL.revokeObjectURL;
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    let urlCount = 0;
    URL.createObjectURL = () => `blob:shot-${++urlCount}`;
    URL.revokeObjectURL = () => {};
    HTMLCanvasElement.prototype.getContext = (() => ({
      save: () => {},
      restore: () => {},
      fillRect: () => {},
      drawImage: () => {},
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toBlob = function (cb) {
      cb(new Blob(["png"], { type: "image/png" }));
    };
    try {
      act(() => {
        root.render(
          <TellfixProvider
            transport={transport}
            loader={{
              rasteriser: async () => ({
                domToCanvas: (async (node: Node, opts?: { onCloneEachNode?: (c: Node) => void }) => {
                  opts?.onCloneEachNode?.(node.cloneNode(false));
                  return document.createElement("canvas");
                }) as never,
              }),
              recorder: () => Promise.reject(new Error("unused")),
            }}
          >
            <TellfixWidget />
          </TellfixProvider>,
        );
      });
      await uiReady();

      act(() => findButton("Send feedback")?.click());
      await uiReady();
      act(() => findButton("Screenshot")?.click());
      await act(async () => {
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 20)));
      });
      act(() => findButton("Next")?.click());

      // Type text in Composer
      act(() => findButton("Prefer to type?")?.click());
      const textarea = shadow()?.querySelector<HTMLTextAreaElement>("textarea");
      expect(textarea).not.toBeNull();
      act(() => typeInto(textarea!, "Header overlaps logo"));
      pressKey(textarea, "Escape");
      expect(findButton("Keep editing")).toBeDefined();

      // Edit markup button appears on screenshot preview
      const editBtn = findButton("Edit markup");
      expect(editBtn).toBeTruthy();
      act(() => editBtn!.click());
      expect(findButton("Keep editing")).toBeUndefined();

      // Back in MarkupOverlay; cancelling returns to Composer with text intact
      expect(buttons()).toContain("Next");
      act(() => findButton("Cancel")?.click());
      expect(shadow()?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Header overlaps logo");

      // Re-open markup and finish with Next -> still back in Composer with text intact
      act(() => findButton("Edit markup")?.click());
      act(() => findButton("Next")?.click());
      expect(shadow()?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Header overlaps logo");
    } finally {
      URL.createObjectURL = origCreateUrl;
      URL.revokeObjectURL = origRevokeUrl;
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toBlob = origToBlob;
    }
  });

  it("re-edits markup from FeatureComposer preserving text and importance, with clean cancel and discard-changes prompt", async () => {
    const origCreateUrl = URL.createObjectURL;
    const origRevokeUrl = URL.revokeObjectURL;
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    let urlCount = 0;
    URL.createObjectURL = () => `blob:feat-shot-${++urlCount}`;
    URL.revokeObjectURL = () => {};
    HTMLCanvasElement.prototype.getContext = (() => ({
      save: () => {},
      restore: () => {},
      fillRect: () => {},
      drawImage: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      strokeRect: () => {},
      fill: () => {},
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toBlob = function (cb) {
      cb(new Blob(["png"], { type: "image/png" }));
    };
    const drawBox = (surface: Element, x1: number, y1: number, x2: number, y2: number) => {
      const dispatch = (type: string, x: number, y: number) => {
        const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
        Object.defineProperty(e, "pointerId", { value: 1 });
        Object.defineProperty(e, "isPrimary", { value: true });
        Object.defineProperty(e, "pointerType", { value: "mouse" });
        surface.dispatchEvent(e);
      };
      act(() => {
        dispatch("pointerdown", x1, y1);
        dispatch("pointermove", x2, y2);
        dispatch("pointerup", x2, y2);
      });
    };
    try {
      act(() => {
        root.render(
          <TellfixProvider
            transport={transport}
            loader={{
              rasteriser: async () => ({
                domToCanvas: (async (node: Node, opts?: { onCloneEachNode?: (c: Node) => void }) => {
                  opts?.onCloneEachNode?.(node.cloneNode(false));
                  return document.createElement("canvas");
                }) as never,
              }),
              recorder: () => Promise.reject(new Error("unused")),
            }}
          >
            <TellfixWidget />
          </TellfixProvider>,
        );
      });
      await uiReady();

      act(() => findButton("Send feedback")?.click());
      await uiReady();
      act(() => findButton("Suggest a feature")?.click());

      // Type feature idea and pick importance
      const textarea = shadow()?.querySelector<HTMLTextAreaElement>("textarea");
      expect(textarea).not.toBeNull();
      act(() => typeInto(textarea!, "Add keyboard shortcut sheet"));
      act(() => findButton("Important")?.click());
      expect(findButton("Important")?.getAttribute("aria-pressed")).toBe("true");

      // Attach a screenshot and draw one box
      act(() => findButton("Add a screenshot")?.click());
      await act(async () => {
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 20)));
      });
      const surface1 = shadow()?.querySelector('[role="application"]');
      if (!surface1) throw new Error("markup surface missing");
      drawBox(surface1, 20, 20, 120, 80);
      act(() => findButton("Next")?.click());

      // FeatureComposer shows attached screenshot with Edit markup and preserves text + importance
      expect(shadow()?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Add keyboard shortcut sheet");
      expect(findButton("Important")?.getAttribute("aria-pressed")).toBe("true");
      expect(findButton("Edit markup")).toBeTruthy();

      // Re-open markup with no edits -> Cancel returns immediately without DiscardStrip and keeps screenshot
      act(() => findButton("Edit markup")?.click());
      expect(shadow()?.querySelectorAll('[role="application"] > svg rect')).toHaveLength(1);
      act(() => findButton("Cancel")?.click());
      expect(shadow()?.querySelector('[role="alertdialog"]')).toBeNull();
      expect(findButton("Edit markup")).toBeTruthy();
      expect(shadow()?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Add keyboard shortcut sheet");
      expect(findButton("Important")?.getAttribute("aria-pressed")).toBe("true");

      // Re-open markup, draw a second box, cancel -> asks "Discard your changes?", confirming restores 1 box
      act(() => findButton("Edit markup")?.click());
      const surface2 = shadow()?.querySelector('[role="application"]');
      if (!surface2) throw new Error("markup surface missing");
      drawBox(surface2, 160, 20, 240, 80);
      expect(shadow()?.querySelectorAll('[role="application"] > svg rect')).toHaveLength(2);
      act(() => findButton("Cancel")?.click());
      expect(shadow()?.querySelector('[role="alertdialog"]')?.textContent).toContain("Discard your changes?");
      act(() => findButton("Discard")?.click());

      // Screenshot still attached and previous 1 mark preserved when re-opened again
      expect(findButton("Edit markup")).toBeTruthy();
      act(() => findButton("Edit markup")?.click());
      expect(shadow()?.querySelectorAll('[role="application"] > svg rect')).toHaveLength(1);
    } finally {
      URL.createObjectURL = origCreateUrl;
      URL.revokeObjectURL = origRevokeUrl;
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toBlob = origToBlob;
    }
  });

  it("shows the 60s cap, pauses/resumes the clock, and cancels recording cleanly", async () => {
    vi.useFakeTimers();
    try {
      act(() => {
        root.render(
          <TellfixProvider
            transport={transport}
            loader={{
              recorder: async () => ({
                record: (() => () => {}) as unknown as Awaited<
                  ReturnType<NonNullable<Parameters<typeof TellfixProvider>[0]["loader"]>["recorder"]>
                >["record"],
              }),
              rasteriser: () => Promise.reject(new Error("unused")),
            }}
          >
            <TellfixWidget />
          </TellfixProvider>,
        );
      });
      await act(async () => {
        await import("./widget-ui.tsx");
        vi.advanceTimersByTime(0);
      });

      act(() => findButton("Send feedback")?.click());
      await act(async () => {
        await import("./widget-ui.tsx");
        vi.advanceTimersByTime(0);
      });
      act(() => findButton("Record")?.click());

      // Displays 0:00 / 1:00 cap and Pause / Discard / Stop controls
      expect(shadow()?.textContent).toContain("0:00");
      expect(shadow()?.textContent).toContain("/ 1:00");
      expect(findButton("Pause recording")).toBeTruthy();
      expect(findButton("Discard recording")).toBeTruthy();
      // Tells the browser extension not to close it for its own widget.
      const host = document.getElementById(TELLFIX_HOST_ID);
      expect(host?.hasAttribute(BUSY_ATTRIBUTE)).toBe(true);

      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(shadow()?.textContent).toContain("0:02");

      // Pause freezes the clock
      act(() => findButton("Pause recording")?.click());
      expect(findButton("Resume recording")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(3_000);
      });
      expect(shadow()?.textContent).toContain("0:02");

      // Resume continues ticking
      act(() => findButton("Resume recording")?.click());
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(shadow()?.textContent).toContain("0:03");

      // Discard within 3s discards recording immediately and returns to idle Launcher
      act(() => findButton("Discard recording")?.click());
      expect(findButton("Send feedback")).toBeTruthy();
      expect(host?.hasAttribute(BUSY_ATTRIBUTE)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says on its host when it is open, and when closing it would lose something", async () => {
    let sent: (result: { id: string }) => void = () => {};
    const slow: Transport = { send: () => new Promise((resolve) => (sent = resolve)) };
    const offline = () => Promise.reject(new Error("unused"));
    act(() => {
      root.render(
        <TellfixProvider transport={slow} loader={{ rasteriser: offline, recorder: offline }}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    const says = () => {
      const host = document.getElementById(TELLFIX_HOST_ID);
      return [OPEN_ATTRIBUTE, BUSY_ATTRIBUTE].filter((name) => host?.hasAttribute(name));
    };
    expect(says()).toEqual([]);

    act(() => findButton("Send feedback")?.click());
    await uiReady();
    expect(says()).toEqual([OPEN_ATTRIBUTE]);

    // Marks not finished yet would go; the form after them is kept on a close.
    act(() => findButton("Screenshot")?.click());
    expect(says()).toEqual([OPEN_ATTRIBUTE, BUSY_ATTRIBUTE]);
    act(() => findButton("Next")?.click());
    expect(says()).toEqual([OPEN_ATTRIBUTE]);

    act(() => findButton("Send")?.click());
    await eventually(() => expect(says()).toEqual([OPEN_ATTRIBUTE, BUSY_ATTRIBUTE]));
    await eventually(() => {
      sent({ id: "r1" });
      expect(says()).toEqual([OPEN_ATTRIBUTE]);
    });
  });

  it("submits Composer and FeatureComposer on Cmd/Ctrl+Enter unless IME composing", async () => {
    const sent: Report[] = [];
    const capturing: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: `r-${sent.length}` };
      },
    };
    act(() => {
      root.render(
        <TellfixProvider
          transport={capturing}
          loader={{
            rasteriser: () => Promise.reject(new Error("no canvas")),
            recorder: () => Promise.reject(new Error("unused")),
          }}
        >
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    // FeatureComposer: Cmd+Enter ignored while empty or during IME composition, submits once text entered
    act(() => findButton("Send feedback")?.click());
    await uiReady();
    act(() => findButton("Suggest a feature")?.click());
    const featArea = shadow()!.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => {
      featArea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    });
    expect(sent).toHaveLength(0);

    act(() => typeInto(featArea, "Dark mode toggle"));
    const composingEvt = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true });
    Object.defineProperty(composingEvt, "isComposing", { value: true });
    act(() => {
      featArea.dispatchEvent(composingEvt);
    });
    expect(sent).toHaveLength(0);

    await act(async () => {
      featArea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBe("Dark mode toggle");

    // Close success result and test Bug Composer Cmd+Enter
    act(() => findButton("Close")?.click());
    act(() => findButton("Send feedback")?.click());
    act(() => findButton("Screenshot")?.click());
    act(() => findButton("Next")?.click());
    act(() => findButton("Prefer to type?")?.click());
    const bugArea = shadow()!.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => typeInto(bugArea, "Broken link"));
    await act(async () => {
      bugArea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(sent).toHaveLength(2);
    expect(sent[1]?.text).toBe("Broken link");
  });

  it("handles global capture shortcuts with editable/active gating, tooltips, and shortcuts=false", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <input id="host-input" />
          <div id="host-editable" contentEditable="true" />
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    // Ignored when focus/target is an input or contenteditable
    const input = document.getElementById("host-input") as HTMLInputElement;
    input.focus();
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F", code: "KeyF", altKey: true, shiftKey: true, bubbles: true }),
      );
    });
    expect(findButton("Screenshot")).toBeUndefined();

    const editable = document.getElementById("host-editable") as HTMLDivElement;
    act(() => {
      editable.dispatchEvent(
        new KeyboardEvent("keydown", { key: "S", code: "KeyS", altKey: true, shiftKey: true, bubbles: true }),
      );
    });
    expect(findButton("Next")).toBeUndefined();
    input.blur();

    // Alt+Shift+F opens Chooser with shortcut hint tooltips
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F", code: "KeyF", altKey: true, shiftKey: true, cancelable: true }),
      );
    });
    await uiReady();
    const shotBtn = findButton("Screenshot");
    const recBtn = findButton("Record");
    expect(shotBtn?.getAttribute("title")).toMatch(/Screenshot \(.*S\)/);
    expect(recBtn?.getAttribute("title")).toMatch(/Record \(.*R\)/);

    // Alt+Shift+S from choosing starts screenshot markup
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "S", code: "KeyS", altKey: true, shiftKey: true, cancelable: true }),
      );
    });
    expect(findButton("Next")).toBeTruthy();

    // Ignored while a report is already active
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "R", code: "KeyR", altKey: true, shiftKey: true, cancelable: true }),
      );
    });
    expect(findButton("Stop")).toBeUndefined();

    // Reset and verify shortcuts=false disables shortcuts and tooltips
    act(() => findButton("Cancel")?.click());
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget shortcuts={false} />
        </TellfixProvider>,
      );
    });
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F", code: "KeyF", altKey: true, shiftKey: true, cancelable: true }),
      );
    });
    expect(findButton("Screenshot")).toBeUndefined();
    act(() => findButton("Send feedback")?.click());
    expect(findButton("Screenshot")?.getAttribute("title")).toBeNull();
  });

  it("keeps the page-wide shortcuts to the user's mode, before the UI loads and after", async () => {
    const press = (key: string) => {
      const e = new KeyboardEvent("keydown", {
        key: "Ï",
        code: `Key${key}`,
        altKey: true,
        shiftKey: true,
        cancelable: true,
      });
      act(() => {
        window.dispatchEvent(e);
      });
      return e;
    };
    try {
      shortcutModePreference().set("off");
      // a host's own trigger: nothing loads the UI before the first press
      act(() => {
        root.render(
          <TellfixProvider transport={transport}>
            <TellfixWidget trigger="manual" />
          </TellfixProvider>,
        );
      });
      expect(press("S").defaultPrevented).toBe(false);
      await uiReady();
      expect(findButton("Next")).toBeUndefined();

      // Alt mode still has them: they always take Alt+Shift
      shortcutModePreference().set("alt");
      expect(press("S").defaultPrevented).toBe(true);
      await uiReady();
      expect(findButton("Next")).toBeTruthy();
      act(() => findButton("Cancel")?.click());

      // and with the UI loaded, off is off there too
      act(() => shortcutModePreference().set("off"));
      expect(press("F").defaultPrevented).toBe(false);
      expect(findButton("Screenshot")).toBeUndefined();
      act(() => shortcutModePreference().set("single"));
      press("F");
      expect(findButton("Screenshot")).toBeTruthy();
    } finally {
      act(() => shortcutModePreference().set("single"));
    }
  });

  it("brings back a report a host's close() put away, on the shortcut as on the launcher", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <HostControls />
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    act(() => findButton("Send feedback")?.click());
    act(() => findButton("Screenshot")?.click());
    act(() => findButton("Next")?.click());
    act(() => findButton("Prefer to type?")?.click());
    act(() => typeInto(shadow()!.querySelector("textarea")!, "Half a thought"));
    act(() => hostClick("Never mind"));
    expect(hostSees()).toBe("closed");

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Ï", code: "KeyF", altKey: true, shiftKey: true, cancelable: true }),
      );
    });
    expect(hostSees()).toBe("open");
    expect(shadow()!.querySelector("textarea")?.value).toBe("Half a thought");
  });

  it("turns every shortcut off when the host does, whatever the user picked", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget shortcuts={false} />
        </TellfixProvider>,
      );
    });
    await uiReady();
    act(() => findButton("Send feedback")?.click());
    act(() => findButton("Screenshot")?.click());
    expect(findButton("Next")).toBeTruthy();
    // no mode to pick, no hints, and the markup's single keys do nothing
    expect(findButton("Keyboard shortcuts")).toBeUndefined();
    expect(findButton("Arrow")?.getAttribute("aria-keyshortcuts")).toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", cancelable: true }));
    });
    expect(findButton("Arrow")?.getAttribute("aria-pressed")).toBe("false");
    // the user's own choice is left as it was
    expect(shortcutModePreference().get()).toBe("single");
  });

  it("cancels an active recording immediately without entering the Finishing screen", async () => {
    vi.stubGlobal("CompressionStream", undefined);
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();

    act(() => findButton("Send feedback")?.click());
    await uiReady();
    act(() => findButton("Record")?.click());

    // RecordOverlay is active with elapsed/cap clock and Discard button
    expect(shadow()?.textContent).toContain("0:00 / 1:00");
    const discardBtn = must(findButton("Discard recording"), "Discard recording button");

    // Clicking Discard cancels immediately and returns to Launcher without "Finishing the recording"
    act(() => discardBtn.click());
    expect(shadow()?.textContent).not.toContain("Finishing the recording");
    expect(findButton("Send feedback")).toBeDefined();
  });
});

describe("TellfixWidget discard confirmation and local draft recovery", () => {
  const pressEscape = (target: EventTarget | null | undefined) => {
    const ev = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    act(() => {
      target?.dispatchEvent(ev);
    });
  };
  // The screens are a lazy chunk the widget asks for when it first opens:
  // open it, then let that chunk land before looking for a form.
  const openWidget = async () => {
    act(() => findButton("Send feedback")?.click());
    await uiReady();
  };

  it("closes clean forms immediately on Close or Escape without prompting", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    // Clean FeatureComposer closes in one action on Close
    await openWidget();
    act(() => findButton("Suggest a feature")?.click());
    expect(shadow()?.querySelector("textarea")).not.toBeNull();
    act(() => findButton("Close")?.click());
    expect(buttons()).toEqual(["Send feedback"]);

    // Clean FeatureComposer closes in one action on Escape
    await openWidget();
    act(() => findButton("Suggest a feature")?.click());
    pressEscape(shadow()?.activeElement);
    expect(buttons()).toEqual(["Send feedback"]);
  });

  it("closes an untouched bug report at once: the screenshot the flow took isn't the user's work", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await openWidget();
    act(() => findButton("Screenshot")?.click());
    act(() => findButton("Next")?.click());
    expect(findButton("Close")).toBeDefined();
    act(() => findButton("Close")?.click());
    expect(shadow()?.textContent).not.toContain("Discard this draft?");
    expect(buttons()).toEqual(["Send feedback"]);

    await openWidget();
    act(() => findButton("Screenshot")?.click());
    act(() => findButton("Next")?.click());
    pressEscape(shadow()?.activeElement);
    expect(shadow()?.textContent).not.toContain("Discard this draft?");
    expect(buttons()).toEqual(["Send feedback"]);
  });

  it("renders inline discard confirmation inside the open composer and names it for a screen reader", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await openWidget();
    act(() => findButton("Suggest a feature")?.click());
    const textarea = shadow()!.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => typeInto(textarea, "Offline mode"));
    act(() => findButton("Close")?.click());
    // The composer stays open and visible with the inline strip inside it
    expect(textarea.closest("[hidden]")).toBeNull();
    const dialog = shadow()?.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBeNull();
    const named = (attr: string) => shadow()?.getElementById(dialog?.getAttribute(attr) ?? "")?.textContent;
    expect(named("aria-labelledby")).toBe("Discard this draft?");
    expect(shadow()?.activeElement).toBe(findButton("Keep editing"));
  });

  it("prompts before discarding a dirty FeatureComposer and preserves input on Keep editing or Escape", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await openWidget();
    act(() => findButton("Suggest a feature")?.click());
    const textarea = shadow()!.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => typeInto(textarea, "Offline mode"));
    act(() => findButton("Important")?.click());

    // Clicking Close prompts instead of discarding
    act(() => findButton("Close")?.click());
    expect(shadow()?.textContent).toContain("Discard this draft?");
    expect(shadow()?.activeElement).toBe(findButton("Keep editing"));

    // Pressing Escape inside the confirmation prompt keeps editing
    pressEscape(shadow()?.activeElement);
    expect(shadow()?.textContent).not.toContain("Discard this draft?");
    expect(shadow()?.querySelector("textarea")?.value).toBe("Offline mode");
    expect(findButton("Important")?.getAttribute("aria-pressed")).toBe("true");
    expect(shadow()?.activeElement).toBe(textarea);

    // Pressing Escape on the dirty form prompts again, and Discard clears storage and closes
    pressEscape(textarea);
    expect(shadow()?.textContent).toContain("Discard this draft?");
    act(() => findButton("Discard")?.click());
    expect(buttons()).toEqual(["Send feedback"]);
    expect(sessionStorage.getItem("tellfix:draft:default")).toBeNull();
  });

  it("asks before discarding on Escape in every keyboard shortcut mode", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    try {
      for (const mode of ["single", "alt", "off"] as const) {
        shortcutModePreference().set(mode);
        await openWidget();
        act(() => findButton("Suggest a feature")?.click());
        const textarea = shadow()!.querySelector<HTMLTextAreaElement>("textarea")!;
        act(() => typeInto(textarea, `Offline mode (${mode})`));

        pressEscape(textarea);
        expect(shadow()?.textContent).toContain("Discard this draft?");
        // Escape in the confirmation keeps editing
        pressEscape(shadow()?.activeElement);
        expect(shadow()?.textContent).not.toContain("Discard this draft?");
        expect(shadow()?.querySelector("textarea")?.value).toBe(`Offline mode (${mode})`);

        pressEscape(shadow()!.querySelector("textarea"));
        act(() => findButton("Discard")?.click());
        expect(buttons()).toEqual(["Send feedback"]);
      }
    } finally {
      shortcutModePreference().set("single");
    }
  });

  it("prompts before discarding a dirty bug Composer and restores bug draft across remount", async () => {
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await openWidget();
    act(() => findButton("Screenshot")?.click());
    act(() => findButton("Next")?.click());
    act(() => findButton("Prefer to type?")?.click());
    const textarea = shadow()!.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => typeInto(textarea, "Checkout button freezes"));

    // Dirty bug Composer prompts on Close
    act(() => findButton("Close")?.click());
    expect(shadow()?.textContent).toContain("Discard this draft?");
    act(() => findButton("Keep editing")?.click());
    expect(shadow()?.querySelector("textarea")?.value).toBe("Checkout button freezes");

    // Simulate page reload by unmounting and remounting
    act(() => root.unmount());
    root = createRoot(container);
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await openWidget();
    act(() => findButton("Screenshot")?.click());
    act(() => findButton("Next")?.click());
    // Restored text opens textarea automatically
    expect(shadow()?.querySelector("textarea")?.value).toBe("Checkout button freezes");

    // Sending clears the saved draft
    await act(async () => {
      findButton("Send")?.click();
    });
    const deadline = Date.now() + 3_000;
    while (!shadow()?.textContent?.includes("Thanks! Feedback sent.") && Date.now() < deadline) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(shadow()?.textContent).toContain("Thanks! Feedback sent.");
    expect(sessionStorage.getItem("tellfix:draft:default")).toBeNull();

    // Done step closes in one action without prompting
    act(() => findButton("Close")?.click());
    expect(buttons()).toEqual(["Send feedback"]);
  });

  it("restores FeatureComposer text and importance across remount and keeps draft after failed send", async () => {
    let failNext = true;
    const flaky: Transport = {
      send: async () => {
        if (failNext) {
          failNext = false;
          throw new Error("Server unreachable");
        }
        return { id: "f-recovered" };
      },
    };

    act(() => {
      root.render(
        <TellfixProvider transport={flaky}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await openWidget();
    act(() => findButton("Suggest a feature")?.click());
    act(() => typeInto(shadow()!.querySelector("textarea")!, "CSV export"));
    act(() => findButton("Blocking me")?.click());

    // Submit and fail
    await act(async () => findButton("Send idea")?.click());
    expect(shadow()?.textContent).toContain("Server unreachable");
    expect(sessionStorage.getItem("tellfix:draft:default")).not.toBeNull();

    // Clicking Dismiss on error prompts instead of dropping the report
    act(() => findButton("Dismiss")?.click());
    expect(shadow()?.textContent).toContain("Discard this draft?");

    // Keep editing returns to error panel with Try again focused
    act(() => findButton("Keep editing")?.click());
    expect(shadow()?.activeElement).toBe(findButton("Try again"));

    // Simulate page reload after failure
    act(() => root.unmount());
    root = createRoot(container);
    act(() => {
      root.render(
        <TellfixProvider transport={flaky}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await openWidget();
    act(() => findButton("Suggest a feature")?.click());
    expect(shadow()?.querySelector("textarea")?.value).toBe("CSV export");
    expect(findButton("Blocking me")?.getAttribute("aria-pressed")).toBe("true");

    // Sending succeeds and clears stored draft
    await act(async () => findButton("Send idea")?.click());
    expect(shadow()?.textContent).toContain("Thanks! Your idea was sent.");
    expect(sessionStorage.getItem("tellfix:draft:default")).toBeNull();
  });

  it("falls back to in-memory state when sessionStorage throws", async () => {
    const brokenStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", { value: brokenStorage, configurable: true });
    try {
      act(() => {
        root.render(
          <TellfixProvider transport={transport}>
            <TellfixWidget />
          </TellfixProvider>,
        );
      });
      await openWidget();
      act(() => findButton("Suggest a feature")?.click());
      act(() => typeInto(shadow()!.querySelector("textarea")!, "In-memory draft"));
      expect(shadow()?.querySelector("textarea")?.value).toBe("In-memory draft");

      // Dirty guard still works in memory
      act(() => findButton("Close")?.click());
      expect(shadow()?.textContent).toContain("Discard this draft?");
      act(() => findButton("Discard")?.click());
      expect(buttons()).toEqual(["Send feedback"]);
    } finally {
      if (original) Object.defineProperty(window, "sessionStorage", original);
    }
  });

  it("hides retroactive replay by default and attaches buffered replay in one click when enabled", async () => {
    vi.stubGlobal("CompressionStream", undefined);
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = () => "blob:replay-thumb";
    URL.revokeObjectURL = () => {};
    try {
      const reports: Report[] = [];
      const capturingTransport: Transport = {
        send: async (r) => {
          reports.push(r);
          return { id: "replay-1" };
        },
      };

      // 1. Default (no replayBuffer): Chooser has no retroactive replay button.
      act(() => {
        root.render(
          <TellfixProvider transport={capturingTransport}>
            <TellfixWidget />
          </TellfixProvider>,
        );
      });
      await uiReady();
      act(() => findButton("Send feedback")?.click());
      await uiReady();
      expect(findButton("Attach last")).toBeUndefined();
      act(() => findButton("Close")?.click());

      // 2. With replayBuffer enabled: hidden before first snapshot, shown once events arrive,
      //    attaches replay + opens Composer with sessionReady, and uploads session on submit.
      let emit: ((event: Record<string, unknown>, isCheckout?: boolean) => void) | undefined;
      const stopObserver = vi.fn();
      const loader = {
        recorder: vi.fn(async () => ({
          record: ((opts: { emit?: typeof emit }) => {
            emit = opts.emit;
            return stopObserver;
          }) as unknown as Awaited<ReturnType<import("@tellfix/core").CaptureLoader["recorder"]>>["record"],
        })),
        rasteriser: vi.fn(async () => ({
          domToCanvas: async () => {
            const canvas = document.createElement("canvas");
            canvas.width = 10;
            canvas.height = 10;
            canvas.toBlob = (cb) => cb(new Blob(["png"], { type: "image/png" }));
            return canvas;
          },
        })),
      };

      act(() => {
        root.render(
          <TellfixProvider
            transport={{ send: capturingTransport.send }}
            replayBuffer={{ windowMs: 90_000 }}
            loader={loader}
          >
            <TellfixWidget />
          </TellfixProvider>,
        );
      });
      await uiReady();
      act(() => findButton("Send feedback")?.click());
      await uiReady();

      // Still hidden before any full snapshot is captured.
      expect(findButton("Attach last 90s")).toBeUndefined();

      // Emit initial full snapshot -> button appears reactively.
      act(() => {
        emit?.({ type: 4, timestamp: Date.now() - 1_000, data: { href: "https://app.test/" } }, false);
        emit?.({ type: 2, timestamp: Date.now() - 900, data: { node: "snap" } }, false);
      });
      const replayBtn = findButton("Attach last 90s");
      expect(replayBtn).toBeDefined();

      act(() => replayBtn?.click());

      // Composer is open with sessionReady replay preview.
      await eventually(() => expect(shadow()?.textContent).toContain("Replay attached"));

      // Submit the report and verify session.json.gz payload was sent.
      act(() => findButton("Send")?.click());
      await eventually(() => expect(reports).toHaveLength(1));
      expect(reports[0]?.session).toBeInstanceOf(Blob);
      expect(stopObserver).not.toHaveBeenCalled();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it("shows Copy link and Open report actions when transport returns a valid report URL", async () => {
    const reportUrl = "https://app.tellfix.test/projects/p-1/issues/issue-42";
    const writeText = vi.fn(async () => {});
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    try {
      act(() => {
        root.render(
          <TellfixProvider transport={{ send: vi.fn(async () => ({ id: "issue-42", url: reportUrl })) }}>
            <TellfixWidget />
          </TellfixProvider>,
        );
      });
      await uiReady();
      act(() => findButton("Send feedback")?.click());
      await uiReady();
      act(() => findButton("Suggest a feature")?.click());
      await uiReady();
      const textarea = shadow()?.querySelector<HTMLTextAreaElement>("textarea");
      expect(textarea).not.toBeNull();
      act(() => typeInto(textarea!, "Add instant share links"));
      await act(async () => {
        findButton("Send idea")?.click();
        await Promise.resolve();
      });

      const copyBtn = findButton("Copy link");
      expect(copyBtn).toBeDefined();
      const openLink = shadow()?.querySelector<HTMLAnchorElement>("a");
      expect(openLink).not.toBeNull();
      expect(openLink!.textContent).toContain("Open report");
      expect(openLink!.getAttribute("href")).toBe(reportUrl);
      expect(openLink!.getAttribute("target")).toBe("_blank");
      expect(openLink!.getAttribute("rel")).toBe("noopener noreferrer");
      expect(findButton("Close")).toBeDefined();

      await act(async () => {
        copyBtn!.click();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledWith(reportUrl);
      expect(findButton("Copied")).toBeDefined();
      const liveRegions = [...(shadow()?.querySelectorAll('[aria-live="polite"]') ?? [])];
      expect(liveRegions.some((el) => el.textContent?.includes("Link copied to clipboard."))).toBe(true);
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
      });
    }
  });

  it("shows an inline fallback message when clipboard copy is blocked", async () => {
    const reportUrl = "https://app.tellfix.test/projects/p-1/issues/issue-99";
    const writeText = vi.fn(async () => {
      throw new DOMException("Blocked by Permissions-Policy", "NotAllowedError");
    });
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    try {
      act(() => {
        root.render(
          <TellfixProvider transport={{ send: vi.fn(async () => ({ id: "issue-99", url: reportUrl })) }}>
            <TellfixWidget />
          </TellfixProvider>,
        );
      });
      await uiReady();
      act(() => findButton("Send feedback")?.click());
      await uiReady();
      act(() => findButton("Suggest a feature")?.click());
      await uiReady();
      const textarea = shadow()?.querySelector<HTMLTextAreaElement>("textarea");
      expect(textarea).not.toBeNull();
      act(() => typeInto(textarea!, "Clipboard policy fallback"));
      await act(async () => {
        findButton("Send idea")?.click();
        await Promise.resolve();
      });

      await act(async () => {
        findButton("Copy link")?.click();
        await Promise.resolve();
      });

      expect(writeText).toHaveBeenCalledWith(reportUrl);
      expect(shadow()?.textContent).toContain("Couldn't copy link. Use Open report instead.");
      expect(shadow()?.querySelector<HTMLAnchorElement>("a")?.getAttribute("href")).toBe(reportUrl);
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
      });
    }
  });

  it("keeps a failed copy's message when an earlier copy's reset was due", async () => {
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new DOMException("Blocked", "NotAllowedError"));
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const resultRoot = createRoot(host);
    vi.useFakeTimers();
    try {
      act(() => {
        resultRoot.render(<Result kind="success" url="https://app.tellfix.test/r/1" position="bottom-right" />);
      });
      const copy = () => act(async () => host.querySelector("button")?.click());
      await copy();
      expect(host.textContent).toContain("Link copied to clipboard.");
      act(() => void vi.advanceTimersByTime(1000));
      await copy();
      act(() => void vi.advanceTimersByTime(5000));
      expect(host.textContent).toContain("Couldn't copy link. Use Open report instead.");
    } finally {
      vi.useRealTimers();
      act(() => resultRoot.unmount());
      host.remove();
      Object.defineProperty(navigator, "clipboard", { value: originalClipboard, configurable: true });
    }
  });

  it.each([
    ["missing", undefined],
    ["invalid protocol", "javascript:alert(1)"],
    ["malformed", "not-a-valid-url"],
  ])("hides link controls and shows only Close when report URL is %s", async (_, badUrl) => {
    act(() => {
      root.render(
        <TellfixProvider
          transport={{
            send: vi.fn(async () => (badUrl === undefined ? { id: "issue-1" } : { id: "issue-1", url: badUrl })),
          }}
        >
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    act(() => findButton("Send feedback")?.click());
    await uiReady();
    act(() => findButton("Suggest a feature")?.click());
    await uiReady();
    const textarea = shadow()?.querySelector<HTMLTextAreaElement>("textarea");
    expect(textarea).not.toBeNull();
    act(() => typeInto(textarea!, "Embedded widget confirmation"));
    await act(async () => {
      findButton("Send idea")?.click();
      await Promise.resolve();
    });

    expect(shadow()?.textContent).toContain("Thanks! Your idea was sent.");
    expect(findButton("Copy link")).toBeUndefined();
    expect(shadow()?.querySelector("a")).toBeNull();
    expect(findButton("Close")).toBeDefined();
  });

  it("retries a failed screenshot from Composer without losing typed text, and handles repeated failure", async () => {
    const origCreateUrl = URL.createObjectURL;
    const origRevokeUrl = URL.revokeObjectURL;
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    let urlCount = 0;
    URL.createObjectURL = () => `blob:retry-bug-${++urlCount}`;
    URL.revokeObjectURL = () => {};
    HTMLCanvasElement.prototype.getContext = (() => ({
      save: () => {},
      restore: () => {},
      fillRect: () => {},
      drawImage: () => {},
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toBlob = function (cb) {
      cb(new Blob(["png"], { type: "image/png" }));
    };

    let attempt = 0;
    const sent: Report[] = [];
    const sendTransport: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "bug-retry-1" };
      },
    };

    try {
      act(() => {
        root.render(
          <TellfixProvider
            transport={sendTransport}
            loader={{
              rasteriser: async () => ({
                domToCanvas: (async () => {
                  attempt += 1;
                  if (attempt <= 2) throw new Error("restricted page");
                  return document.createElement("canvas");
                }) as never,
              }),
              recorder: () => Promise.reject(new Error("unused")),
            }}
          >
            <TellfixWidget />
          </TellfixProvider>,
        );
      });
      await uiReady();
      act(() => findButton("Send feedback")?.click());
      await uiReady();
      act(() => findButton("Screenshot")?.click());

      // Wait for initial capture failure in MarkupOverlay, then continue to Composer
      await eventually(() => {
        expect(findButton("Continue without screenshot")).toBeDefined();
      });
      act(() => findButton("Continue without screenshot")?.click());

      // Composer shows CaptureFailedNotice with Retry capture; type a note
      await eventually(() => {
        expect(findButton("Retry capture")).toBeDefined();
      });
      const textarea = shadow()?.querySelector<HTMLTextAreaElement>("textarea");
      expect(textarea).not.toBeNull();
      if (textarea) act(() => typeInto(textarea, "Checkout button freezes on click"));
      expect(
        Array.from(shadow()?.querySelectorAll('[role="alert"]') ?? []).some((el) =>
          el.textContent?.includes("Couldn't grab the screenshot - your note still gets through."),
        ),
      ).toBe(true);

      // First retry fails again: returns to failed notice, keeps focus on Retry capture, and preserves typed note
      const firstRetryBtn = findButton("Retry capture");
      act(() => firstRetryBtn?.focus());
      act(() => firstRetryBtn?.click());
      await eventually(() => {
        expect(attempt).toBe(2);
        expect(findButton("Retry capture")).toBeDefined();
      });
      expect(shadow()?.activeElement).toBe(findButton("Retry capture"));
      expect(shadow()?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Checkout button freezes on click");

      // Second retry succeeds: screenshot preview and Edit markup appear, focus lands on Edit markup, typed note preserved
      act(() => findButton("Retry capture")?.click());
      await eventually(() => {
        expect(shadow()?.querySelector('img[alt="Captured screenshot"]')).not.toBeNull();
      });
      expect(findButton("Edit markup")).toBeDefined();
      expect(shadow()?.activeElement).toBe(findButton("Edit markup"));
      expect(shadow()?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Checkout button freezes on click");

      // Submitting sends the preserved text and recovered screenshot
      await act(async () => {
        findButton("Send")?.click();
        await Promise.resolve();
      });
      await eventually(() => expect(sent).toHaveLength(1));
      expect(sent[0]?.text).toBe("Checkout button freezes on click");
      expect(sent[0]?.screenshot).toBeDefined();
    } finally {
      URL.createObjectURL = origCreateUrl;
      URL.revokeObjectURL = origRevokeUrl;
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toBlob = origToBlob;
    }
  });

  it("retries or dismisses a failed screenshot from FeatureComposer without losing text or importance", async () => {
    const origCreateUrl = URL.createObjectURL;
    const origRevokeUrl = URL.revokeObjectURL;
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    let urlCount = 0;
    URL.createObjectURL = () => `blob:retry-feat-${++urlCount}`;
    URL.revokeObjectURL = () => {};
    HTMLCanvasElement.prototype.getContext = (() => ({
      save: () => {},
      restore: () => {},
      fillRect: () => {},
      drawImage: () => {},
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toBlob = function (cb) {
      cb(new Blob(["png"], { type: "image/png" }));
    };

    let shouldFail = true;
    try {
      act(() => {
        root.render(
          <TellfixProvider
            transport={transport}
            loader={{
              rasteriser: async () => ({
                domToCanvas: (async () => {
                  if (shouldFail) throw new Error("blocked");
                  return document.createElement("canvas");
                }) as never,
              }),
              recorder: () => Promise.reject(new Error("unused")),
            }}
          >
            <TellfixWidget />
          </TellfixProvider>,
        );
      });
      await uiReady();
      act(() => findButton("Send feedback")?.click());
      await uiReady();
      act(() => findButton("Suggest a feature")?.click());

      // Fill out idea and importance
      const textarea = shadow()?.querySelector<HTMLTextAreaElement>("textarea");
      expect(textarea).not.toBeNull();
      if (textarea) act(() => typeInto(textarea, "Export reports as CSV"));
      act(() => findButton("Important")?.click());
      expect(findButton("Important")?.getAttribute("aria-pressed")).toBe("true");

      // Attach screenshot -> fails -> continue without screenshot back to FeatureComposer
      act(() => findButton("Add a screenshot")?.click());
      await eventually(() => {
        expect(findButton("Continue without screenshot")).toBeDefined();
      });
      act(() => findButton("Continue without screenshot")?.click());

      await eventually(() => {
        expect(findButton("Retry capture")).toBeDefined();
      });
      expect(
        Array.from(shadow()?.querySelectorAll('[role="alert"]') ?? []).some((el) =>
          el.textContent?.includes("Couldn't grab the screenshot - your idea still gets through."),
        ),
      ).toBe(true);
      expect(findButton("Remove")).toBeDefined();

      // Clicking Remove clears the alert and restores Add a screenshot (with focus) without losing draft
      const removeBtn = findButton("Remove");
      act(() => removeBtn?.focus());
      act(() => removeBtn?.click());
      expect(
        Array.from(shadow()?.querySelectorAll('[role="alert"]') ?? []).some((el) =>
          el.textContent?.includes("Couldn't grab the screenshot"),
        ),
      ).toBe(false);
      expect(findButton("Add a screenshot")).toBeDefined();
      expect(shadow()?.activeElement).toBe(findButton("Add a screenshot"));
      expect(shadow()?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Export reports as CSV");
      expect(findButton("Important")?.getAttribute("aria-pressed")).toBe("true");

      // Trigger another failed capture, then retry successfully in place
      act(() => findButton("Add a screenshot")?.click());
      await eventually(() => {
        expect(findButton("Continue without screenshot")).toBeDefined();
      });
      act(() => findButton("Continue without screenshot")?.click());
      await eventually(() => {
        expect(findButton("Retry capture")).toBeDefined();
      });

      shouldFail = false;
      const featRetryBtn = findButton("Retry capture");
      act(() => featRetryBtn?.focus());
      act(() => featRetryBtn?.click());
      await eventually(() => {
        expect(shadow()?.querySelector('img[alt="Attached screenshot"]')).not.toBeNull();
      });
      expect(findButton("Edit markup")).toBeDefined();
      expect(shadow()?.activeElement).toBe(findButton("Edit markup"));
      expect(shadow()?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Export reports as CSV");
      expect(findButton("Important")?.getAttribute("aria-pressed")).toBe("true");
    } finally {
      URL.createObjectURL = origCreateUrl;
      URL.revokeObjectURL = origRevokeUrl;
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toBlob = origToBlob;
    }
  });

  describe("retrying a failed screenshot the user had blurred", () => {
    /** Sizes tell the blobs apart: each canvas encodes to one more byte. */
    let encoded = 0;
    let shots = 0;
    const sent: Report[] = [];
    const sendTransport: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "blur-retry-1" };
      },
    };
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (target, key: string) =>
        target[key] ?? (key === "getImageData" ? () => ({ data: new Uint8ClampedArray(4) }) : () => {}),
      set: (target, key: string, value) => {
        target[key] = value;
        return true;
      },
    });

    beforeEach(() => {
      encoded = 0;
      shots = 0;
      sent.length = 0;
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
      vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
        cb(new Blob(["x".repeat(++encoded)], { type: "image/png" }));
      });
      // jsdom lays nothing out, so there is no element under a mark.
      Object.assign(document, { elementsFromPoint: () => [] });
      let urls = 0;
      vi.stubGlobal(
        "URL",
        class extends URL {
          static override createObjectURL = () => `blob:blur-retry-${++urls}`;
          static override revokeObjectURL = () => {};
        },
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
      Reflect.deleteProperty(document, "elementsFromPoint");
    });

    const start = async (shoot: () => Promise<HTMLCanvasElement>) => {
      act(() => {
        root.render(
          <TellfixProvider
            transport={sendTransport}
            loader={{
              rasteriser: async () => ({ domToCanvas: shoot as never }),
              recorder: () => Promise.reject(new Error("unused")),
            }}
          >
            <TellfixWidget />
          </TellfixProvider>,
        );
      });
      await uiReady();
      act(() => findButton("Send feedback")?.click());
      await uiReady();
      act(() => findButton("Screenshot")?.click());
    };
    const blurSomething = () => {
      act(() => findButton("Blur")?.click());
      const surface = shadow()?.querySelector('[role="application"]');
      if (!surface) throw new Error("markup surface missing");
      const fire = (type: string, x: number, y: number) => {
        const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
        Object.defineProperties(e, {
          pointerId: { value: 1 },
          isPrimary: { value: true },
          pointerType: { value: "mouse" },
        });
        surface.dispatchEvent(e);
      };
      act(() => {
        fire("pointerdown", 20, 20);
        fire("pointermove", 120, 80);
        fire("pointerup", 120, 80);
      });
    };
    const bitmap = { width: 1024, height: 768, close: () => {} };

    it("bakes the blur onto the same picture again, never attaching it without", async () => {
      const bake = vi.fn(async () => bitmap);
      bake.mockRejectedValueOnce(new Error("out of memory"));
      vi.stubGlobal("createImageBitmap", bake);
      await start(async () => {
        shots += 1;
        return document.createElement("canvas");
      });
      await eventually(() => expect(encoded).toBe(1));
      blurSomething();
      act(() => findButton("Next")?.click());

      await eventually(() => expect(findButton("Retry capture")).toBeDefined());
      act(() => findButton("Retry capture")?.click());
      await eventually(() => expect(shadow()?.querySelector('img[alt="Captured screenshot"]')).not.toBeNull());

      // The page wasn't shot again: the picture was fine, only its blur failed.
      expect(shots).toBe(1);
      expect(bake).toHaveBeenCalledTimes(2);
      act(() => findButton("Send")?.click());
      await eventually(() => expect(sent).toHaveLength(1));
      expect(sent[0]?.screenshot?.size).toBe(2);
    });

    it("shows the marks over the new picture when the page itself has to be shot again", async () => {
      const bake = vi.fn(async () => bitmap);
      vi.stubGlobal("createImageBitmap", bake);
      let fail: (e: Error) => void = () => {};
      await start(() => {
        shots += 1;
        if (shots > 1) return Promise.resolve(document.createElement("canvas"));
        return new Promise((_, reject) => {
          fail = reject;
        });
      });
      await eventually(() => expect(shots).toBe(1));
      blurSomething();
      await act(async () => fail(new Error("restricted page")));
      await eventually(() => expect(findButton("Continue without screenshot")).toBeDefined());
      act(() => findButton("Continue without screenshot")?.click());

      await eventually(() => expect(findButton("Retry capture")).toBeDefined());
      act(() => findButton("Retry capture")?.click());

      // The page may have scrolled since the blur was drawn, so it is there to check.
      await eventually(() => expect(findButton("Next")?.disabled).toBe(false));
      expect(shadow()?.querySelector('[role="application"]')).not.toBeNull();
      await eventually(() => expect(bake).toHaveBeenCalledTimes(1));

      // Backing out of the check still leaves the blur on.
      act(() => findButton("Cancel")?.click());
      await eventually(() => expect(shadow()?.querySelector('img[alt="Captured screenshot"]')).not.toBeNull());
      act(() => findButton("Send")?.click());
      await eventually(() => expect(sent).toHaveLength(1));
      expect(shots).toBe(2);
      expect(sent[0]?.screenshot?.size).toBe(2);
    });
  });
});
