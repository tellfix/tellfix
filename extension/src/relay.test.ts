import { afterEach, describe, expect, it, vi } from "vitest";
import { BRIDGE_CHANNEL, type BridgeAnswer } from "@tellfix/widget/extension-bridge";
import { listen, toWire } from "./relay.ts";

/** The answers the relay posts back, as the page sees them. */
function answers(): Promise<BridgeAnswer> {
  return new Promise((resolve) => {
    const on = (event: MessageEvent) => {
      if ((event.data as { dir?: string }).dir !== "answer") return;
      window.removeEventListener("message", on);
      resolve(event.data as BridgeAnswer);
    };
    window.addEventListener("message", on);
  });
}

/** A message from the page itself: jsdom's postMessage leaves `source` unset. */
const fromPage = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: window }));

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

describe("toWire", () => {
  it("turns each file into a data: URL and leaves the rest as it was", async () => {
    const wire = await toWire({ text: "hi", metadata, screenshot: new Blob(["png"], { type: "image/png" }) });
    expect(wire).toEqual({ text: "hi", metadata, screenshot: `data:image/png;base64,${btoa("png")}` });
  });

  it("carries attached files with their names", async () => {
    const attachments = [new File(["{}"], "trace.har", { type: "application/json" }), new File(["boom"], "app.log")];
    const wire = await toWire({ text: "hi", metadata, attachments });
    expect(wire.attachments).toEqual([
      { name: "trace.har", data: `data:application/json;base64,${btoa("{}")}` },
      { name: "app.log", data: `data:application/octet-stream;base64,${btoa("boom")}` },
    ]);
    expect(await toWire({ text: "hi", metadata, attachments: [] })).toEqual({ text: "hi", metadata });
  });
});

describe("listen", () => {
  let stop = () => {};
  afterEach(() => stop());

  it("passes the widget's request to the background, and its answer back", async () => {
    const send = vi.fn(async () => ({ ok: true, result: { dataUrl: "data:image/png;base64,AA==" } }));
    stop = listen(window, send);
    const answered = answers();
    fromPage({ channel: BRIDGE_CHANNEL, dir: "ask", id: "q1", key: "k1", request: { type: "capture" } });
    expect(await answered).toEqual({
      channel: BRIDGE_CHANNEL,
      dir: "answer",
      id: "q1",
      ok: true,
      result: { dataUrl: "data:image/png;base64,AA==" },
    });
    expect(send).toHaveBeenCalledWith({ type: "capture", key: "k1" });
  });

  it("forwards captureId and tileIndex for full-page capture tiles", async () => {
    const send = vi.fn(async () => ({ ok: true, result: { dataUrl: "data:image/png;base64,AA==" } }));
    stop = listen(window, send);
    const answered = answers();
    fromPage({
      channel: BRIDGE_CHANNEL,
      dir: "ask",
      id: "q-fp",
      key: "k1",
      request: { type: "capture", captureId: "fp-1", tileIndex: 2 },
    });
    expect(await answered).toMatchObject({ id: "q-fp", ok: true });
    expect(send).toHaveBeenCalledWith({ type: "capture", key: "k1", captureId: "fp-1", tileIndex: 2 });
  });

  it("answers with the background's refusal", async () => {
    stop = listen(window, async () => ({ ok: false, error: "Click the Tellfix button to report on this page." }));
    const answered = answers();
    fromPage({
      channel: BRIDGE_CHANNEL,
      dir: "ask",
      id: "q2",
      key: "k1",
      request: { type: "report", report: { metadata } },
    });
    expect(await answered).toMatchObject({
      id: "q2",
      ok: false,
      error: "Click the Tellfix button to report on this page.",
    });
  });

  it("ignores the page's own messages", async () => {
    const send = vi.fn();
    stop = listen(window, send);
    fromPage({ hello: "world" });
    fromPage({ channel: BRIDGE_CHANNEL, dir: "ask", id: "q3", request: { type: "sign-out" } });
    // nor from another window, such as an iframe
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { channel: BRIDGE_CHANNEL, dir: "ask", id: "q4", request: { type: "capture" } },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).not.toHaveBeenCalled();
  });
});
