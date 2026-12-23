import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "./Composer.tsx";
import { FeatureComposer } from "./FeatureComposer.tsx";
import { LiveAnnouncerProvider } from "./LiveAnnouncer.tsx";
import { VoiceNote } from "./VoiceNote.tsx";
import { FormHiddenContext } from "../lib/use-dismiss-layer.ts";

// jsdom has no mic. Each call to the mic hands back a recorder the test
// resolves by hand, so the permission prompt can be held open.
const mic = vi.hoisted(() => ({
  calls: 0,
  grant: (() => {}) as () => void,
  deny: (() => {}) as (reason?: Error) => void,
  stop: vi.fn(async () => new Blob(["voice"])),
}));
vi.mock("../../../packages/core/src/audio.ts", () => ({
  startAudioRecording: () => {
    mic.calls += 1;
    return new Promise((resolve, reject) => {
      mic.grant = () => resolve({ stream: { getAudioTracks: () => [], getTracks: () => [] }, stop: mic.stop });
      mic.deny = (reason: Error = new DOMException("Permission denied", "NotAllowedError")) => reject(reason);
    });
  },
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mic.calls = 0;
  mic.stop.mockClear();
  Object.assign(URL, { createObjectURL: () => "blob:clip", revokeObjectURL: () => {} });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const button = (label: string) =>
  Array.from(container.querySelectorAll("button")).find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "").startsWith(label),
  );
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("VoiceNote", () => {
  it("asks for the mic once, and records when it is granted", async () => {
    act(() => root.render(<VoiceNote onChange={() => {}} />));
    act(() => button("Record a voice note")?.click());
    expect(mic.calls).toBe(1);
    expect(button("Waiting for the microphone")?.disabled).toBe(false);

    mic.grant();
    await settle();
    expect(button("Stop recording")?.disabled).toBe(false);
  });

  it("gives up on a prompt the user hasn't answered, and lets a late grant go", async () => {
    act(() => root.render(<VoiceNote onChange={() => {}} />));
    act(() => button("Record a voice note")?.click());
    // with no spinner, the button itself shows that a click now cancels: a cross, not the mic
    expect(button("Waiting for the microphone")?.querySelector('path[d="M18 6 6 18"]')).not.toBeNull();
    expect(button("Waiting for the microphone")?.querySelector("rect")).toBeNull();
    act(() => button("Waiting for the microphone")?.click());
    expect(button("Record a voice note")).toBeDefined();
    expect(mic.calls).toBe(1);

    mic.grant();
    await settle();
    expect(mic.stop).toHaveBeenCalledOnce();
    expect(button("Stop recording")).toBeUndefined();
  });

  it("lets the mic go when it comes up after the form has gone", async () => {
    act(() => root.render(<VoiceNote onChange={() => {}} />));
    act(() => button("Record a voice note")?.click());
    act(() => root.render(null));

    mic.grant();
    await settle();
    expect(mic.stop).toHaveBeenCalledOnce();
  });

  it("stops recording and keeps the clip when the form is put away", async () => {
    const onChange = vi.fn();
    act(() => root.render(<VoiceNote onChange={onChange} />));
    act(() => button("Record a voice note")?.click());
    mic.grant();
    await settle();
    expect(button("Stop recording")).toBeDefined();

    act(() => root.render(<VoiceNote onChange={onChange} active={false} />));
    await settle();
    expect(mic.stop).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenLastCalledWith(expect.any(Blob));
    expect(button("Play voice note")).toBeDefined();
  });

  it("gives up on an unanswered mic prompt when the form is put away", async () => {
    act(() => root.render(<VoiceNote onChange={() => {}} />));
    act(() => button("Record a voice note")?.click());
    act(() => root.render(<VoiceNote onChange={() => {}} active={false} />));
    expect(button("Record a voice note")).toBeDefined();

    mic.grant();
    await settle();
    expect(mic.stop).toHaveBeenCalledOnce();
    expect(button("Stop recording")).toBeUndefined();
  });

  it("tells the form each phase it goes through", async () => {
    const phases: string[] = [];
    act(() => root.render(<VoiceNote onChange={() => {}} onPhaseChange={(p) => phases.push(p)} />));
    act(() => button("Record a voice note")?.click());
    mic.grant();
    await settle();
    await act(async () => button("Stop recording")?.click());
    await settle();
    expect(phases).toEqual(["idle", "requesting", "recording", "stopping", "recorded"]);
    expect(button("Play voice note")).toBeDefined();
  });

  it("clears its error when the clip is deleted", async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementation(() => Promise.reject(new Error("no audio output")));
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    try {
      act(() => root.render(<VoiceNote onChange={() => {}} />));
      act(() => button("Record a voice note")?.click());
      mic.grant();
      await settle();
      await act(async () => button("Stop recording")?.click());
      await settle();
      await act(async () => button("Play voice note")?.click());
      await settle();
      expect(container.textContent).toContain("Playback unavailable");

      act(() => button("Delete voice note")?.click());
      expect(container.textContent).not.toContain("Playback unavailable");
    } finally {
      play.mockRestore();
      pause.mockRestore();
    }
  });

  it("goes back to idle when the mic is denied, and can be asked again", async () => {
    const onError = vi.fn();
    act(() => root.render(<VoiceNote onChange={() => {}} onError={onError} />));
    act(() => button("Record a voice note")?.click());
    mic.deny();
    await settle();
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe("Mic blocked - allow microphone access, or type instead");
    // the label row wraps the message instead of cutting it off
    expect(alert?.parentElement?.className).toContain("leading-snug");
    expect(alert?.parentElement?.className).not.toContain("truncate");
    expect(onError).toHaveBeenCalledWith("Mic blocked - allow microphone access, or type instead", "mic");
    expect(button("Record a voice note")?.disabled).toBe(false);
  });

  it("resets to idle with a retry error when recording yields a 0-byte clip", async () => {
    const onChange = vi.fn();
    const onError = vi.fn();
    const phases: string[] = [];
    mic.stop.mockResolvedValueOnce(new Blob([], { type: "audio/mp4" }));

    act(() => root.render(<VoiceNote onChange={onChange} onPhaseChange={(p) => phases.push(p)} onError={onError} />));
    act(() => button("Record a voice note")?.click());
    mic.grant();
    await settle();
    await act(async () => button("Stop recording")?.click());
    await settle();

    expect(phases).toEqual(["idle", "requesting", "recording", "stopping", "idle"]);
    expect(onChange).toHaveBeenCalledWith(null);
    expect(container.textContent).toContain("No audio recorded - try again");
    expect(onError).toHaveBeenCalledWith("No audio recorded - try again", "clip");
    expect(button("Record a voice note")?.disabled).toBe(false);
    expect(container.querySelector("audio")).toBeNull();
  });

  it("calls onError when stopping a recording fails", async () => {
    const onError = vi.fn();
    mic.stop.mockRejectedValueOnce(new Error("encoder failed"));
    act(() => root.render(<VoiceNote onChange={() => {}} onError={onError} />));
    act(() => button("Record a voice note")?.click());
    mic.grant();
    await settle();
    await act(async () => button("Stop recording")?.click());
    await settle();
    expect(container.textContent).toContain("Recording failed - try again");
    expect(onError).toHaveBeenCalledWith("Recording failed - try again", "clip");
  });

  it("renders playback errors below the waveform row instead of inside it", async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementation(() => Promise.reject(new Error("no audio output")));
    try {
      act(() => root.render(<VoiceNote onChange={() => {}} />));
      act(() => button("Record a voice note")?.click());
      mic.grant();
      await settle();
      await act(async () => button("Stop recording")?.click());
      await settle();
      await act(async () => button("Play voice note")?.click());
      await settle();

      const alert = container.querySelector('[role="alert"]');
      const playButton = button("Play voice note");
      expect(alert?.textContent).toBe("Playback unavailable");
      expect(playButton?.parentElement).not.toBe(alert?.parentElement);
      expect(playButton?.parentElement?.parentElement).toBe(alert?.parentElement);
    } finally {
      play.mockRestore();
    }
  });

  it("drops a playback error once playback works", async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementationOnce(() => Promise.reject(new Error("no audio output")))
      .mockImplementation(() => Promise.resolve());
    try {
      act(() => root.render(<VoiceNote onChange={() => {}} />));
      act(() => button("Record a voice note")?.click());
      mic.grant();
      await settle();
      await act(async () => button("Stop recording")?.click());
      await settle();
      await act(async () => button("Play voice note")?.click());
      await settle();
      expect(container.textContent).toContain("Playback unavailable");

      await act(async () => button("Play voice note")?.click());
      await settle();
      expect(container.textContent).not.toContain("Playback unavailable");
    } finally {
      play.mockRestore();
    }
  });
});

