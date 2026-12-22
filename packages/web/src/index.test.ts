import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Report, Tellfix, Transport } from "@tellfix/core";
import { TELLFIX_CLOUD_ENDPOINT, init, type InitOptions, type TellfixHandle } from "./index.ts";

// The handle does not expose its engine; keep the ones init() creates so a
// test can send a report through it.
const created = vi.hoisted((): Tellfix[] => []);
vi.mock("@tellfix/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@tellfix/core")>();
  return {
    ...core,
    createTellfix: (options: Parameters<typeof core.createTellfix>[0]) => {
      const instance = core.createTellfix(options);
      created.push(instance);
      return instance;
    },
  };
});

const originalConsoleError = console.error;

const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const labels = () =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).map(
    (b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "",
  );

/** Waits for a button of the widget's, whose screens load lazily. One
 *  `act()` after another with no gap between them, so that chunk never lands
 *  outside one. By the clock, not a count of turns: on a busy machine the
 *  chunk's first load outlasts any number of empty ones. */
const shows = async (label: (l: string) => boolean) => {
  const deadline = Date.now() + 3000;
  while (!labels().some(label) && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  expect(labels().some(label)).toBe(true);
};

/** Answers every upload as the Tellfix backend does, and keeps what was sent. */
function stubIngest() {
  const requests: { url: string; payload: { projectKey: string; text?: string } }[] = [];
  vi.stubGlobal("fetch", async (url: string, request: { body: FormData }) => {
    requests.push({ url, payload: JSON.parse(String(request.body.get("json"))) });
    return Response.json({ id: "r1" }, { status: 201 });
  });
  return requests;
}

/** init() fetches the widget's code; this is that fetch done, and the
 *  widget it then mounts rendered. */
const widgetLoaded = () =>
  act(async () => {
    await import("@tellfix/widget");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

let tellfix: TellfixHandle | null = null;
const start = async (options: InitOptions) => {
  tellfix = init(options);
  await widgetLoaded();
};

afterEach(() => {
  // first, so a test that took `document` away has it back for the teardown
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  act(() => tellfix?.destroy());
  tellfix = null;
  created.length = 0;
});

describe("init", () => {
  it("puts the widget on the page with only a project key, and destroy() takes it off", async () => {
    await start({ projectKey: "pk_test" });
    await shows((l) => l === "Send feedback");
    expect(document.getElementById("tellfix-widget")).not.toBeNull();

    act(() => tellfix?.destroy());
    tellfix = null;
    expect(document.getElementById("tellfix-widget")).toBeNull();
    expect(console.error).toBe(originalConsoleError);
  });

  it("sends reports to Tellfix Cloud under that key", async () => {
    const requests = stubIngest();
    await start({ projectKey: "pk_test", trigger: "manual" });

    await act(async () => {
      await created.at(-1)?.draft().submit({ text: "broken" });
    });

    expect(requests).toEqual([
      { url: TELLFIX_CLOUD_ENDPOINT, payload: expect.objectContaining({ projectKey: "pk_test", text: "broken" }) },
    ]);
  });

  it("sends them to a Tellfix of your own when given its endpoint", async () => {
    const requests = stubIngest();
    await start({ projectKey: "pk_test", endpoint: "https://tellfix.example.com/ingest", trigger: "manual" });

    await act(async () => {
      await created.at(-1)?.draft().submit({ text: "broken" });
    });

    expect(requests.map((r) => r.url)).toEqual(["https://tellfix.example.com/ingest"]);
  });

  it("hands reports to a transport of your own, with the identity and fields it was given", async () => {
    const sent: Report[] = [];
    const transport: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "r2" };
      },
    };
    await start({
      transport,
      trigger: "manual",
      identity: { id: "u1", email: "ada@example.com" },
      fields: [{ label: "Plan", value: "Pro" }],
    });

    await act(async () => {
      await created.at(-1)?.draft().submit({ text: "broken" });
    });

    expect(sent[0]?.metadata.identity).toEqual({ id: "u1", email: "ada@example.com" });
    expect(sent[0]?.metadata.fields).toEqual([{ label: "Plan", value: "Pro" }]);
  });

  it("opens, starts and closes through the handle, as window.Tellfix does", async () => {
    await start({ projectKey: "pk_test", trigger: "manual" });
    expect(labels()).toEqual([]);

    act(() => tellfix?.open());
    await shows((l) => l.startsWith("Screenshot"));

    act(() => tellfix?.close());
    expect(labels()).toEqual([]);

    act(() => tellfix?.start("screenshot"));
    // The markup toolbar, not the chooser.
    await shows((l) => l === "Next");
  });

  it("with optIn, keeps our button hidden until enable(), answering isEnabled() before the widget arrives", async () => {
    tellfix = init({ projectKey: "pk_init_opt_in", optIn: true });
    // before the widget's code is here
    expect(tellfix.isEnabled()).toBe(false);
    tellfix.enable();
    expect(tellfix.isEnabled()).toBe(true);
    expect(localStorage.getItem("tellfix:opt-in:pk_init_opt_in")).toBe("on");
    await widgetLoaded();
    await shows((l) => l === "Send feedback");

    act(() => tellfix?.disable());
    expect(tellfix.isEnabled()).toBe(false);
    expect(labels()).toEqual([]);
    expect(localStorage.getItem("tellfix:opt-in:pk_init_opt_in")).toBe("off");
  });

  it("with optIn, opts in from a ?tellfix=on link at once, and keeps the choice per project", async () => {
    window.history.replaceState(null, "", "/?tellfix=on");
    try {
      tellfix = init({ projectKey: "pk_init_link", optIn: true });
      expect(tellfix.isEnabled()).toBe(true);
      expect(location.search).toBe("");
      await widgetLoaded();
      await shows((l) => l === "Send feedback");
      // kept, so afterEach destroys it: it took the first one's place, and
      // left running it would keep console.error patched for later tests
      tellfix = init({ projectKey: "pk_init_other", optIn: true });
      expect(tellfix.isEnabled()).toBe(false);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("keeps the calls made before the widget's code has arrived, and runs them in order", async () => {
    const sent: Report[] = [];
    const transport: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "r3" };
      },
    };

    tellfix = init({ transport, trigger: "manual" });
    // Nothing is on the page yet; the host carries on regardless.
    expect(created).toEqual([]);
    tellfix.identify({ id: "u1" });
    tellfix.setFields([{ label: "Plan", value: "Pro" }]);
    tellfix.start("feature");
    tellfix.close();
    tellfix.open();
    await widgetLoaded();

    // The last word was open(): the chooser, not the feature form.
    await shows((l) => l.startsWith("Screenshot"));
    await act(async () => {
      await created.at(-1)?.draft().submit({ text: "broken" });
    });
    expect(sent[0]?.metadata.identity).toEqual({ id: "u1" });
    expect(sent[0]?.metadata.fields).toEqual([{ label: "Plan", value: "Pro" }]);
  });

  it("keeps the console errors an app logs while the widget's code is still on its way", async () => {
    const sent: Report[] = [];
    const transport: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "r4" };
      },
    };
    const original = console.error;
    // What the page's own console.error does is not the test's business.
    console.error = () => {};
    try {
      tellfix = init({ transport, trigger: "manual" });
      console.error("store failed to boot");
      await widgetLoaded();
      console.error("and again after");
      await act(async () => {
        await created.at(-1)?.draft().submit({ text: "broken" });
      });
    } finally {
      act(() => tellfix?.destroy());
      tellfix = null;
      console.error = original;
    }

    // jsdom has no canvas: when the screenshot gets going before the report
    // leaves, its "Not implemented: HTMLCanvasElement.prototype.toDataURL" is
    // logged too. That is the test environment talking, not the app.
    const logged = sent[0]?.metadata.consoleErrors?.filter((e) => !e.includes("Not implemented"));
    expect(logged).toEqual(["store failed to boot", "and again after"]);
  });

  it("keeps the requests an app makes while the widget's code is still on its way", async () => {
    const sent: Report[] = [];
    const transport: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "r5" };
      },
    };
    const pageFetch = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", pageFetch);
    try {
      tellfix = init({ transport, trigger: "manual" });
      await fetch("/api/boot");
      await widgetLoaded();
      await act(async () => {
        await created.at(-1)?.draft().submit({ text: "broken" });
      });
      act(() => tellfix?.destroy());
      tellfix = null;
      // the page's fetch is its own again
      expect(window.fetch).toBe(pageFetch);
    } finally {
      vi.unstubAllGlobals();
    }

    expect(sent[0]?.metadata.requests).toMatchObject([
      { method: "GET", url: `${location.origin}/api/boot`, status: 503 },
    ]);
  });

  it("keeps clicks from init(), without the text its privacy hides", async () => {
    const sent: Report[] = [];
    const transport: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "r6" };
      },
    };
    const button = document.createElement("button");
    button.id = "patient";
    button.textContent = "Ana Lima";
    document.body.append(button);
    tellfix = init({ transport, trigger: "manual", privacy: { maskAllText: true } });
    button.click();
    button.remove();
    await widgetLoaded();
    await act(async () => {
      await created.at(-1)?.draft().submit({ text: "broken" });
    });
    expect(sent[0]?.metadata.actions).toEqual([{ at: expect.any(Number), type: "click", target: "button#patient" }]);
  });

  it("leaves fetch alone with the trail off, and lets go of it when destroyed before the widget arrives", async () => {
    const pageFetch = vi.fn(async () => new Response(null));
    vi.stubGlobal("fetch", pageFetch);
    try {
      tellfix = init({ projectKey: "pk_test", trail: false });
      expect(window.fetch).toBe(pageFetch);
      tellfix.destroy();
      tellfix = init({ projectKey: "pk_test" });
      expect(window.fetch).not.toBe(pageFetch);
      tellfix.destroy();
      tellfix = null;
      expect(window.fetch).toBe(pageFetch);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("times interactions from init(), and leaves Event Timing alone when told not to", async () => {
    const observed: unknown[] = [];
    class FakeObserver {
      static supportedEntryTypes = ["event"];
      observe(options: unknown) {
        observed.push(options);
      }
      disconnect() {}
    }
    const FakeEventTiming = { prototype: { interactionId: 0 } };
    vi.stubGlobal("PerformanceObserver", FakeObserver);
    vi.stubGlobal("PerformanceEventTiming", FakeEventTiming);
    const sent: Report[] = [];
    const transport: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "r6" };
      },
    };
    try {
      tellfix = init({ transport, trigger: "manual", slowInteractions: false });
      expect(observed).toEqual([]);
      tellfix.destroy();
      tellfix = init({ transport, trigger: "manual" });
      // before the widget's code arrives
      expect(observed).toHaveLength(1);
      await widgetLoaded();
      await act(async () => {
        await created.at(-1)?.draft().submit({ text: "slow" });
      });
      // the engine got the log init() started, not one of its own
      expect(observed).toHaveLength(1);
      expect(sent[0]?.metadata.slowInteractions).toEqual([]);
    } finally {
      act(() => tellfix?.destroy());
      tellfix = null;
      vi.unstubAllGlobals();
    }
  });

  it("forgets who was signed in when told null, so a sign-out reaches the next report", async () => {
    const sent: Report[] = [];
    const transport: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "r5" };
      },
    };
    await start({ transport, trigger: "manual", identity: { id: "u1", email: "ada@example.com" } });

    tellfix?.identify(null);
    await act(async () => {
      await created.at(-1)?.draft().submit({ text: "broken" });
    });

    expect(sent[0]?.metadata.identity).toBeUndefined();
  });

  it("holds one widget on the page: a second init() takes the first one's place", async () => {
    const requests = stubIngest();
    const first = init({ projectKey: "pk_first", trigger: "manual" });
    await widgetLoaded();

    // in act(): this one takes a mounted widget off the page
    act(() => {
      tellfix = init({ projectKey: "pk_second" });
    });
    await widgetLoaded();
    await shows((l) => l === "Send feedback");

    expect(document.querySelectorAll("#tellfix-widget")).toHaveLength(1);
    // The first handle is spent: it opens nothing, and its engine is gone.
    act(() => first.open());
    expect(labels()).toEqual(["Send feedback"]);
    expect(() => created[0]?.draft()).toThrow();
    await act(async () => {
      await created.at(-1)?.draft().submit({ text: "broken" });
    });
    expect(requests.map((r) => r.payload.projectKey)).toEqual(["pk_second"]);
  });

  it("mounts only the last one when init() runs again before the widget's code arrives", async () => {
    const first = init({ projectKey: "pk_first" });
    first.open();
    await start({ projectKey: "pk_second", trigger: "manual" });

    expect(created).toHaveLength(1);
    expect(document.querySelectorAll("#tellfix-widget")).toHaveLength(1);
    // first.open() went with the first widget
    expect(labels()).toEqual([]);
  });

  it("never reaches the page when destroyed before the widget's code arrives", async () => {
    tellfix = init({ projectKey: "pk_test" });
    tellfix.open();
    tellfix.destroy();
    await widgetLoaded();

    expect(created).toEqual([]);
    expect(document.getElementById("tellfix-widget")).toBeNull();
    expect(console.error).toBe(originalConsoleError);
  });

  it("with no project key, says so and leaves the page alone", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    // A host in plain JavaScript, where nothing checks the options.
    const options = {} as InitOptions;

    await start(options);

    expect(logged).toHaveBeenCalledWith(expect.stringContaining("missing projectKey"));
    expect(document.getElementById("tellfix-widget")).toBeNull();
    expect(created).toEqual([]);
    // Still a handle, so the host's next line doesn't throw.
    expect(() => tellfix?.open()).not.toThrow();
  });

  it("does nothing on a server, where there is no page", () => {
    vi.stubGlobal("document", undefined);

    const handle = init({ projectKey: "pk_test" });

    expect(created).toEqual([]);
    expect(() => {
      handle.open();
      handle.identify({ id: "u1" });
      handle.enable();
      handle.disable();
      handle.destroy();
    }).not.toThrow();
    expect(handle.isEnabled()).toBe(false);
  });
});
