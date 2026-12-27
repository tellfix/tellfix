import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ask, close, extensionTransport, open, tabScreenshot } from "./extension-entry.ts";
import {
  BRIDGE_CHANNEL,
  BUSY_ATTRIBUTE,
  EXTENSION_GLOBAL,
  OPEN_ATTRIBUTE,
  TELLFIX_EXTENSION_HOST_ID,
  TELLFIX_HOST_ID,
  dataUrlToBlob,
  isBridgeAsk,
  type BridgeAsk,
  type BridgeOutcome,
} from "./lib/extension-bridge.ts";
import { createShadowHost, isTellfixEvent } from "./lib/shadow-host.ts";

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
  it("sends a report through the extension and hands back its id and url", async () => {
    const r = relay(() => ({
      ok: true,
      result: { id: "issue-7", url: "https://app.tellfix.test/projects/p-1/issues/issue-7" },
    }));
    stop = r.stop;
    const screenshot = new Blob(["png"], { type: "image/png" });
    expect(await extensionTransport.send({ text: "broken", metadata, screenshot })).toEqual({
      id: "issue-7",
      url: "https://app.tellfix.test/projects/p-1/issues/issue-7",
    });
    expect(r.asked[0]?.request).toEqual({ type: "report", report: { text: "broken", metadata, screenshot } });
  });

  it("omits url when the extension response only returns an id", async () => {
    const r = relay(() => ({ ok: true, result: { id: "issue-8" } }));
    stop = r.stop;
    expect(await extensionTransport.send({ text: "broken", metadata })).toEqual({ id: "issue-8" });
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
  const shadow = () => document.getElementById(TELLFIX_EXTENSION_HOST_ID)?.shadowRoot ?? null;
  const ready = () =>
    act(async () => {
      await import("./widget-ui.tsx");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  it("is published for the extension under its own symbol, not window.Tellfix", () => {
    expect(Reflect.get(window, Symbol.for(EXTENSION_GLOBAL))).toEqual({ open, close });
    expect((window as unknown as { Tellfix?: unknown }).Tellfix).toBeUndefined();
  });

  it("opens the widget naming the project, and mounts it afresh for another", async () => {
    // the extension's widget follows the system theme; jsdom has no media queries
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    act(() => open({ projectId: "p1", projectName: "Acme staging", key: "k1" }));
    await ready();
    expect(shadow()?.textContent).toContain("Reporting to Acme staging");
    const first = document.getElementById(TELLFIX_EXTENSION_HOST_ID);
    expect(first).not.toBeNull();
    expect(document.getElementById(TELLFIX_HOST_ID)).toBeNull();

    // the same project again: the same widget
    act(() => open({ projectId: "p1", projectName: "Acme staging", key: "k2" }));
    await ready();
    expect(document.getElementById(TELLFIX_EXTENSION_HOST_ID)).toBe(first);
    // and its requests carry the newest key
    const r = relay(() => ({ ok: true, result: { dataUrl: "data:image/png;base64,AA==" } }));
    stop = r.stop;
    await ask({ type: "capture" });
    expect(r.asked[0]?.key).toBe("k2");

    act(() => open({ projectId: "p2", projectName: "Shop", key: "k3" }));
    await ready();
    expect(document.querySelectorAll(`#${TELLFIX_EXTENSION_HOST_ID}`)).toHaveLength(1);
    expect(shadow()?.textContent).toContain("Reporting to Shop");
    expect(shadow()?.textContent).not.toContain("Acme staging");
  });

  it("coexists with an embedded widget host, closes it on open, and preserves draft across close/reopen", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const embedded = createShadowHost({ id: TELLFIX_HOST_ID });
    document.body.appendChild(embedded.element);
    const embeddedClose = vi.fn(() => embedded.element.removeAttribute(OPEN_ATTRIBUTE));
    embedded.element.setAttribute(OPEN_ATTRIBUTE, "");
    Reflect.set(window, "Tellfix", { open: vi.fn(), close: embeddedClose });

    try {
      act(() => open({ projectId: "p-coexist", projectName: "Internal QA", key: "k-coexist-1" }));
      await ready();

      const extHost = document.getElementById(TELLFIX_EXTENSION_HOST_ID)!;
      expect(extHost).not.toBeNull();
      expect(document.getElementById(TELLFIX_HOST_ID)).toBe(embedded.element);
      expect(document.querySelectorAll(`#${TELLFIX_HOST_ID}`)).toHaveLength(1);
      expect(document.querySelectorAll(`#${TELLFIX_EXTENSION_HOST_ID}`)).toHaveLength(1);

      // Both hosts keep data-tellfix-host and rr-block for event isolation and replay exclusion
      expect(extHost.hasAttribute("data-tellfix-host")).toBe(true);
      expect(extHost.classList.contains("rr-block")).toBe(true);
      expect(embedded.element.hasAttribute("data-tellfix-host")).toBe(true);
      expect(embedded.element.classList.contains("rr-block")).toBe(true);
      const click = new MouseEvent("click", { bubbles: true, composed: true });
      extHost.dispatchEvent(click);
      expect(isTellfixEvent(click)).toBe(true);

      // Opening the extension widget closes any open embedded widget
      expect(embeddedClose).toHaveBeenCalledTimes(1);
      expect(extHost.hasAttribute(OPEN_ATTRIBUTE)).toBe(true);

      // Start a feature request draft in the extension widget
      const featureBtn = [...(shadow()?.querySelectorAll("button") ?? [])].find((b) =>
        b.textContent?.includes("Suggest a feature"),
      );
      expect(featureBtn).toBeDefined();
      act(() => featureBtn!.click());
      await ready();
      const textarea = shadow()?.querySelector("textarea");
      expect(textarea).not.toBeNull();
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
        setter.call(textarea, "Keep draft across widget switches");
        textarea!.dispatchEvent(new Event("input", { bubbles: true }));
      });

      // Closing via the extension symbol hides the panel without destroying the draft
      act(() => close());
      await ready();
      expect(extHost.hasAttribute(OPEN_ATTRIBUTE)).toBe(false);
      expect(extHost.getAttribute("aria-modal")).toBeNull();
      expect(shadow()?.querySelector("textarea")?.closest("[hidden]")).not.toBeNull();

      embedded.element.setAttribute(OPEN_ATTRIBUTE, "");
      // Reopening for the same project closes the embedded widget again and restores the draft
      act(() => open({ projectId: "p-coexist", projectName: "Internal QA", key: "k-coexist-2" }));
      await ready();
      expect(embeddedClose).toHaveBeenCalledTimes(2);
      expect(extHost.hasAttribute(OPEN_ATTRIBUTE)).toBe(true);
      expect(shadow()?.querySelector("textarea")?.closest("[hidden]")).toBeNull();
      expect(shadow()?.querySelector("textarea")?.value).toBe("Keep draft across widget switches");
    } finally {
      act(() => close());
      embedded.element.remove();
      Reflect.deleteProperty(window, "Tellfix");
    }
  });

  it.each([
    ["is recording", [OPEN_ATTRIBUTE, BUSY_ATTRIBUTE]],
    ["is an older one that doesn't say whether it is", []],
  ])("leaves the page's own widget open when it %s", async (_, attributes) => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const embedded = createShadowHost({ id: TELLFIX_HOST_ID }).element;
    for (const name of attributes) embedded.setAttribute(name, "");
    document.body.appendChild(embedded);
    const embeddedClose = vi.fn();
    Reflect.set(window, "Tellfix", { close: embeddedClose });
    try {
      act(() => open({ projectId: "p-own", projectName: "Own", key: "k-own" }));
      await ready();
      expect(shadow()?.textContent).toContain("Reporting to Own");
      expect(embeddedClose).not.toHaveBeenCalled();
    } finally {
      act(() => close());
      embedded.remove();
      Reflect.deleteProperty(window, "Tellfix");
    }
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

  it("recovers from a retryable submit error when reopened for the same project", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    let calls = 0;
    const r = relay((asked) => {
      if (asked.request.type === "report") {
        calls += 1;
        if (calls === 1) return { ok: false, error: "You're signed out of Tellfix." };
        return { ok: true, result: { id: "issue-recovered" } };
      }
      return { ok: true, result: { dataUrl: `data:image/png;base64,${btoa("shot")}` } };
    });
    stop = r.stop;

    try {
      act(() => open({ projectId: "p-reopen", projectName: "Reopen", key: "k-old" }));
      await ready();

      const featureBtn = [...(shadow()?.querySelectorAll("button") ?? [])].find((b) =>
        b.textContent?.includes("Suggest a feature"),
      );
      expect(featureBtn).toBeDefined();
      act(() => featureBtn?.click());
      await ready();

      const textarea = shadow()?.querySelector("textarea");
      expect(textarea).not.toBeNull();
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        setter?.call(textarea, "Preserved after 401");
        textarea?.dispatchEvent(new Event("input", { bubbles: true }));
      });

      const findSend = () =>
        [...(shadow()?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.includes("Send"));
      const submitBtn = findSend();
      expect(submitBtn).toBeDefined();
      act(() => submitBtn?.click());

      await vi.waitFor(() => {
        expect(shadow()?.textContent).toContain("You're signed out of Tellfix.");
      });
      expect(shadow()?.querySelector("textarea")?.closest("[hidden]")).not.toBeNull();

      // Reopening from the extension popup returns to the form with the draft and fresh key
      act(() => open({ projectId: "p-reopen", projectName: "Reopen", key: "k-new" }));
      await ready();
      expect(shadow()?.querySelector("textarea")?.closest("[hidden]")).toBeNull();
      expect(shadow()?.querySelector("textarea")?.value).toBe("Preserved after 401");

      act(() => findSend()?.click());
      await vi.waitFor(() => {
        expect(r.asked.filter((a) => a.request.type === "report")).toHaveLength(2);
      });
      expect(r.asked.filter((a) => a.request.type === "report")[1]?.key).toBe("k-new");
    } finally {
      act(() => close());
    }
  });
});
