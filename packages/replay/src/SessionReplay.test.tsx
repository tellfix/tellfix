import { act, createRef, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SessionReplay,
  type SessionReplayHandle,
  type SessionReplayMarker,
  type SessionReplayMeta,
} from "./SessionReplay.tsx";

// jsdom can't run a real Replayer; this one only has to exist and answer the
// few calls the player makes. Created by hand, so a test can hold it back.
const replayers = vi.hoisted(() => ({
  created: 0,
  calls: [] as string[],
  configs: [] as Array<Record<string, unknown>>,
  options: [] as Array<Record<string, unknown>>,
  totalTime: 1000,
  currentTime: 0,
  skipping: false,
  last: null as { wrapper: HTMLDivElement; iframe: HTMLIFrameElement } | null,
}));
vi.mock("@rrweb/replay", () => ({
  Replayer: class {
    wrapper = document.createElement("div");
    iframe = document.createElement("iframe");
    speedService = { state: { matches: (s: string) => s === "skipping" && replayers.skipping } };
    constructor(_events: unknown, opts?: Record<string, unknown>) {
      replayers.created += 1;
      replayers.options.push(opts ?? {});
      replayers.last = this;
    }
    getMetaData() {
      return { startTime: 0, endTime: replayers.totalTime, totalTime: replayers.totalTime };
    }
    getCurrentTime() {
      return replayers.currentTime;
    }
    pause(ms?: number) {
      replayers.calls.push(ms === undefined ? "pause" : `pause ${ms}`);
    }
    play(ms?: number) {
      replayers.calls.push(ms === undefined ? "play" : `play ${ms}`);
    }
    setConfig(config: Record<string, unknown>) {
      replayers.configs.push(config);
    }
    on() {}
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const log = JSON.stringify({ v: 1, events: [{ type: 4 }, { type: 2 }] });
/** Settle the fetch, the parse and the lazy import of the replayer. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
  });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  replayers.created = 0;
  replayers.calls = [];
  replayers.configs = [];
  replayers.options = [];
  replayers.totalTime = 1000;
  replayers.currentTime = 0;
  replayers.skipping = false;
  replayers.last = null;
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const play = () => container.querySelector<HTMLButtonElement>(".bb-replay__btn--primary");
const range = () => container.querySelector<HTMLInputElement>(".bb-replay__range");
/** Moves the scrubber the way a drag does: a new value, then React's input event. */
function scrubTo(ms: number) {
  const el = range();
  if (!el) throw new Error("no scrubber");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, String(ms));
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
const error = () => container.querySelector(".bb-replay__error-text")?.textContent ?? null;
const retryButton = () => container.querySelector<HTMLButtonElement>(".bb-replay__retry");

describe("SessionReplay", () => {
  it("can't be played until the replayer is up", async () => {
    let respond: (r: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (respond = resolve))),
    );
    act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} />));
    expect(play()?.disabled).toBe(true);
    expect(play()?.getAttribute("aria-label")).toBe("Loading recording");

    respond(new Response(log));
    await settle();
    expect(replayers.created).toBe(1);
    expect(play()?.disabled).toBe(false);
    expect(play()?.getAttribute("aria-label")).toBe("Play");
  });

  it("loads the next url after one that failed", async () => {
    const fetchLog = vi.fn(async (url: string) =>
      url === "/missing.json" ? new Response("", { status: 404 }) : new Response(log),
    );
    vi.stubGlobal("fetch", fetchLog);

    act(() => root.render(<SessionReplay url="/missing.json" vw={800} vh={600} />));
    await settle();
    expect(error()).toBe("Session fetch failed (404)");
    const errEl = container.querySelector(".bb-replay__error");
    expect(errEl?.getAttribute("role")).toBe("alert");
    expect(errEl?.getAttribute("aria-live")).toBe("assertive");

    act(() => root.render(<SessionReplay url="/b.json" vw={800} vh={600} />));
    // the old error is gone as soon as the url changes
    expect(error()).toBeNull();
    await settle();
    expect(fetchLog).toHaveBeenLastCalledWith("/b.json", expect.anything());
    expect(error()).toBeNull();
    expect(replayers.created).toBe(1);
    expect(play()?.disabled).toBe(false);
  });

  it("unzips a gzipped log by its bytes, whatever its url", async () => {
    const zipped = await new Response(new Response(log).body!.pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
    const answer = vi.fn<() => Promise<Response>>();
    vi.stubGlobal("fetch", answer);
    const load = async (url: string, body: BodyInit) => {
      answer.mockResolvedValueOnce(new Response(body));
      const before = replayers.created;
      act(() => root.render(<SessionReplay url={url} vw={800} vh={600} />));
      await vi.waitFor(async () => {
        await settle();
        expect(replayers.created).toBe(before + 1);
      });
      expect(error()).toBeNull();
    };
    // A shared report's url has no extension; a server may have unzipped a `.gz`.
    await load("/api/shared/tfs_1/files/session", zipped);
    await load("/session.json.gz", log);
  });

  it("plays a url whose earlier load failed, once it loads", async () => {
    let aFails = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/a.json" && aFails ? new Response("", { status: 503 }) : new Response(log),
      ),
    );
    const player = () => container.querySelector<HTMLElement>(".bb-replay");

    act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} />));
    await settle();
    expect(error()).toBe("Session fetch failed (503)");
    expect(player()?.hidden).toBe(true);

    act(() => root.render(<SessionReplay url="/b.json" vw={800} vh={600} />));
    await settle();
    aFails = false;
    act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} />));
    // not the old failure while it loads again
    expect(error()).toBeNull();
    await settle();
    expect(error()).toBeNull();
    expect(player()?.hidden).toBe(false);
    expect(play()?.disabled).toBe(false);
  });

  it("holds playback still while the scrubber is dragged, then plays on from where it landed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} />));
    await settle();
    act(() => play()?.click());
    expect(replayers.calls.at(-1)).toBe("play 0");
    replayers.calls = [];

    act(() => {
      range()?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    });
    act(() => scrubTo(400));
    act(() => scrubTo(650));
    // every position is shown paused; nothing plays from it mid-drag
    expect(replayers.calls).toEqual(["pause", "pause 400", "pause 650"]);
    // still reads as playing: the drag is a pause the person didn't ask for
    expect(play()?.getAttribute("aria-label")).toBe("Pause");

    // let go off the bar: the release still ends the scrub
    act(() => {
      document.body.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 }));
    });
    expect(replayers.calls.at(-1)).toBe("play 650");
  });

  it("stays paused after a scrub that started paused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} />));
    await settle();
    replayers.calls = [];

    act(() => {
      range()?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    });
    act(() => scrubTo(300));
    act(() => {
      range()?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 }));
    });
    expect(replayers.calls).toEqual(["pause 300"]);
    expect(play()?.getAttribute("aria-label")).toBe("Play");
  });

  it("ends a scrub when the window loses focus mid-drag", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} />));
    await settle();
    act(() => play()?.click());
    act(() => {
      range()?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    });
    act(() => scrubTo(200));
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(replayers.calls.at(-1)).toBe("play 200");
    // a later drag plays on from its own landing spot, not frozen
    act(() => scrubTo(800));
    expect(replayers.calls.at(-1)).toBe("play 800");
  });

  it("doesn't scrub on a right-click", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} />));
    await settle();
    act(() => play()?.click());
    replayers.calls = [];
    act(() => {
      range()?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2 }));
    });
    expect(replayers.calls).toEqual([]);
  });

  it("reports metadata, emits time changes, exposes imperative seek, and seeks when clicking a marker", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    const handle = createRef<SessionReplayHandle>();
    let meta: SessionReplayMeta | null = null;
    const times: number[] = [];

    act(() =>
      root.render(
        <SessionReplay
          ref={handle}
          url="/a.json"
          vw={800}
          vh={600}
          onMeta={(m) => (meta = m)}
          onTimeChange={(ms) => times.push(ms)}
          markers={[{ at: 400, label: "POST /api/checkout (500)" }]}
        />,
      ),
    );
    await settle();
    expect(meta).toEqual({ startTime: 0, totalTime: 1000 });

    act(() => handle.current?.seek(250));
    expect(replayers.calls.at(-1)).toBe("pause 250");
    expect(times.at(-1)).toBe(250);

    // Clamping negative and overflow values
    act(() => handle.current?.seek(-100));
    expect(replayers.calls.at(-1)).toBe("pause 0");

    const marker = container.querySelector<HTMLButtonElement>(".bb-replay__marker");
    expect(marker?.getAttribute("aria-label")).toBe("POST /api/checkout (500)");
    expect(container.querySelector<HTMLElement>(".bb-replay__tick--error")?.style.left).toBe("40%");
    act(() => marker?.click());
    expect(replayers.calls.at(-1)).toBe("pause 400");
    expect(times.at(-1)).toBe(400);
  });

  describe("markers", () => {
    const at = (ms: number, label: string) => ({ at: ms, label });
    async function show(markers: SessionReplayMarker[] | undefined, width = 400) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(log)),
      );
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
      replayers.totalTime = 1000;
      act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} markers={markers} />));
      await settle();
    }
    const buttons = () => [...container.querySelectorAll<HTMLButtonElement>(".bb-replay__marker")];
    const box = (b: HTMLButtonElement) => {
      const left = Number(b.style.left.replace("px", ""));
      return { left, right: left + Number(b.style.width.replace("px", "")) };
    };

    it("shows every failure, and reaches each of those that share a button by pressing it again", async () => {
      await show([
        at(700, "GET /cart (502)"),
        at(125, "Uncaught TypeError"),
        at(150, "POST /pay (500)"),
        at(150, "Later"),
      ]);
      const rail = container.querySelector(".bb-replay__markers");
      expect(rail?.nextElementSibling).toBe(container.querySelector(".bb-replay__range"));
      const ticks = [...container.querySelectorAll<HTMLElement>(".bb-replay__tick")];
      expect(ticks.map((t) => t.style.left)).toEqual(["12.5%", "15%", "15%", "70%"]);

      expect(buttons().map((b) => b.getAttribute("aria-label"))).toEqual([
        "Uncaught TypeError, POST /pay (500), Later",
        "GET /cart (502)",
      ]);
      const [first, second] = buttons();
      for (const [button, call] of [
        [first, "pause 125"],
        [first, "pause 150"],
        [first, "pause 125"],
        [second, "pause 700"],
        [first, "pause 125"],
      ] as const) {
        act(() => button?.click());
        expect(replayers.calls.at(-1)).toBe(call);
      }
    });

    it.each([240, 263, 400, 1003])(
      "keeps targets 24px or wider, apart, and over their own ticks at %ipx",
      async (width) => {
        const times = [0, 1, 58, 60, 90, 110, 260, 500, 519, 640, 760, 761, 999, 1000];
        await show(
          times.map((ms) => at(ms, `at ${ms}`)),
          width,
        );
        const boxes = buttons().map(box);
        for (const [i, b] of boxes.entries()) {
          expect(b.right - b.left).toBeGreaterThanOrEqual(24);
          expect(b.left).toBeGreaterThanOrEqual((boxes[i - 1]?.right ?? -12) - 0.001);
        }
        for (const ms of times) {
          const px = (ms / 1000) * width;
          const over = buttons().filter((b) => box(b).left <= px && box(b).right >= px);
          expect(over.some((b) => b.title.split("\n").includes(`at ${ms}`))).toBe(true);
        }
      },
    );

    it.each([240, 263, 400, 1003])(
      "keeps targets 44px or wider, apart, and over their own ticks at %ipx on coarse pointers",
      async (width) => {
        vi.stubGlobal(
          "matchMedia",
          vi.fn((query: string) => ({
            matches: query === "(pointer: coarse)",
            media: query,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          })),
        );
        const times = [0, 1, 60, 110, 260, 500, 519, 640, 760, 761, 999, 1000];
        await show(
          times.map((ms) => at(ms, `at ${ms}`)),
          width,
        );
        const boxes = buttons().map(box);
        for (const [i, b] of boxes.entries()) {
          expect(b.right - b.left).toBeGreaterThanOrEqual(44);
          // Past the rail's ends only by the bar's 8px gap: Play is right beside it.
          expect(b.left).toBeGreaterThanOrEqual((boxes[i - 1]?.right ?? -8) - 0.001);
          expect(b.right).toBeLessThanOrEqual(width + 8.001);
        }
        for (const ms of times) {
          const px = (ms / 1000) * width;
          const over = buttons().filter((b) => box(b).left <= px && box(b).right >= px);
          expect(over.some((b) => b.title.split("\n").includes(`at ${ms}`))).toBe(true);
        }
      },
    );

    it("updates marker target widths when pointer coarseness changes", async () => {
      const listeners = new Set<(e: MediaQueryListEvent) => void>();
      let matches = false;
      vi.stubGlobal(
        "matchMedia",
        vi.fn((query: string) => ({
          get matches() {
            return query === "(pointer: coarse)" ? matches : false;
          },
          media: query,
          addEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => listeners.add(cb),
          removeEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => listeners.delete(cb),
        })),
      );
      await show([at(250, "First"), at(320, "Second")], 400);
      expect(buttons()).toHaveLength(2);
      expect(buttons().every((b) => box(b).right - box(b).left >= 24)).toBe(true);

      matches = true;
      act(() => {
        for (const cb of listeners) cb({ matches: true } as MediaQueryListEvent);
      });
      expect(buttons()).toHaveLength(1);
      expect(box(buttons()[0]!).right - box(buttons()[0]!).left).toBeGreaterThanOrEqual(44);
    });

    it("names the first few of many, and keeps the row only when markers may come", async () => {
      await show(Array.from({ length: 9 }, (_, i) => at(500, `Error ${i + 1}`)));
      expect(buttons().map((b) => b.title)).toEqual(["Error 1\nError 2\nError 3\nError 4\nError 5\n+4 more"]);
      act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} markers={[]} />));
      expect(container.querySelector(".bb-replay__markers")).not.toBeNull();
      expect(buttons()).toHaveLength(0);
      act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} />));
      expect(container.querySelector(".bb-replay__markers")).toBeNull();
    });
  });

  it("cycles playback speed and keeps voice playbackRate synchronized", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    act(() => root.render(<SessionReplay url="/a.json" audioUrl="/v.webm" vw={800} vh={600} defaultSpeed={1.5} />));
    await settle();

    const speedBtn = container.querySelector<HTMLButtonElement>(".bb-replay__text-btn--speed");
    const audio = container.querySelector<HTMLAudioElement>("audio");
    expect(speedBtn?.textContent).toBe("1.5x");
    expect(replayers.options[0]?.speed).toBe(1.5);
    expect(audio?.playbackRate).toBe(1.5);

    act(() => speedBtn?.click());
    expect(speedBtn?.textContent).toBe("2x");
    expect(replayers.configs.at(-1)).toEqual({ speed: 2 });
    expect(audio?.playbackRate).toBe(2);

    act(() => speedBtn?.click());
    expect(speedBtn?.textContent).toBe("1x");
    expect(replayers.configs.at(-1)).toEqual({ speed: 1 });
    expect(audio?.playbackRate).toBe(1);

    act(() => speedBtn?.click());
    expect(speedBtn?.textContent).toBe("1.5x");
    expect(replayers.configs.at(-1)).toEqual({ speed: 1.5 });
    expect(audio?.playbackRate).toBe(1.5);
  });

  it("defaults Skip idle based on audioUrl and updates replayer config on toggle", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} />));
    await settle();

    const skipBtn = () => container.querySelector<HTMLButtonElement>("button[aria-pressed]");
    expect(skipBtn()?.textContent).toBe("Skip idle");
    expect(skipBtn()?.getAttribute("aria-pressed")).toBe("true");
    expect(replayers.options[0]?.skipInactive).toBe(true);

    act(() => skipBtn()?.click());
    expect(skipBtn()?.getAttribute("aria-pressed")).toBe("false");
    expect(replayers.configs.at(-1)).toEqual({ skipInactive: false });

    act(() => root.render(<SessionReplay url="/b.json" audioUrl="/v.webm" vw={800} vh={600} />));
    await settle();
    expect(skipBtn()?.getAttribute("aria-pressed")).toBe("false");
    expect(replayers.options[1]?.skipInactive).toBe(false);

    act(() => skipBtn()?.click());
    expect(skipBtn()?.getAttribute("aria-pressed")).toBe("true");
    expect(replayers.configs.at(-1)).toEqual({ skipInactive: true });
  });

  it("exposes accessible scrubber step, label, and formatted valuetext", async () => {
    replayers.totalTime = 102000;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} />));
    await settle();

    const el = range();
    // 1 ms, so the thumb glides while playing and a drag reaches the very end
    expect(el?.step).toBe("1");
    expect(el?.getAttribute("aria-label")).toBe("Session timeline");
    expect(el?.getAttribute("aria-valuetext")).toBe("0:00 of 1:42");

    act(() => scrubTo(14000));
    expect(el?.getAttribute("aria-valuetext")).toBe("0:14 of 1:42");

    // a length that isn't whole seconds can still be scrubbed to its end
    replayers.totalTime = 2500;
    act(() => root.render(<SessionReplay url="/short.json" vw={800} vh={600} />));
    await settle();
    act(() => scrubTo(2500));
    expect(range()?.value).toBe("2500");
    act(() => scrubTo(1234));
    expect(range()?.value).toBe("1234");
  });

  it("handles keyboard shortcuts on the focusable player without intercepting dashboard keys", async () => {
    replayers.totalTime = 20000;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    act(() => root.render(<SessionReplay url="/a.json" audioUrl="/v.webm" vw={800} vh={600} />));
    await settle();

    const player = container.querySelector<HTMLElement>(".bb-replay");
    const speedBtn = container.querySelector<HTMLButtonElement>(".bb-replay__text-btn--speed");
    const audio = container.querySelector<HTMLAudioElement>("audio");
    expect(player?.tabIndex).toBe(0);
    expect(player?.getAttribute("role")).toBe("region");
    expect(player?.getAttribute("aria-label")).toBe("Session replay");

    // Space toggles playback and prevents scrolling
    const spaceEv = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    act(() => {
      player?.dispatchEvent(spaceEv);
    });
    expect(spaceEv.defaultPrevented).toBe(true);
    expect(play()?.getAttribute("aria-label")).toBe("Pause");

    // ArrowRight jumps forward 5000ms, ArrowLeft jumps back 5000ms
    const rightEv = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    act(() => {
      player?.dispatchEvent(rightEv);
    });
    expect(rightEv.defaultPrevented).toBe(true);
    expect(replayers.calls.at(-1)).toBe("play 5000");

    const leftEv = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
    act(() => {
      player?.dispatchEvent(leftEv);
    });
    expect(leftEv.defaultPrevented).toBe(true);
    expect(replayers.calls.at(-1)).toBe("play 0");

    // m toggles mute when audioUrl exists
    const muteEv = new KeyboardEvent("keydown", { key: "m", bubbles: true, cancelable: true });
    act(() => {
      player?.dispatchEvent(muteEv);
    });
    expect(muteEv.defaultPrevented).toBe(true);
    expect(audio?.muted).toBe(true);

    // ] and [ step speed up and down
    act(() => {
      player?.dispatchEvent(new KeyboardEvent("keydown", { key: "]", bubbles: true, cancelable: true }));
    });
    expect(speedBtn?.textContent).toBe("1.5x");
    act(() => {
      player?.dispatchEvent(new KeyboardEvent("keydown", { key: "[", bubbles: true, cancelable: true }));
    });
    expect(speedBtn?.textContent).toBe("1x");

    // Modifier keys are ignored
    const modEv = new KeyboardEvent("keydown", { key: " ", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      player?.dispatchEvent(modEv);
    });
    expect(modEv.defaultPrevented).toBe(false);

    // Dashboard triage keys (j, k, a, e) are not intercepted
    for (const key of ["j", "k", "a", "e"]) {
      const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      act(() => {
        player?.dispatchEvent(ev);
      });
      expect(ev.defaultPrevented).toBe(false);
    }

    // Arrow keys on the scrubber move 1 s, not the player's 5 s, nor its native 1 ms
    const rangeArrow = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    act(() => {
      range()?.dispatchEvent(rangeArrow);
    });
    expect(rangeArrow.defaultPrevented).toBe(true);
    expect(replayers.calls.at(-1)).toBe("play 1000");
    act(() => {
      range()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    expect(replayers.calls.at(-1)).toBe("play 0");
  });

  it("leaves keys typed in a field elsewhere on the page alone", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    act(() => root.render(<SessionReplay url="/a.json" audioUrl="/v.webm" vw={800} vh={600} />));
    await settle();
    const comment = document.createElement("textarea");
    document.body.appendChild(comment);
    try {
      for (const key of [" ", "ArrowLeft", "ArrowRight", "m", "[", "]"]) {
        const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        comment.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(false);
      }
      expect(play()?.getAttribute("aria-label")).toBe("Play");
      expect(container.querySelector("audio")?.muted).toBe(false);
    } finally {
      comment.remove();
    }
  });

  it("starts at 1x when defaultSpeed isn't one of the speeds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} defaultSpeed={3 as 2} />));
    await settle();
    const speedBtn = container.querySelector<HTMLButtonElement>(".bb-replay__text-btn--speed");
    expect(speedBtn?.textContent).toBe("1x");
    expect(replayers.options[0]?.speed).toBe(1);
    act(() => speedBtn?.click());
    expect(speedBtn?.textContent).toBe("1.5x");
  });

  it("holds the voice while Skip idle fast-forwards, and picks it up after", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const tick = () => act(() => frames.splice(0).forEach((cb) => cb(0)));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    replayers.totalTime = 60000;
    act(() => root.render(<SessionReplay url="/a.json" audioUrl="/v.webm" vw={800} vh={600} />));
    await settle();
    const audio = container.querySelector<HTMLAudioElement>("audio");
    if (!audio) throw new Error("no audio");
    const playVoice = vi.mocked(HTMLMediaElement.prototype.play);
    const pauseVoice = vi.mocked(HTMLMediaElement.prototype.pause);
    act(() => play()?.click());

    replayers.skipping = true;
    replayers.currentTime = 30000;
    playVoice.mockClear();
    pauseVoice.mockClear();
    tick();
    expect(playVoice).not.toHaveBeenCalled();
    expect(pauseVoice).toHaveBeenCalled();

    replayers.skipping = false;
    tick();
    expect(playVoice).toHaveBeenCalled();
    expect(audio.currentTime).toBe(30);
  });

  it("keeps the shown recording's voice offset when an earlier load finishes late", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    let respondA: (r: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url === "/a.json"
          ? new Promise<Response>((resolve) => (respondA = resolve))
          : Promise.resolve(new Response(log)),
      ),
    );
    act(() => root.render(<SessionReplay url="/a.json" audioUrl="/a.webm" vw={800} vh={600} />));
    act(() => root.render(<SessionReplay url="/b.json" audioUrl="/b.webm" vw={800} vh={600} />));
    await settle();
    // A's log, with the mic starting 5 s in, lands after B is up
    respondA(new Response(JSON.stringify({ v: 1, audioOffsetMs: 5000, events: [{ type: 4 }, { type: 2 }] })));
    await settle();

    const playVoice = vi.mocked(HTMLMediaElement.prototype.play);
    playVoice.mockClear();
    act(() => play()?.click());
    act(() => frames.splice(0).forEach((cb) => cb(0)));
    // B has no offset: its voice starts with the replay, at 0
    expect(playVoice).toHaveBeenCalled();
  });

  it("shows static Loading recording text while loading and hides it when ready", async () => {
    let respond: (r: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (respond = resolve))),
    );
    act(() => root.render(<SessionReplay url="/a.json" vw={800} vh={600} />));

    const status = () => container.querySelector<HTMLElement>(".bb-replay__frame [role='status']");
    expect(status()?.textContent).toBe("Loading recording");
    expect(status()?.getAttribute("aria-live")).toBe("polite");

    respond(new Response(log));
    await settle();
    expect(status()).toBeNull();
  });

  it("recalculates frame height and wrapper scale via ResizeObserver", async () => {
    let onResize: ResizeObserverCallback | null = null;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          onResize = cb;
        }
        observe = observe;
        disconnect = disconnect;
        unobserve = vi.fn();
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );

    act(() => root.render(<SessionReplay url="/a.json" vw={1000} vh={500} />));
    const frame = container.querySelector<HTMLDivElement>(".bb-replay__frame");
    expect(observe).toHaveBeenCalledWith(frame);

    let width = 800;
    if (frame) {
      Object.defineProperty(frame, "clientWidth", { configurable: true, get: () => width });
    }
    await settle();

    // the height is CSS's (aspect-ratio): writing it from the observer would loop
    expect(frame?.style.aspectRatio).toBe("1000 / 500");
    expect(frame?.style.height).toBe("");
    expect(replayers.last?.wrapper.style.transform).toBe("scale(0.8) translate(-50%, -50%)");

    width = 500;
    act(() => {
      onResize?.([], {} as ResizeObserver);
    });
    expect(frame?.style.height).toBe("");
    expect(replayers.last?.wrapper.style.transform).toBe("scale(0.5) translate(-50%, -50%)");

    act(() => root.unmount());
    expect(disconnect).toHaveBeenCalled();
  });

  it("retries fetching the recording and mounts the player when Try again is clicked", async () => {
    let failedOnce = false;
    const fetchLog = vi.fn(async () => {
      if (!failedOnce) {
        failedOnce = true;
        return new Response("", { status: 503 });
      }
      return new Response(log);
    });
    vi.stubGlobal("fetch", fetchLog);
    const player = () => container.querySelector<HTMLElement>(".bb-replay");

    act(() => root.render(<SessionReplay url="/retry.json" vw={800} vh={600} />));
    await settle();
    expect(error()).toBe("Session fetch failed (503)");
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(player()?.hidden).toBe(true);
    expect(retryButton()?.textContent).toBe("Try again");

    act(() => retryButton()?.click());
    expect(error()).toBeNull();
    await settle();

    expect(fetchLog).toHaveBeenCalledTimes(2);
    expect(error()).toBeNull();
    expect(player()?.hidden).toBe(false);
    expect(replayers.created).toBe(1);
    expect(play()?.disabled).toBe(false);
  });

  it("offers no Try again for a recording too short to replay", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ v: 1, events: [{ type: 4 }] }))),
    );

    act(() => root.render(<SessionReplay url="/short.json" vw={800} vh={600} />));
    await settle();

    expect(error()).toBe("Recording too short to replay");
    expect(retryButton()).toBeNull();
  });

  it("updates scrubber and clock via DOM refs with zero React re-renders across 60 animation frames", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const tick = () => act(() => frames.splice(0).forEach((cb) => cb(0)));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    replayers.totalTime = 10000;

    const markers = Array.from({ length: 20 }, (_, i) => ({
      at: i * 500,
      label: `Error ${i + 1}`,
      tone: "error" as const,
    }));
    const times: number[] = [];
    let renders = 0;

    act(() =>
      root.render(
        <Profiler
          id="replay"
          onRender={() => {
            renders += 1;
          }}
        >
          <SessionReplay url="/a.json" vw={800} vh={600} markers={markers} onTimeChange={(ms) => times.push(ms)} />
        </Profiler>,
      ),
    );
    await settle();

    const scrubber = range();
    const clock = container.querySelector<HTMLSpanElement>(".bb-replay__clock");
    if (!scrubber || !clock) throw new Error("missing scrubber or clock");
    expect(clock.textContent).toBe("0:00 / 0:10");
    expect(scrubber.getAttribute("aria-valuetext")).toBe("0:00 of 0:10");

    // Start playback, then reset render counter so only active playback frames are measured
    act(() => play()?.click());
    renders = 0;
    times.length = 0;

    const setAttrSpy = vi.spyOn(scrubber, "setAttribute");

    // Drive 60 animation frames advancing 50 ms per frame (0 -> 3000 ms across 3 whole seconds)
    for (let i = 1; i <= 60; i += 1) {
      replayers.currentTime = i * 50;
      tick();
      expect(scrubber.value).toBe(String(i * 50));
    }

    expect(renders).toBe(0);
    expect(times).toHaveLength(60);
    expect(times[0]).toBe(50);
    expect(times[59]).toBe(3000);
    expect(clock.textContent).toBe("0:03 / 0:10");
    expect(scrubber.getAttribute("aria-valuetext")).toBe("0:03 of 0:10");
    // aria-valuetext should only be written when the floored second crosses 1s, 2s, and 3s
    const valuetextWrites = setAttrSpy.mock.calls.filter(([name]) => name === "aria-valuetext");
    expect(valuetextWrites).toHaveLength(3);
  });

  it("keeps scrubber and clock in sync across imperative seek, unrelated re-renders, and recording switches", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(log)),
    );
    replayers.totalTime = 15000;
    const handle = createRef<SessionReplayHandle>();

    act(() => root.render(<SessionReplay ref={handle} url="/a.json" vw={800} vh={600} />));
    await settle();

    const scrubber = range();
    const clock = container.querySelector<HTMLSpanElement>(".bb-replay__clock");
    const speedBtn = container.querySelector<HTMLButtonElement>(".bb-replay__text-btn--speed");
    if (!scrubber || !clock || !speedBtn) throw new Error("missing controls");

    act(() => handle.current?.seek(7450));
    expect(scrubber.value).toBe("7450");
    expect(clock.textContent).toBe("0:07 / 0:15");
    expect(scrubber.getAttribute("aria-valuetext")).toBe("0:07 of 0:15");

    // Unrelated state updates (e.g. changing speed) must not clobber imperative DOM state
    act(() => speedBtn.click());
    expect(speedBtn.textContent).toBe("1.5x");
    expect(scrubber.value).toBe("7450");
    expect(clock.textContent).toBe("0:07 / 0:15");
    expect(scrubber.getAttribute("aria-valuetext")).toBe("0:07 of 0:15");

    // Switching to another recording resets scrubber, clock, and valuetext cleanly
    replayers.totalTime = 5000;
    act(() => root.render(<SessionReplay ref={handle} url="/b.json" vw={800} vh={600} />));
    await settle();
    expect(scrubber.value).toBe("0");
    expect(clock.textContent).toBe("0:00 / 0:05");
    expect(scrubber.getAttribute("aria-valuetext")).toBe("0:00 of 0:05");
  });

  describe("fullscreen and expanded overlay", () => {
    const fsButton = () =>
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Enter fullscreen"], button[aria-label="Exit fullscreen"]',
      );

    function mockFullscreenApi(opts: { enabled: boolean; reject?: boolean }) {
      let current: Element | null = null;
      const enter = (el: Element) => {
        current = el;
        document.dispatchEvent(new Event("fullscreenchange"));
      };
      const requestFullscreen = vi.fn(function (this: Element) {
        if (opts.reject) return Promise.reject(new Error("Fullscreen disallowed"));
        enter(this);
        return Promise.resolve();
      });
      const exitFullscreen = vi.fn(() => {
        current = null;
        document.dispatchEvent(new Event("fullscreenchange"));
        return Promise.resolve();
      });
      Object.defineProperty(document, "fullscreenEnabled", { configurable: true, get: () => opts.enabled });
      Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => current });
      Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exitFullscreen });
      Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
        configurable: true,
        value: requestFullscreen,
      });
      return {
        requestFullscreen,
        exitFullscreen,
        restore() {
          delete (document as unknown as Record<string, unknown>).fullscreenEnabled;
          delete (document as unknown as Record<string, unknown>).fullscreenElement;
          delete (document as unknown as Record<string, unknown>).exitFullscreen;
          delete (HTMLElement.prototype as unknown as Record<string, unknown>).requestFullscreen;
        },
      };
    }

    it("enters and exits native fullscreen via the button, syncing fullscreenchange without remounting", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(log)),
      );
      const fs = mockFullscreenApi({ enabled: true });
      const handle = createRef<SessionReplayHandle>();
      replayers.totalTime = 10000;
      try {
        act(() => root.render(<SessionReplay ref={handle} url="/a.json" vw={1440} vh={900} />));
        await settle();
        act(() => handle.current?.seek(4200));

        const player = container.querySelector<HTMLDivElement>(".bb-replay");
        const frame = container.querySelector<HTMLDivElement>(".bb-replay__frame");
        const btn = fsButton();
        expect(btn?.getAttribute("aria-label")).toBe("Enter fullscreen");
        expect(btn?.getAttribute("aria-pressed")).toBe("false");
        expect(frame?.style.aspectRatio).toBe("1440 / 900");

        act(() => btn?.click());
        expect(fs.requestFullscreen).toHaveBeenCalledTimes(1);
        expect(fs.requestFullscreen.mock.instances[0]).toBe(player);
        expect(btn?.getAttribute("aria-label")).toBe("Exit fullscreen");
        expect(btn?.getAttribute("aria-pressed")).toBe("true");
        expect(player?.classList.contains("bb-replay--expanded")).toBe(false);
        expect(frame?.style.aspectRatio).toBe("");
        expect(replayers.created).toBe(1);
        expect(range()?.value).toBe("4200");

        act(() => btn?.click());
        expect(fs.exitFullscreen).toHaveBeenCalledTimes(1);
        expect(btn?.getAttribute("aria-label")).toBe("Enter fullscreen");
        expect(btn?.getAttribute("aria-pressed")).toBe("false");
        expect(frame?.style.aspectRatio).toBe("1440 / 900");
        expect(replayers.created).toBe(1);
        expect(range()?.value).toBe("4200");
        expect(document.activeElement).toBe(btn);
      } finally {
        fs.restore();
      }
    });

    it("falls back to an in-viewport overlay when fullscreenEnabled is false, locks scroll, and exits on Escape", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(log)),
      );
      const fs = mockFullscreenApi({ enabled: false });
      const handle = createRef<SessionReplayHandle>();
      replayers.totalTime = 10000;
      document.body.style.overflow = "auto";
      try {
        act(() => root.render(<SessionReplay ref={handle} url="/a.json" vw={1440} vh={900} />));
        await settle();
        act(() => handle.current?.seek(3500));

        const player = container.querySelector<HTMLDivElement>(".bb-replay");
        const btn = fsButton();
        act(() => btn?.click());

        expect(fs.requestFullscreen).not.toHaveBeenCalled();
        expect(player?.classList.contains("bb-replay--expanded")).toBe(true);
        expect(btn?.getAttribute("aria-label")).toBe("Exit fullscreen");
        expect(btn?.getAttribute("aria-pressed")).toBe("true");
        expect(document.body.style.overflow).toBe("hidden");
        expect(replayers.created).toBe(1);

        // Move focus elsewhere, then exit with Escape: scroll and toggle focus restore
        player?.focus();
        const escEv = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
        act(() => {
          window.dispatchEvent(escEv);
        });
        expect(escEv.defaultPrevented).toBe(true);
        expect(player?.classList.contains("bb-replay--expanded")).toBe(false);
        expect(btn?.getAttribute("aria-label")).toBe("Enter fullscreen");
        expect(btn?.getAttribute("aria-pressed")).toBe("false");
        expect(document.body.style.overflow).toBe("auto");
        expect(document.activeElement).toBe(btn);
        expect(range()?.value).toBe("3500");
        expect(replayers.created).toBe(1);
      } finally {
        document.body.style.overflow = "";
        fs.restore();
      }
    });

    it("falls back to the in-viewport overlay when requestFullscreen rejects", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(log)),
      );
      const fs = mockFullscreenApi({ enabled: true, reject: true });
      try {
        act(() => root.render(<SessionReplay url="/a.json" vw={1440} vh={900} />));
        await settle();

        const player = container.querySelector<HTMLDivElement>(".bb-replay");
        const btn = fsButton();
        act(() => btn?.click());
        await settle();

        expect(fs.requestFullscreen).toHaveBeenCalledTimes(1);
        expect(player?.classList.contains("bb-replay--expanded")).toBe(true);
        expect(btn?.getAttribute("aria-label")).toBe("Exit fullscreen");
        expect(btn?.getAttribute("aria-pressed")).toBe("true");
        expect(document.body.style.overflow).toBe("hidden");

        act(() => btn?.click());
        expect(player?.classList.contains("bb-replay--expanded")).toBe(false);
        expect(document.body.style.overflow).toBe("");
      } finally {
        document.body.style.overflow = "";
        fs.restore();
      }
    });

    it("toggles expansion with the f key on the player while ignoring editable fields and modifiers", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(log)),
      );
      const fs = mockFullscreenApi({ enabled: false });
      try {
        act(() => root.render(<SessionReplay url="/a.json" vw={1440} vh={900} />));
        await settle();

        const player = container.querySelector<HTMLDivElement>(".bb-replay");
        const btn = fsButton();

        // Modifier + f is ignored
        const modEv = new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true });
        act(() => {
          player?.dispatchEvent(modEv);
        });
        expect(modEv.defaultPrevented).toBe(false);
        expect(player?.classList.contains("bb-replay--expanded")).toBe(false);

        // Plain f toggles overlay on
        const enterEv = new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true });
        act(() => {
          player?.dispatchEvent(enterEv);
        });
        expect(enterEv.defaultPrevented).toBe(true);
        expect(player?.classList.contains("bb-replay--expanded")).toBe(true);
        expect(btn?.getAttribute("aria-pressed")).toBe("true");

        // F toggles overlay off
        const exitEv = new KeyboardEvent("keydown", { key: "F", bubbles: true, cancelable: true });
        act(() => {
          player?.dispatchEvent(exitEv);
        });
        expect(exitEv.defaultPrevented).toBe(true);
        expect(player?.classList.contains("bb-replay--expanded")).toBe(false);
        expect(btn?.getAttribute("aria-pressed")).toBe("false");

        // Typing f in an editable field does not toggle expansion
        const input = document.createElement("input");
        player?.appendChild(input);
        try {
          const inputEv = new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true });
          act(() => {
            input.dispatchEvent(inputEv);
          });
          expect(inputEv.defaultPrevented).toBe(false);
          expect(player?.classList.contains("bb-replay--expanded")).toBe(false);
        } finally {
          input.remove();
        }
      } finally {
        document.body.style.overflow = "";
        fs.restore();
      }
    });

    it("ignores a held f, so the player doesn't flicker in and out", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(log)),
      );
      const fs = mockFullscreenApi({ enabled: false });
      try {
        act(() => root.render(<SessionReplay url="/a.json" vw={1440} vh={900} />));
        await settle();
        const player = container.querySelector<HTMLDivElement>(".bb-replay");
        const press = (repeat: boolean) =>
          act(() => {
            player?.dispatchEvent(new KeyboardEvent("keydown", { key: "f", repeat, bubbles: true, cancelable: true }));
          });
        press(false);
        press(true);
        expect(player?.classList.contains("bb-replay--expanded")).toBe(true);
      } finally {
        fs.restore();
      }
    });

    it("keeps Tab inside the player while the overlay covers the page", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(log)),
      );
      const fs = mockFullscreenApi({ enabled: false });
      const behind = document.createElement("button");
      document.body.appendChild(behind);
      try {
        act(() => root.render(<SessionReplay url="/a.json" vw={1440} vh={900} />));
        await settle();
        const player = container.querySelector<HTMLDivElement>(".bb-replay");
        const play = container.querySelector<HTMLButtonElement>('button[aria-label="Play"]');
        const btn = fsButton();
        /** Presses Tab with focus on `from`; true when the player moved it. */
        const tab = (from: HTMLElement | null | undefined, shiftKey = false) => {
          from?.focus();
          const e = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
          act(() => {
            from?.dispatchEvent(e);
          });
          return e.defaultPrevented;
        };

        expect(tab(btn)).toBe(false); // inline, Tab goes on through the page

        act(() => btn?.click());
        expect(tab(btn)).toBe(true);
        expect(document.activeElement).toBe(play);
        expect(tab(play, true)).toBe(true);
        expect(document.activeElement).toBe(btn);
        expect(tab(player, true)).toBe(true);
        expect(document.activeElement).toBe(btn);
        expect(tab(behind)).toBe(true);
        expect(document.activeElement).toBe(play);
        expect(tab(play)).toBe(false); // between controls, the browser moves it

        act(() => btn?.click());
        expect(tab(btn)).toBe(false);
      } finally {
        behind.remove();
        fs.restore();
      }
    });

    it("unclamps syncLayout above 560px when expanded without remounting the replayer", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(log)),
      );
      const fs = mockFullscreenApi({ enabled: false });
      try {
        act(() => root.render(<SessionReplay url="/a.json" vw={1440} vh={900} />));
        const frame = container.querySelector<HTMLDivElement>(".bb-replay__frame");
        let frameHeight = 560;
        if (frame) {
          Object.defineProperty(frame, "clientWidth", { configurable: true, get: () => 1440 });
          Object.defineProperty(frame, "clientHeight", { configurable: true, get: () => frameHeight });
        }
        await settle();

        expect(replayers.created).toBe(1);
        expect(replayers.last?.wrapper.style.transform).toBe(`scale(${560 / 900}) translate(-50%, -50%)`);

        // Expanding removes the 560px cap and rescales to fill the full stage height
        frameHeight = 900;
        act(() => fsButton()?.click());
        expect(replayers.created).toBe(1);
        expect(replayers.last?.wrapper.style.transform).toBe("scale(1) translate(-50%, -50%)");

        // Exiting returns to the inline 560px height
        frameHeight = 560;
        act(() => fsButton()?.click());
        expect(replayers.created).toBe(1);
        expect(replayers.last?.wrapper.style.transform).toBe(`scale(${560 / 900}) translate(-50%, -50%)`);
      } finally {
        document.body.style.overflow = "";
        fs.restore();
      }
    });
  });
});
