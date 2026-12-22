import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { optInChoice, type CaptureLoader, type Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget, type TellfixWidgetProps } from "./widget.tsx";

// The host's `replayBuffer` records the page only for a visitor who can
// report with it: nobody else's page is kept, nor rrweb fetched for them.

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const stopRrweb = vi.fn();
const recorder = vi.fn(async () => ({
  record: (() => stopRrweb) as unknown as Awaited<ReturnType<CaptureLoader["recorder"]>>["record"],
}));
const loader: CaptureLoader = { recorder, rasteriser: () => Promise.reject(new Error("unused")) };

let container: HTMLElement;
let root: Root;
beforeEach(() => {
  recorder.mockClear();
  stopRrweb.mockClear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const show = async (access: Transport["access"], props: TellfixWidgetProps = {}) => {
  const transport: Transport = { send: async () => ({ id: "r1" }), access };
  act(() => {
    root.render(
      <TellfixProvider transport={transport} loader={loader} replayBuffer>
        <TellfixWidget {...props} />
      </TellfixProvider>,
    );
  });
  await settle();
};
const allowed: Transport["access"] = async () => ({ show: true, review: "none" });

it("records for a visitor who sees the widget, until it goes", async () => {
  await show(allowed);
  expect(recorder).toHaveBeenCalledOnce();
  expect(stopRrweb).not.toHaveBeenCalled();
  act(() => root.render(null));
  expect(stopRrweb).toHaveBeenCalledOnce();
});

it("waits for the access check, and records nobody it hides the widget from", async () => {
  let answer: (show: boolean) => void = () => {};
  await show(() => new Promise((resolve) => (answer = (shown) => resolve({ show: shown, review: "none" }))));
  expect(recorder).not.toHaveBeenCalled();
  answer(false);
  await settle();
  expect(recorder).not.toHaveBeenCalled();
});

it("with optIn, records only while the user is opted in", async () => {
  await show(allowed, { optIn: true, optInScope: "pk_replay" });
  expect(recorder).not.toHaveBeenCalled();
  act(() => optInChoice("pk_replay").enable());
  await settle();
  expect(recorder).toHaveBeenCalledOnce();
  act(() => optInChoice("pk_replay").disable());
  await settle();
  expect(stopRrweb).toHaveBeenCalledOnce();
});
