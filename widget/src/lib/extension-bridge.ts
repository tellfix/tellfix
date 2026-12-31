import type { CapturedMetadata, Importance, IssueKind, Region } from "@tellfix/shared";
import type { StartMode } from "./widget-store.ts";

export { BUSY_ATTRIBUTE, OPEN_ATTRIBUTE, TELLFIX_EXTENSION_HOST_ID, TELLFIX_HOST_ID } from "./shadow-host.ts";
export type { StartMode };

// How the widget the browser extension puts on a page talks to the extension.
//
// The widget runs in the page's own JavaScript world, so it can't call the
// extension's APIs, and the page's Content Security Policy may not let it
// reach Tellfix either. It hands each request to the extension's content
// script instead, with window.postMessage, and the content script passes it
// to the extension's background, which takes the screenshot or uploads the
// report with the signed-in person's token. The token never enters the page.
//
// Both ends import this file: widget/src/extension-entry.ts, and the
// extension's content script (extension/src/content.ts).

/** Set on every message, so each end ignores the page's own postMessages. */
export const BRIDGE_CHANNEL = "tellfix-extension";

/** What the page's widget asks the extension for. */
export type BridgeRequest =
  | { type: "capture"; captureId?: string; tileIndex?: number }
  | { type: "report"; report: BridgeReport };

/** A finished report on its way out of the page: core's `Report`, files as
 *  they are. postMessage copies Blobs from the page to the content script. */
export interface BridgeReport {
  kind?: IssueKind;
  importance?: Importance;
  text?: string;
  region?: Region;
  metadata: CapturedMetadata;
  screenshot?: Blob;
  session?: Blob;
  audio?: Blob;
  /** Files the reporter attached, with the names they had. */
  attachments?: File[];
}

/** What comes back for each request. */
export interface BridgeResults {
  /** The visible tab as a PNG `data:` URL. */
  capture: { dataUrl: string };
  /** The new report's id, and its dashboard URL when returned. */
  report: { id: string; url?: string };
}

/** A request, page to extension. */
export interface BridgeAsk {
  channel: typeof BRIDGE_CHANNEL;
  dir: "ask";
  id: string;
  /** The key the extension opened the widget with (`ExtensionOpenConfig`). */
  key: string;
  request: BridgeRequest;
}

/** How a request went. */
export type BridgeOutcome = { ok: true; result: BridgeResults[BridgeRequest["type"]] } | { ok: false; error: string };

/** The answer, extension to page. */
export type BridgeAnswer = { channel: typeof BRIDGE_CHANNEL; dir: "answer"; id: string } & BridgeOutcome;

export function isBridgeAsk(data: unknown): data is BridgeAsk {
  const d = data as Partial<BridgeAsk> | null;
  if (
    typeof d !== "object" ||
    d === null ||
    d.channel !== BRIDGE_CHANNEL ||
    d.dir !== "ask" ||
    typeof d.id !== "string" ||
    typeof d.key !== "string" ||
    typeof d.request !== "object" ||
    d.request === null
  ) {
    return false;
  }
  if (d.request.type === "report") return true;
  if (d.request.type !== "capture") return false;
  if (d.request.captureId !== undefined && typeof d.request.captureId !== "string") return false;
  if (
    d.request.tileIndex !== undefined &&
    (typeof d.request.tileIndex !== "number" || !Number.isInteger(d.request.tileIndex) || d.request.tileIndex < 0)
  ) {
    return false;
  }
  return true;
}

export function isBridgeAnswer(data: unknown): data is BridgeAnswer {
  const d = data as Partial<BridgeAnswer> | null;
  return (
    typeof d === "object" &&
    d !== null &&
    d.channel === BRIDGE_CHANNEL &&
    d.dir === "answer" &&
    typeof d.id === "string"
  );
}

/** Where the extension's copy of the widget publishes its `open()`, for the
 *  background to call once it has injected the file. A symbol, so it never
 *  collides with the page's own `window.Tellfix`. */
export const EXTENSION_GLOBAL = "tellfix.extension";

/** What the background passes to `open()`. */
export interface ExtensionOpenConfig {
  /** The project reports go to, as the person chose it in the popup. Shown
   *  in the widget's header; the background, not the page, decides where a
   *  report goes. */
  projectId: string;
  projectName: string;
  /** Sent back with every request, so the extension answers this widget and
   *  not some other script on the page that knows the message format. A new
   *  one comes with every click of the toolbar button. */
  key: string;
  /** Go straight into this instead of showing the chooser. */
  mode?: StartMode;
}

/** A `data:` URL's bytes as a Blob, decoded by hand: `fetch(dataUrl)` would
 *  be a request, which a strict `connect-src` blocks. */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  const head = dataUrl.slice(5, comma);
  const type = head.split(";")[0] || "application/octet-stream";
  const body = dataUrl.slice(comma + 1);
  if (!head.endsWith(";base64")) return new Blob([decodeURIComponent(body)], { type });
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}