describe("Composer mic failure fallback", () => {
  it("opens and focuses the textarea on mic denial, and keeps it open on retry", async () => {
    act(() => root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />));
    expect(container.querySelector("textarea")).toBeNull();
    expect(button("Prefer to type?")).toBeDefined();

    act(() => button("Record a voice note")?.click());
    mic.deny();
    await settle();

    const textarea = container.querySelector("textarea");
    expect(textarea).not.toBeNull();
    expect(document.activeElement).toBe(textarea);
    expect(button("Prefer to type?")).toBeUndefined();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Mic blocked - allow microphone access, or type instead",
    );

    // Typing and retrying the mic clears the error without collapsing the textarea.
    act(() => typeInto(textarea!, "Checkout button is broken"));
    act(() => button("Record a voice note")?.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector("textarea")?.value).toBe("Checkout button is broken");
  });

  // Every way the browser refuses the mic lands on the same fallback, and
  // the mic can still be tried again (Safari can refuse the first gesture).
  it.each([
    ["access denied", new DOMException("Permission denied", "NotAllowedError")],
    ["no microphone", new DOMException("Requested device not found", "NotFoundError")],
    ["mic in use elsewhere", new DOMException("Could not start audio source", "NotReadableError")],
    ["iframe without allow=microphone", new DOMException("Permissions policy", "NotAllowedError")],
    ["insecure page (no mediaDevices)", new TypeError("navigator.mediaDevices is undefined")],
    ["blocked by the browser", new DOMException("The operation is insecure", "SecurityError")],
  ])("falls back to typing when the mic fails: %s", async (_case, reason) => {
    act(() => root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />));
    act(() => button("Record a voice note")?.click());
    mic.deny(reason);
    await settle();

    expect(document.activeElement).toBe(container.querySelector("textarea"));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Mic blocked");

    act(() => button("Record a voice note")?.click());
    expect(mic.calls).toBe(2);
    mic.grant();
    await settle();
    expect(button("Stop recording")).toBeDefined();
  });

  it("opens the textarea but keeps focus on the mic when a clip is lost", async () => {
    mic.stop.mockResolvedValueOnce(new Blob([], { type: "audio/mp4" }));
    act(() => root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />));
    act(() => button("Record a voice note")?.click());
    mic.grant();
    await settle();
    const stopButton = button("Stop recording")!;
    stopButton.focus();
    await act(async () => stopButton.click());
    await settle();

    const textarea = container.querySelector("textarea");
    expect(textarea).not.toBeNull();
    expect(container.textContent).toContain("No audio recorded - try again");
    // the same button is now the mic again: a retry is one keypress away
    expect(document.activeElement).toBe(button("Record a voice note"));
    expect(textarea?.hasAttribute("data-autofocus")).toBe(false);
    expect(button("Record a voice note")?.hasAttribute("data-autofocus")).toBe(true);
  });

  it("does not take focus from the host page while the form is put away", async () => {
    mic.stop.mockResolvedValueOnce(new Blob([], { type: "audio/mp4" }));
    const host = document.createElement("input");
    document.body.appendChild(host);
    const render = (active: boolean) =>
      root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} active={active} />);
    try {
      act(() => render(true));
      act(() => button("Record a voice note")?.click());
      mic.grant();
      await settle();

      // The host closes the widget mid-recording, and the clip comes back empty.
      host.focus();
      act(() => render(false));
      await settle();

      expect(container.textContent).toContain("No audio recorded - try again");
      expect(container.querySelector("textarea")).not.toBeNull();
      expect(document.activeElement).toBe(host);
    } finally {
      host.remove();
    }
  });
});

