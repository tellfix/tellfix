import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "./Composer.tsx";
import { FeatureComposer } from "./FeatureComposer.tsx";
import { VoiceNote } from "./VoiceNote.tsx";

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
      mic.grant = () =>
        resolve({ stream: { getAudioTracks: () => [], getTracks: () => [] }, stop: mic.stop });
      mic.deny = (reason: Error = new DOMException("Permission denied", "NotAllowedError")) =>
        reject(reason);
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
const settle = () => act(async () => {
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
    expect(onError).toHaveBeenCalledWith(
      "Mic blocked - allow microphone access, or type instead",
      "mic",
    );
    expect(button("Record a voice note")?.disabled).toBe(false);
  });

  it("plays and deletes an initialUrl clip without revoking it, then reveals the mic control", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const revoke = vi.fn();
    Object.assign(URL, { revokeObjectURL: revoke });
    const onDiscardInitial = vi.fn();
    const onChange = vi.fn();
    try {
      act(() =>
        root.render(
          <VoiceNote
            initialUrl="blob:session-voice"
            onDiscardInitial={onDiscardInitial}
            onChange={onChange}
          />,
        ),
      );
      expect(button("Play voice note")).toBeDefined();
      expect(button("Delete voice note")).toBeDefined();
      expect(container.querySelector("audio")?.getAttribute("src")).toBe("blob:session-voice");

      await act(async () => button("Play voice note")?.click());
      expect(play).toHaveBeenCalledOnce();

      act(() => button("Delete voice note")?.click());
      expect(pause).toHaveBeenCalled();
      expect(onDiscardInitial).toHaveBeenCalledOnce();
      expect(onChange).toHaveBeenCalledWith(null);
      expect(revoke).not.toHaveBeenCalled();
      expect(button("Record a voice note")).toBeDefined();
    } finally {
      play.mockRestore();
      pause.mockRestore();
    }
  });

  it("resets to idle with a retry error when recording yields a 0-byte clip", async () => {
    const onChange = vi.fn();
    const onError = vi.fn();
    const phases: string[] = [];
    mic.stop.mockResolvedValueOnce(new Blob([], { type: "audio/mp4" }));

    act(() =>
      root.render(
        <VoiceNote onChange={onChange} onPhaseChange={(p) => phases.push(p)} onError={onError} />,
      ),
    );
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
    act(() =>
      root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />),
    );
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
    act(() =>
      root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />),
    );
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
    act(() =>
      root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />),
    );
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
      root.render(
        <Composer
          position="bottom-right"
          onCancel={() => {}}
          onSubmit={() => {}}
          active={active}
        />,
      );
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
    act(() =>
      root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} />),
    );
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
    act(() =>
      root.render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} />),
    );
    act(() => button("Record a voice note")?.click());
    mic.grant();
    await settle();
    expect(button("Send")?.disabled).toBe(true);

    await act(async () => button("Stop recording")?.click());
    await settle();
    expect(button("Send")?.disabled).toBe(false);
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
    expect(button("Send idea")?.disabled).toBe(false);
    act(() => button("Record a voice note")?.click());
    mic.grant();
    await settle();
    expect(button("Send idea")?.disabled).toBe(true);

    await act(async () => button("Stop recording")?.click());
    await settle();
    act(() => button("Send idea")?.click());
    expect(onSubmit).toHaveBeenCalledWith("Dark mode", expect.any(Blob), undefined);
  });
});
