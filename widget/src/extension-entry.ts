import type { CaptureLoader, ScreenshotSource, Transport } from "@tellfix/core";
import { createContext, domToCanvas } from "modern-screenshot";
import { record } from "rrweb";
import {
  BRIDGE_CHANNEL,
  BUSY_ATTRIBUTE,
  EXTENSION_GLOBAL,
  OPEN_ATTRIBUTE,
  TELLFIX_EXTENSION_HOST_ID,
  TELLFIX_HOST_ID,
  dataUrlToBlob,
  isBridgeAnswer,
  type BridgeAsk,
  type BridgeRequest,
  type BridgeResults,
  type ExtensionOpenConfig,
} from "./lib/extension-bridge.ts";
import { widgetLogs } from "./lib/extension-log.ts";
import { createShadowHost } from "./lib/shadow-host.ts";
import { mount, type WidgetHandle } from "./mount.tsx";

// `widget-ext.js`: the widget as the Tellfix browser extension ships it
// (`vite build --mode extension`). The extension injects this file into the
// page's own JavaScript world when someone clicks its toolbar button, then
// calls the `open()` it publishes. Unlike `widget.js` it reads no script tag
// and loads nothing from the network: rrweb and modern-screenshot are bundled
// in, because an extension may only run code from its own package.
//
// Reports and screenshots go through the extension (lib/extension-bridge.ts),
// never from the page, so a page whose CSP blocks Tellfix still reports.

/** Taken as the file loads, before the page's scripts get another turn, so a
 *  page that replaces window.postMessage later doesn't see the requests. */
const post = window.postMessage.bind(window);

/** The key of the latest open, sent with every request. */
let key = "";

/** How long the extension gets to answer. An upload of a long recording on a
 *  slow connection is the slowest thing asked of it. */
const ANSWER_TIMEOUT_MS = 120_000;

/** Ask the extension's content script for something, and wait for its answer. */
export function ask<T extends BridgeRequest["type"]>(
  request: Extract<BridgeRequest, { type: T }>,
  timeoutMs = ANSWER_TIMEOUT_MS,
): Promise<BridgeResults[T]> {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
    };
    const timer = setTimeout(() => {
      done();
      reject(new Error("The Tellfix extension didn't answer. Reload the page and try again."));
    }, timeoutMs);
    function onMessage(event: MessageEvent) {
      if (event.source !== window || !isBridgeAnswer(event.data) || event.data.id !== id) return;
      done();
      if (event.data.ok) resolve(event.data.result as BridgeResults[T]);
      else reject(new Error(event.data.error));
    }
    window.addEventListener("message", onMessage);
    const message: BridgeAsk = { channel: BRIDGE_CHANNEL, dir: "ask", id, key, request };
    post(message, "*");
  });
}

/** The libraries are in this file already. */
const bundledLoader: CaptureLoader = {
  recorder: async () => ({ record }),
  rasteriser: async () => ({ domToCanvas, createContext }),
};

/** Every report goes to the extension, which uploads it as the signed-in
 *  person to the project they chose. */
export const extensionTransport: Transport = {
  async send(report) {
    const { id, url } = await ask({ type: "report", report });
    return url ? { id, url } : { id };
  },
};

/** Wait for the browser to paint, twice: once for the style change, once
 *  more so the compositor has shown it before the tab is photographed. */
function painted(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/** The visible tab, as the browser draws it: pixel for pixel what the person
 *  sees, cross-origin images, canvases and video included. The widget is
 *  hidden for the moment the photo takes, as a DOM render leaves it out. */
export const tabScreenshot: ScreenshotSource = (context) => {
  // One at a time: a second photo begun while the first has the widget hidden
  // would take hidden for how it was, and leave it so.
  const shot = lastShot.then(() => takeTabScreenshot(context));
  lastShot = shot.catch(() => {});
  return shot;
};

let lastShot: Promise<unknown> = Promise.resolve();

const takeTabScreenshot: ScreenshotSource = async ({ exclude, captureId, tileIndex }) => {
  const before = exclude?.style.getPropertyValue("visibility") ?? "";
  const priority = exclude?.style.getPropertyPriority("visibility") ?? "";
  exclude?.style.setProperty("visibility", "hidden", "important");
  try {
    await painted();
    const { dataUrl } = await ask({
      type: "capture",
      ...(captureId !== undefined && { captureId }),
      ...(tileIndex !== undefined && { tileIndex }),
    });
    return dataUrlToBlob(dataUrl);
  } finally {
    if (before) exclude?.style.setProperty("visibility", before, priority);
    else exclude?.style.removeProperty("visibility");
  }
};

let widget: WidgetHandle | null = null;
let projectId: string | null = null;

/** Open the widget, mounting it first, for the project the person chose. A
 *  different project than last time mounts it afresh, so the header never
 *  names one project while reports go to another. */
export function open(config: ExtensionOpenConfig): void {
  closePageWidget();
  if (widget && projectId !== config.projectId) {
    widget.destroy();
    widget = null;
  }
  projectId = config.projectId;
  key = config.key;
  widget ??= mount(
    {
      transport: extensionTransport,
      loader: bundledLoader,
      screenshot: { source: tabScreenshot },
      ...widgetLogs(),
      // Opened from the toolbar button: no button of ours on someone's page.
      trigger: "manual",
      theme: "system",
      caption: `Reporting to ${config.projectName}`,
    },
    { host: createShadowHost({ id: TELLFIX_EXTENSION_HOST_ID }) },
  );
  if (config.mode) widget.start(config.mode);
  else widget.open();
}

/** Close the page's own widget when it is open, so the two don't overlap. Not
 *  one that would lose something, nor an older one that doesn't say. */
function closePageWidget(): void {
  const host = document.getElementById(TELLFIX_HOST_ID);
  if (!host?.hasAttribute(OPEN_ATTRIBUTE) || host.hasAttribute(BUSY_ATTRIBUTE)) return;
  try {
    (window as unknown as { Tellfix?: { close?: () => void } }).Tellfix?.close?.();
  } catch {
    // The page's own code: whatever it does, the extension's widget still opens.
  }
}

/** Close the extension widget panel if mounted, preserving any in-progress draft. */
export function close(): void {
  widget?.close();
}

// Injected again on every click of the toolbar button: the first copy keeps
// its widget and the later ones only find it.
const KEY = Symbol.for(EXTENSION_GLOBAL);
if (!Reflect.has(window, KEY)) Reflect.set(window, KEY, { open, close });
