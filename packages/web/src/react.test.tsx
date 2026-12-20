import { StrictMode, act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Report, Tellfix as Engine, Transport } from "@tellfix/core";
import { TELLFIX_CLOUD_ENDPOINT } from "./index.ts";
import { Tellfix, useTellfix, useTellfixEngine, type TellfixProps, type WidgetControls } from "./react.tsx";

const originalConsoleError = console.error;

const sent: Report[] = [];
const transport: Transport = {
  send: async (report) => {
    sent.push(report);
    return { id: "r1" };
  },
};

const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const labels = () =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).map(
    (b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "",
  );

/** Let effects run and the widget's lazily loaded screens arrive. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
/** Waits for a button of the widget's. One `act()` after another with no gap
 *  between them, so the screens' chunk never lands outside one. By the clock,
 *  not a count of turns: on a busy machine the chunk's first load outlasts
 *  any number of empty ones. */
const shows = async (label: (l: string) => boolean) => {
  const deadline = Date.now() + 3000;
  while (!labels().some(label) && Date.now() < deadline) await settle();
  expect(labels().some(label)).toBe(true);
};

/** A button somewhere in the host's app: keeps what `useTellfix()` gave it on
 *  each render, for the test to call. */
const rendered: WidgetControls[] = [];
function HostButton() {
  const widget = useTellfix();
  useEffect(() => {
    rendered.push(widget);
  }, [widget]);
  return null;
}
const controls = (): WidgetControls => {
  const latest = rendered.at(-1);
  if (!latest) throw new Error("no <HostButton /> has rendered");
  return latest;
};

/** Hands the test the engine under `<Tellfix>`. */
function EngineProbe({ onEngine }: { onEngine: (engine: Engine | null) => void }) {
  const engine = useTellfixEngine();
  useEffect(() => {
    onEngine(engine);
  }, [engine, onEngine]);
  return null;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  sent.length = 0;
  rendered.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  act(() => root.unmount());
  container.remove();
});

