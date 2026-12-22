import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ask, extensionTransport, open, tabScreenshot } from "./extension-entry.ts";
import {
  BRIDGE_CHANNEL,
  EXTENSION_GLOBAL,
  dataUrlToBlob,
  isBridgeAsk,
  type BridgeAsk,
  type BridgeOutcome,
} from "./lib/extension-bridge.ts";

// The widget as the browser extension injects it: what it asks the
// extension's content script for, and how it opens.

/** Stands in for the content script: answers each ask with `answer`. */
function relay(answer: (ask: BridgeAsk) => BridgeOutcome) {
  const asked: BridgeAsk[] = [];
  const on = (event: MessageEvent) => {
    if (!isBridgeAsk(event.data)) return;
    asked.push(event.data);
    const data = { channel: BRIDGE_CHANNEL, dir: "answer", id: event.data.id, ...answer(event.data) };
    // jsdom's postMessage leaves `source` unset; the browser sets it to the window.
    setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data, source: window })), 0);
  };
  window.addEventListener("message", on);
  return { asked, stop: () => window.removeEventListener("message", on) };
}

/** A Blob's text: jsdom's Blob has no text(). */
const text = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsText(blob);
  });

let stop = () => {};
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
});

const metadata = {
  url: "https://a.test/",
  title: "A",
  viewport: { width: 1, height: 1 },
  devicePixelRatio: 1,
  userAgent: "UA",
  language: "en",
  timezone: "UTC",
  consoleErrors: [],
};

describe("asking the extension", () => {
  it("sends a report through the extension and hands back its id", async () => {
    const r = relay(() => ({ ok: true, result: { id: "issue-7" } }));
    stop = r.stop;
    const screenshot = new Blob(["png"], { type: "image/png" });
    expect(await extensionTransport.send({ text: "broken", metadata, screenshot })).toEqual({ id: "issue-7" });
    expect(r.asked[0]?.request).toEqual({ type: "report", report: { text: "broken", metadata, screenshot } });
  });

  it("fails with the extension's own words", async () => {
    stop = relay(() => ({ ok: false, error: "You're signed out of Tellfix." })).stop;
    await expect(ask({ type: "capture" })).rejects.toThrow("You're signed out of Tellfix.");
  });

  it("gives up when nothing answers", async () => {
    await expect(ask({ type: "capture" }, 10)).rejects.toThrow(/didn't answer/);
  });
});

describe("tabScreenshot", () => {
  it("hides the widget while the tab is photographed, then puts it back", async () => {
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0));
    const host = document.createElement("div");
    host.style.setProperty("visibility", "visible");
    const seen: string[] = [];
    stop = relay(() => {
      seen.push(host.style.visibility);
      return { ok: true, result: { dataUrl: `data:image/png;base64,${btoa("shot")}` } };
    }).stop;

    const shot = await tabScreenshot({ exclude: host });
    expect(seen).toEqual(["hidden"]);
    expect(host.style.visibility).toBe("visible");
    expect(shot.type).toBe("image/png");
    expect(await text(shot)).toBe("shot");
  });

  it("takes one photo at a time, so the widget is not left hidden", async () => {
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0));
    const host = document.createElement("div");
    stop = relay(() => ({ ok: true, result: { dataUrl: `data:image/png;base64,${btoa("shot")}` } })).stop;
    await Promise.all([tabScreenshot({ exclude: host }), tabScreenshot({ exclude: host })]);
    expect(host.style.getPropertyValue("visibility")).toBe("");
  });

  it("puts the widget back when the photo fails", async () => {
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0));
    const host = document.createElement("div");
    stop = relay(() => ({ ok: false, error: "no access" })).stop;
    await expect(tabScreenshot({ exclude: host })).rejects.toThrow("no access");
    expect(host.style.getPropertyValue("visibility")).toBe("");
  });
});

describe("dataUrlToBlob", () => {
  it("decodes base64 and plain data: URLs without a request", async () => {
    expect(await text(dataUrlToBlob(`data:image/png;base64,${btoa("abc")}`))).toBe("abc");
    const plain = dataUrlToBlob("data:text/plain,a%20b");
    expect(plain.type).toBe("text/plain");
    expect(await text(plain)).toBe("a b");
  });
});

describe("open", () => {
  const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
  const ready = () =>
    act(async () => {
      await import("./widget-ui.tsx");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  it("is published for the extension under its own symbol, not window.Tellfix", () => {
    expect(Reflect.get(window, Symbol.for(EXTENSION_GLOBAL))).toEqual({ open });
    expect((window as unknown as { Tellfix?: unknown }).Tellfix).toBeUndefined();
  });

  it("opens the widget naming the project, and mounts it afresh for another", async () => {
    // the extension's widget follows the system theme; jsdom has no media queries
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    act(() => open({ projectId: "p1", projectName: "Acme staging", key: "k1" }));
    await ready();
    expect(shadow()?.textContent).toContain("Reporting to Acme staging");
    const first = document.getElementById("tellfix-widget");

    // the same project again: the same widget
    act(() => open({ projectId: "p1", projectName: "Acme staging", key: "k2" }));
    await ready();
    expect(document.getElementById("tellfix-widget")).toBe(first);
    // and its requests carry the newest key
    const r = relay(() => ({ ok: true, result: { dataUrl: "data:image/png;base64,AA==" } }));
    stop = r.stop;
    await ask({ type: "capture" });
    expect(r.asked[0]?.key).toBe("k2");

    act(() => open({ projectId: "p2", projectName: "Shop", key: "k3" }));
    await ready();
    expect(document.querySelectorAll("#tellfix-widget")).toHaveLength(1);
    expect(shadow()?.textContent).toContain("Reporting to Shop");
    expect(shadow()?.textContent).not.toContain("Acme staging");
  });

  it("starts directly in the requested mode when config.mode is provided", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0));
    const r = relay(() => ({ ok: true, result: { dataUrl: `data:image/png;base64,${btoa("shot")}` } }));
    stop = r.stop;

    act(() => open({ projectId: "p-mode", projectName: "Direct", key: "k-mode", mode: "screenshot" }));
    await ready();
    await vi.waitFor(() => {
      expect(r.asked.some((a) => a.request.type === "capture")).toBe(true);
    });
  });
});
