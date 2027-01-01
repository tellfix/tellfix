import { BRIDGE_CHANNEL, isBridgeAsk, type BridgeOutcome, type BridgeReport } from "@tellfix/widget/extension-bridge";
import { ask, type ContentMessage, type WireReport } from "./messages.ts";

// What the content script (content.ts) does: carry messages between the
// widget the extension put on the page and the background. The widget runs
// in the page's own world and can't reach the extension; the content script
// runs beside it, in the extension's isolated world, where it can. It takes
// the widget's requests off window.postMessage, hands them to the
// background, and posts the answers back.

/** Each file of a report as a `data:` URL: runtime messages carry JSON. */
export async function toWire(report: BridgeReport): Promise<WireReport> {
  const { screenshot, session, audio, attachments, ...rest } = report;
  return {
    ...rest,
    ...(screenshot && { screenshot: await dataUrl(screenshot) }),
    ...(session && { session: await dataUrl(session) }),
    ...(audio && { audio: await dataUrl(audio) }),
    ...(attachments &&
      attachments.length > 0 && {
        attachments: await Promise.all(
          attachments.map(async (file) => ({ name: file.name, data: await dataUrl(file) })),
        ),
      }),
  };
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("Couldn't read the report's file"));
    reader.readAsDataURL(blob);
  });
}

/** Listen for the widget's requests on `win`, and answer each with what the
 *  background says. Returns a function that stops listening. */
export function listen(win: Window, send: (message: unknown) => Promise<unknown>): () => void {
  const onMessage = (event: MessageEvent) => {
    if (event.source !== win || !isBridgeAsk(event.data)) return;
    const { id, key, request } = event.data;
    const reply = (answer: BridgeOutcome) =>
      win.postMessage({ channel: BRIDGE_CHANNEL, dir: "answer", id, ...answer }, "*");
    void (async () => {
      try {
        const message: ContentMessage =
          request.type === "report"
            ? { type: "report", key, report: await toWire(request.report) }
            : {
                type: "capture",
                key,
                ...(request.captureId !== undefined && { captureId: request.captureId }),
                ...(request.tileIndex !== undefined && { tileIndex: request.tileIndex }),
              };
        reply({ ok: true, result: await ask(send, message) });
      } catch (err) {
        reply({
          ok: false,
          error: err instanceof Error ? err.message : "Something went wrong in the Tellfix extension",
        });
      }
    })();
  };
  win.addEventListener("message", onMessage);
  return () => win.removeEventListener("message", onMessage);
}