describe("Send while a voice note records", () => {
  it("goes ahead while the mic prompt is up, and lets the mic go if it comes later", async () => {
    const onSubmit = vi.fn();
    act(() => root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} />));
    act(() => button("Prefer to type?")?.click());
    act(() => typeInto(container.querySelector("textarea")!, "Total is wrong"));
    act(() => button("Record a voice note")?.click());
    // a prompt the user ignores must not trap what they typed
    expect(button("Send")?.disabled).toBe(false);
    act(() => button("Send")?.click());
    expect(onSubmit).toHaveBeenCalledWith("Total is wrong", null);

    mic.grant();
    await settle();
    expect(mic.stop).toHaveBeenCalledOnce();
    expect(button("Stop recording")).toBeUndefined();
  });

  it("is held in the bug composer until the clip is in", async () => {
    const onSubmit = vi.fn();
    act(() => root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} />));
    act(() => button("Record a voice note")?.click());
    mic.grant();
    await settle();
    const sendBtn = button("Send")!;
    expect(sendBtn.disabled).toBe(false);
    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Stop recording before sending.");
    expect(sendBtn.getAttribute("aria-describedby")).toBeTruthy();
    expect(button("Stop recording")).toBeDefined();

    await act(async () => button("Stop recording")?.click());
    await settle();
    expect(container.textContent).not.toContain("Stop recording before sending.");
    expect(sendBtn.getAttribute("aria-describedby")).toBeNull();
    act(() => button("Send")?.click());
    expect(onSubmit).toHaveBeenCalledWith("", expect.any(Blob));
  });

  it("is held in the feature form until the clip is in", async () => {
    const onSubmit = vi.fn();
    act(() =>
      root.render(
        <FeatureComposer
          position="bottom-right"
          onScreenshot={() => {}}
          onRemoveScreenshot={() => {}}
          onCancel={() => {}}
          onSubmit={onSubmit}
        />,
      ),
    );
    act(() => typeInto(container.querySelector("textarea")!, "Dark mode"));
    const sendBtn = button("Send idea")!;
    expect(sendBtn.disabled).toBe(false);
    act(() => button("Record a voice note")?.click());
    mic.grant();
    await settle();
    expect(sendBtn.disabled).toBe(false);
    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Stop recording before sending.");
    expect(sendBtn.getAttribute("aria-describedby")).toBeTruthy();

    await act(async () => button("Stop recording")?.click());
    await settle();
    expect(container.textContent).not.toContain("Stop recording before sending.");
    act(() => button("Send idea")?.click());
    expect(onSubmit).toHaveBeenCalledWith("Dark mode", expect.any(Blob), undefined);
  });
});