describe("<Tellfix />", () => {
  it("puts the widget on the page from a project key alone, and takes it off when unmounted", async () => {
    act(() => {
      root.render(<Tellfix projectKey="pk_test" />);
    });
    await shows((l) => l === "Send feedback");
    expect(console.error).not.toBe(originalConsoleError);

    act(() => root.unmount());
    expect(document.getElementById("tellfix-widget")).toBeNull();
    expect(console.error).toBe(originalConsoleError);
  });

  it("lets explicit capture props turn off the guest fields enabled by project access", async () => {
    const project: Transport = {
      ...transport,
      access: async () => ({ show: true, review: "none", emailCapture: "required", nameCapture: true }),
    };
    const render = (props: Pick<TellfixProps, "nameCapture" | "emailCapture">) =>
      act(() => {
        root.render(
          <Tellfix transport={project} trigger="manual" {...props}>
            <HostButton />
          </Tellfix>,
        );
      });

    render({});
    await settle();
    act(() => controls().start("feature"));
    await shows((l) => l === "Send idea");
    expect(shadow()?.querySelector('input[autocomplete="name"]')).toBeTruthy();
    expect(shadow()?.querySelector('input[type="email"][required]')).toBeTruthy();

    render({ nameCapture: false, emailCapture: "off" });
    await shows((l) => l === "Send idea");
    expect(shadow()?.querySelector('input[autocomplete="name"]')).toBeNull();
    expect(shadow()?.querySelector('input[type="email"]')).toBeNull();
  });

  it("passes draggable on to the widget: off, the launcher keeps the host's corner", async () => {
    // a corner this visitor dragged the launcher to on an earlier visit
    localStorage.setItem("tellfix:launcher-corner", "top-left");
    const corner = () => shadow()?.querySelector<HTMLElement>('button[aria-label="Send feedback"]')?.dataset.position;
    try {
      act(() => {
        root.render(<Tellfix projectKey="pk_test" position="bottom-left" draggable={false} />);
      });
      await shows((l) => l === "Send feedback");
      expect(corner()).toBe("bottom-left");

      act(() => {
        root.render(<Tellfix projectKey="pk_test" position="bottom-left" />);
      });
      await settle();
      expect(corner()).toBe("top-left");
    } finally {
      localStorage.clear();
    }
  });

  it("is opened by a component it does not wrap, the way a layout renders it beside the page", async () => {
    act(() => {
      root.render(
        <StrictMode>
          <HostButton />
          <Tellfix transport={transport} trigger="manual" />
        </StrictMode>,
      );
    });
    await settle();
    expect(labels()).toEqual([]);
    expect(controls().isOpen).toBe(false);

    act(() => controls().open());
    await shows((l) => l.startsWith("Screenshot"));
    expect(controls().isOpen).toBe(true);

    act(() => controls().close());
    await settle();
    expect(labels()).toEqual([]);
    expect(controls().isOpen).toBe(false);

    act(() => controls().start("screenshot"));
    // The markup toolbar, not the chooser.
    await shows((l) => l === "Next");
  });

  it("keeps useTellfix()'s calls the same across renders, so they are safe in effect deps", async () => {
    act(() => {
      root.render(
        <>
          <HostButton />
          <Tellfix transport={transport} trigger="manual" />
        </>,
      );
    });
    await settle();
    const before = controls();

    act(() => controls().open());
    await shows((l) => l.startsWith("Screenshot"));

    expect(controls()).not.toBe(before);
    const after = controls();
    expect([after.open, after.start, after.close, after.enable, after.disable]).toEqual([
      before.open,
      before.start,
      before.close,
      before.enable,
      before.disable,
    ]);
  });

  it("with optIn, shows our button only once useTellfix().enable() opts the user in", async () => {
    act(() => {
      root.render(
        <>
          <HostButton />
          <Tellfix projectKey="pk_react_opt_in" optIn />
        </>,
      );
    });
    await settle();
    expect(labels()).toEqual([]);
    expect(controls().enabled).toBe(false);

    act(() => controls().enable());
    await shows((l) => l === "Send feedback");
    expect(controls().enabled).toBe(true);
    expect(localStorage.getItem("tellfix:opt-in:pk_react_opt_in")).toBe("on");

    act(() => controls().disable());
    await settle();
    expect(controls().enabled).toBe(false);
    expect(labels()).toEqual([]);
  });

  it("leaves useTellfix() with nothing to do before it mounts and after it is gone", async () => {
    act(() => {
      root.render(<HostButton />);
    });
    expect(() => act(() => controls().open())).not.toThrow();
    expect(() => act(() => controls().enable())).not.toThrow();
    expect(controls().isOpen).toBe(false);
    expect(controls().enabled).toBe(false);

    act(() => {
      root.render(
        <>
          <HostButton />
          <Tellfix transport={transport} trigger="manual" />
        </>,
      );
    });
    await settle();
    act(() => controls().open());
    await shows((l) => l.startsWith("Screenshot"));

    act(() => {
      root.render(<HostButton />);
    });
    await settle();
    expect(controls().isOpen).toBe(false);
    expect(() => act(() => controls().open())).not.toThrow();
    expect(document.getElementById("tellfix-widget")).toBeNull();
  });

  it("sends reports to Tellfix Cloud under the project key, or to the endpoint it is given", async () => {
    const urls: string[] = [];
    const keys: string[] = [];
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, request: { body: FormData | string }) => {
      // A widget that has sent a report asks after it on its next mount.
      if (url.endsWith("/ingest/fixed")) return Response.json({ fixed: [], forget: [], message: null });
      // The widget asking whether to show, next to the endpoint it sends to.
      if (typeof request.body === "string") {
        asked.push(url);
        return Response.json({ show: true, review: "none" });
      }
      urls.push(url);
      keys.push(JSON.parse(String(request.body.get("json"))).projectKey);
      return Response.json({ id: "r1" }, { status: 201 });
    });
    let engine: Engine | null = null;
    const onEngine = (next: Engine | null) => {
      engine = next;
    };
    const render = (props: TellfixProps) =>
      act(() => {
        root.render(
          <Tellfix {...props} trigger="manual">
            <EngineProbe onEngine={onEngine} />
          </Tellfix>,
        );
      });
    const submit = () =>
      act(async () => {
        await (engine as Engine | null)?.draft().submit({ text: "broken" });
      });

    render({ projectKey: "pk_test" });
    await submit();
    render({ projectKey: "pk_test", endpoint: "https://tellfix.example.com/ingest" });
    await submit();

    expect(urls).toEqual([TELLFIX_CLOUD_ENDPOINT, "https://tellfix.example.com/ingest"]);
    for (const url of asked)
      expect([`${TELLFIX_CLOUD_ENDPOINT}/access`, "https://tellfix.example.com/ingest/access"]).toContain(url);
    expect(keys).toEqual(["pk_test", "pk_test"]);
  });

  it("files reports as the identity and with the fields in its props, and forgets them on sign-out", async () => {
    let engine: Engine | null = null;
    const onEngine = (next: Engine | null) => {
      engine = next;
    };
    const render = (props: Pick<TellfixProps, "identity" | "fields">) =>
      act(() => {
        root.render(
          <Tellfix transport={transport} trigger="manual" {...props}>
            <EngineProbe onEngine={onEngine} />
          </Tellfix>,
        );
      });
    const submit = () =>
      act(async () => {
        await (engine as Engine | null)?.draft().submit({ text: "broken" });
      });

    render({ identity: { id: "u1", email: "ada@example.com" }, fields: [{ label: "Plan", value: "Pro" }] });
    await submit();
    render({});
    await submit();

    expect(sent.map((report) => report.metadata.identity)).toEqual([{ id: "u1", email: "ada@example.com" }, undefined]);
    expect(sent.map((report) => report.metadata.fields)).toEqual([[{ label: "Plan", value: "Pro" }], undefined]);
  });

  it("with no project key, says so and still renders the app under it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    // A host in plain JavaScript, where nothing checks the props.
    const props = {} as TellfixProps;

    act(() => {
      root.render(
        <Tellfix {...props}>
          <p>the app</p>
        </Tellfix>,
      );
    });
    await settle();

    expect(logged).toHaveBeenCalledWith(expect.stringContaining("missing projectKey"));
    expect(container.textContent).toBe("the app");
    expect(document.getElementById("tellfix-widget")).toBeNull();
  });

  it("keeps the app's state when the project key arrives after the first render", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let mounts = 0;
    function App() {
      useEffect(() => {
        mounts++;
      }, []);
      return <p>the app</p>;
    }
    // A key fetched at runtime: undefined on the first render.
    const render = (projectKey?: string) =>
      act(() => {
        root.render(
          <Tellfix {...({ projectKey } as TellfixProps)}>
            <App />
          </Tellfix>,
        );
      });

    render();
    await settle();
    render("pk_test");
    await shows((l) => l === "Send feedback");
    render();
    await settle();

    expect(mounts).toBe(1);
    expect(container.textContent).toBe("the app");
    expect(document.getElementById("tellfix-widget")).toBeNull();
  });

  it("renders only its children on the server, and sets nothing up there", () => {
    const html = renderToString(
      <Tellfix projectKey="pk_test">
        <p>the app</p>
      </Tellfix>,
    );

    expect(html).toBe("<p>the app</p>");
    expect(console.error).toBe(originalConsoleError);
    expect(document.getElementById("tellfix-widget")).toBeNull();
  });
});