describe("VoiceNote with a clip handed in", () => {
  /** Object URLs made and revoked, one fresh URL per call. */
  function trackUrls() {
    const made: string[] = [];
    const revoked: string[] = [];
    Object.assign(URL, {
      createObjectURL: () => {
        made.push(`blob:given-${made.length + 1}`);
        return made.at(-1);
      },
      revokeObjectURL: (url: string) => revoked.push(url),
    });
    return { made, revoked };
  }

  it("plays the clip back, and deleting it pauses, lets it go and brings the mic back with focus", async () => {
    const urls = trackUrls();
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const onDeleteClip = vi.fn();
    const onChange = vi.fn();
    const phases: string[] = [];
    const clip = new Blob(["voice"], { type: "audio/webm" });
    try {
      const render = (given?: Blob) =>
        root.render(
          <VoiceNote
            clip={given}
            onDeleteClip={onDeleteClip}
            onChange={onChange}
            onPhaseChange={(p) => phases.push(p)}
          />,
        );
      act(() => render(clip));
      expect(container.querySelector("audio")?.getAttribute("src")).toBe("blob:given-1");
      expect(phases.at(-1)).toBe("recorded");
      expect(button("Record a voice note")).toBeUndefined();

      await act(async () => button("Play voice note")?.click());
      expect(play).toHaveBeenCalledOnce();

      act(() => button("Delete voice note")?.click());
      expect(pause).toHaveBeenCalled();
      expect(onDeleteClip).toHaveBeenCalledOnce();
      expect(onChange).toHaveBeenCalledWith(null);
      expect(container.querySelector("audio")).toBeNull();
      expect(button("Record a voice note")).toBeDefined();
      expect(document.activeElement).toBe(button("Record a voice note"));
      expect(phases.at(-1)).toBe("idle");

      // The form drops the clip it handed in: its URL goes with it.
      act(() => render(undefined));
      expect(urls.revoked).toEqual(["blob:given-1"]);
    } finally {
      play.mockRestore();
      pause.mockRestore();
    }
  });

  it("pauses playback while the form is out of sight, as it is while sending", async () => {
    trackUrls();
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const clip = new Blob(["voice"]);
    const render = (hidden: boolean) =>
      root.render(
        <FormHiddenContext value={hidden}>
          <VoiceNote clip={clip} onChange={() => {}} />
        </FormHiddenContext>,
      );
    try {
      act(() => render(false));
      await act(async () => button("Play voice note")?.click());
      expect(pause).not.toHaveBeenCalled();
      act(() => render(true));
      expect(pause).toHaveBeenCalledOnce();
    } finally {
      play.mockRestore();
      pause.mockRestore();
    }
  });

  it("revokes the clip's URL when the clip is replaced and on unmount", () => {
    const urls = trackUrls();
    act(() => root.render(<VoiceNote clip={new Blob(["a"])} onChange={() => {}} />));
    act(() => root.render(<VoiceNote clip={new Blob(["b"])} onChange={() => {}} />));
    expect(urls.revoked).toEqual(["blob:given-1"]);
    expect(container.querySelector("audio")?.getAttribute("src")).toBe("blob:given-2");

    act(() => root.unmount());
    expect(urls.revoked).toEqual(["blob:given-1", "blob:given-2"]);
    root = createRoot(container);
  });

  it("draws the clip's bars and length from its decoded samples", async () => {
    trackUrls();
    const samples = Float32Array.from({ length: 64 }, (_, i) => (i < 32 ? 0.5 : 0));
    class FakeOfflineAudioContext {
      decodeAudioData = async () => ({ duration: 7.4, getChannelData: () => samples });
    }
    vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
    try {
      // jsdom's Blob can't hand over its bytes; a browser's can.
      const clip = Object.assign(new Blob(["voice"]), { arrayBuffer: async () => new ArrayBuffer(8) });
      act(() => root.render(<VoiceNote clip={clip} onChange={() => {}} />));
      await settle();
      expect(container.textContent).toContain("0:07");
      const bars = Array.from(
        container.querySelectorAll<HTMLElement>('[aria-hidden="true"] > span'),
        (b) => b.style.transform,
      );
      expect(bars).toHaveLength(32);
      expect(bars[0]).toBe("scaleY(1)");
      expect(bars[31]).toBe("scaleY(0.05)");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows the clip with flat bars where the browser can't decode it", async () => {
    trackUrls();
    class FailingOfflineAudioContext {
      decodeAudioData = async () => {
        throw new Error("EncodingError");
      };
    }
    vi.stubGlobal("OfflineAudioContext", FailingOfflineAudioContext);
    try {
      act(() => root.render(<VoiceNote clip={new Blob(["voice"])} onChange={() => {}} />));
      await settle();
      expect(button("Play voice note")).toBeDefined();
      expect(container.textContent).toContain("0:00");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Composer with the recording's voice", () => {
  it("plays the voice back, and deleting it leaves it out and offers the mic", () => {
    const onDeleteVoice = vi.fn();
    const onSubmit = vi.fn();
    const props = {
      sessionReady: true,
      position: "bottom-right" as const,
      onCancel: () => {},
      onSubmit,
      onDeleteVoice,
    };
    act(() => root.render(<Composer {...props} voiceCaptured voiceClip={new Blob(["voice"])} />));
    expect(container.textContent).toContain("Session recorded with voice");
    expect(button("Play voice note")).toBeDefined();
    expect(button("Record a voice note")).toBeUndefined();

    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    act(() => button("Delete voice note")?.click());
    pause.mockRestore();
    expect(onDeleteVoice).toHaveBeenCalledOnce();
    // The draft drops the voice: the form says so and asks for a note instead.
    act(() => root.render(<Composer {...props} />));
    expect(container.textContent).not.toContain("with voice");
    expect(button("Record a voice note")).toBeDefined();
    act(() => button("Send")?.click());
    expect(onSubmit).toHaveBeenCalledWith("", null);
  });

  it("only says a voice was caught when it isn't handed the clip", () => {
    act(() =>
      root.render(
        <Composer sessionReady voiceCaptured position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />,
      ),
    );
    expect(button("Play voice note")).toBeUndefined();
    expect(button("Record a voice note")).toBeUndefined();
  });

  it("exposes full caption and idle voice prompt via title attributes", () => {
    const longCaption = "A very long project caption that truncates inside the narrow widget panel";
    act(() =>
      root.render(
        <Composer sessionReady caption={longCaption} position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />,
      ),
    );
    const captionEl = container.querySelector<HTMLElement>("p.truncate");
    expect(captionEl?.title).toBe(longCaption);

    const promptSpan = container.querySelector<HTMLElement>("span.truncate");
    expect(promptSpan?.title).toBe("Say what went wrong");
  });
});

describe("VoiceNote live announcements", () => {
  it("announces requesting, recording started, and manual stop via LiveAnnouncerProvider without moving focus", async () => {
    act(() =>
      root.render(
        <LiveAnnouncerProvider>
          <VoiceNote onChange={() => {}} />
        </LiveAnnouncerProvider>,
      ),
    );

    const polite = () => container.querySelector('[data-tellfix-live="polite"]')?.textContent?.trim() ?? "";
    expect(polite()).toBe("");

    const recordBtn = button("Record a voice note")!;
    act(() => {
      recordBtn.focus();
      recordBtn.click();
    });
    expect(polite()).toBe("Waiting for the microphone...");
    expect(document.activeElement).toBe(recordBtn);

    mic.grant();
    await settle();
    expect(polite()).toBe("Recording started");

    const stopBtn = button("Stop recording")!;
    await act(async () => {
      stopBtn.focus();
      stopBtn.click();
    });
    await settle();
    expect(polite()).toBe("Recording stopped");
    expect(document.activeElement).toBe(stopBtn);
  });

  it("announces max-duration auto-stop when recording reaches MAX_SECS", async () => {
    vi.useFakeTimers();
    try {
      act(() =>
        root.render(
          <LiveAnnouncerProvider>
            <VoiceNote onChange={() => {}} />
          </LiveAnnouncerProvider>,
        ),
      );

      act(() => button("Record a voice note")?.click());
      mic.grant();
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const polite = () => container.querySelector('[data-tellfix-live="polite"]')?.textContent?.trim() ?? "";
      expect(polite()).toBe("Recording started");

      await act(async () => {
        vi.advanceTimersByTime(120_000);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(mic.stop).toHaveBeenCalledOnce();
      expect(polite()).toBe("Recording stopped: maximum duration reached");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays silent on initial mount when handed a pre-recorded clip", () => {
    act(() =>
      root.render(
        <LiveAnnouncerProvider>
          <VoiceNote clip={new Blob(["voice"])} onChange={() => {}} />
        </LiveAnnouncerProvider>,
      ),
    );

    const polite = container.querySelector('[data-tellfix-live="polite"]');
    expect(polite?.textContent).toBe("");
    expect(button("Play voice note")).toBeDefined();
  });
});

describe("Send, refused", () => {
  const box = () => container.querySelector("textarea")!;
  const alerts = () => [...container.querySelectorAll('[role="alert"]')].map((a) => a.textContent?.trim());
  const idea = (
    <FeatureComposer
      position="bottom-right"
      emailMode="optional"
      onScreenshot={() => {}}
      onRemoveScreenshot={() => {}}
      onCancel={() => {}}
      onSubmit={() => {}}
    />
  );
  const bug = (over: { capturePending?: boolean; captureFailed?: boolean }) => (
    <Composer position="bottom-right" emailMode="optional" onCancel={() => {}} onSubmit={() => {}} {...over} />
  );
  const record = async () => {
    act(() => button("Record a voice note")?.click());
    mic.grant();
    await settle();
  };

  it("says what is missing under the text box, and ties it to it", () => {
    act(() => root.render(idea));
    act(() => button("Send idea")?.click());
    const message = container.querySelector('[role="alert"]')!;
    expect(message.textContent).toBe("Describe your idea or record a voice note.");
    expect(box().getAttribute("aria-invalid")).toBe("true");
    expect(box().getAttribute("aria-describedby")).toBe(message.id);
    const email = container.querySelector('input[type="email"]')!;
    expect(message.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    act(() => typeInto(box(), "Dark mode"));
    expect(box().hasAttribute("aria-invalid")).toBe(false);
    act(() => typeInto(box(), ""));
    expect(alerts()).toEqual([]);
  });

  it("drops each message once it is dealt with", async () => {
    act(() => root.render(idea));
    act(() => button("Send idea")?.click());
    await record();
    expect(alerts()).toEqual([]);

    act(() => button("Send idea")?.click());
    expect(alerts()).toEqual(["Stop recording before sending."]);
    act(() => button("Stop recording")?.click());
    await settle();
    act(() => button("Delete voice note")?.click());
    await record();
    expect(alerts()).toEqual([]);
  });

  it("opens the box for a capture that fails late without taking the focus", () => {
    act(() => root.render(bug({ capturePending: true })));
    const email = container.querySelector<HTMLInputElement>('input[type="email"]')!;
    act(() => email.focus());
    act(() => root.render(bug({ captureFailed: true })));
    expect(box()).not.toBeNull();
    expect(document.activeElement).toBe(email);
  });

  it("moves on to typing when the mic is refused and there is no screenshot", async () => {
    act(() => root.render(bug({ captureFailed: true })));
    act(() => button("Record a voice note")?.focus());
    act(() => button("Record a voice note")?.click());
    mic.deny();
    await settle();
    expect(document.activeElement).toBe(box());
  });
});
