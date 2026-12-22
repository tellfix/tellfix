import { afterEach, expect, it, mock } from "bun:test";
import { act, create } from "react-test-renderer";
import withTellfix from "../app.plugin.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const calls = [];
let listener;
const native = {
  async dispatch(action, json) {
    calls.push([action, JSON.parse(json)]);
    return action !== "isEnabled";
  },
  addListener(event, callback) {
    expect(event).toBe("beforeSend");
    listener = callback;
    return {
      remove() {
        listener = undefined;
      },
    };
  },
};
mock.module("expo", () => ({
  requireNativeModule: () => native,
  requireNativeView: () => "Mask",
}));
mock.module("react-native", () => ({
  Platform: { OS: "ios", constants: { reactNativeVersion: { major: 0, minor: 81, patch: 5 } } },
  View: "View",
}));
const { Tellfix, TellfixProvider, TellfixMask, useTellfixScreenTracking, useTellfix } = await import(
  "../src/index.tsx"
);

const original = console.error;
const originalUtils = globalThis.ErrorUtils;
afterEach(async () => {
  await Tellfix.stop();
  calls.length = 0;
  console.error = original;
  globalThis.ErrorUtils = originalUtils;
});

it("forwards the public API and delegates URL parsing and consent to the native store", async () => {
  const options = {
    projectKey: "pk_demo",
    trigger: "shake",
    optIn: true,
    voiceNotes: false,
    trail: true,
    crashContext: true,
    crashPrompt: false,
    replaySeconds: 45,
  };
  await Tellfix.start(options);
  await Tellfix.identify({ id: "42" });
  await Tellfix.identify(null);
  await Tellfix.setFields([]);
  await Tellfix.open();
  await Tellfix.open("bug");
  await Tellfix.log("Payment failed", "warning");
  await Tellfix.enable();
  await Tellfix.disable();
  expect(await Tellfix.isEnabled()).toBe(false);
  await Tellfix.handleUrl("demo://beta?tellfix=on");
  await Tellfix.handleUrl("demo://beta?tellfix=off");
  expect(calls).toEqual([
    ["start", { ...options, version: "0.81.5", filter: false }],
    ["identify", { identity: { id: "42" } }],
    ["identify", { identity: null }],
    ["setFields", { fields: [] }],
    ["open", {}],
    ["open", { kind: "bug" }],
    ["log", { message: "Payment failed", level: "warning" }],
    ["enable", {}],
    ["disable", {}],
    ["isEnabled", {}],
    ["handleUrl", { url: "demo://beta?tellfix=on" }],
    ["handleUrl", { url: "demo://beta?tellfix=off" }],
  ]);
});

it("chains both host handlers once through restarts and leaves later handlers alone", async () => {
  const host = mock(() => undefined);
  // As React Native's own handler does.
  const previous = mock((error) => console.error(error));
  console.error = host;
  let handler = previous;
  globalThis.ErrorUtils = {
    getGlobalHandler: () => handler,
    setGlobalHandler(next) {
      handler = next;
    },
  };
  const options = { projectKey: "pk_demo" };
  await Tellfix.start(options);
  await Tellfix.start(options);
  console.error("payment", 42);
  const error = new Error("failed");
  handler(error, true);
  console.error({
    toJSON() {
      throw new Error("unserialisable");
    },
    toString() {
      throw new Error("unprintable");
    },
  });
  expect(host).toHaveBeenCalledTimes(3);
  expect(previous).toHaveBeenCalledWith(error, true);
  expect(calls.filter(([action]) => action === "log")).toEqual([
    ["log", { message: "payment 42", level: "error" }],
    ["log", { message: expect.stringContaining("failed"), level: "error" }],
  ]);
  const next = mock(() => undefined);
  handler = next;
  await Tellfix.stop();
  expect(handler).toBe(next);
  expect(console.error).toBe(host);
  await Tellfix.start({ ...options, captureErrors: false });
  expect(console.error).toBe(host);
});

it("logs what an object holds, even one that cannot be serialised", async () => {
  console.error = () => undefined;
  await Tellfix.start({ projectKey: "pk_demo" });
  const circular = {};
  circular.self = circular;
  console.error("Payment failed", { code: 402 }, null);
  console.error("Loop", circular);
  expect(calls.filter(([action]) => action === "log").map(([, data]) => data.message)).toEqual([
    'Payment failed {"code":402} null',
    "Loop [object Object]",
  ]);
});

it("leaves values set through the hook alone unless the prop was passed", async () => {
  function tree(props) {
    return <TellfixProvider projectKey="pk_demo" {...props} />;
  }
  let root;
  await act(() => {
    root = create(tree({ identity: { id: "42" } }));
  });
  await Tellfix.setFields([{ label: "Plan", value: "Pro" }]);
  calls.length = 0;
  await act(() => {
    root.update(tree({ identity: { id: "42" } }));
  });
  expect(calls).toEqual([["identify", { identity: { id: "42" } }]]);
  calls.length = 0;
  // Signing out can pass undefined rather than null.
  await act(() => {
    root.update(tree({}));
  });
  expect(calls).toEqual([["identify", { identity: null }]]);
  await act(() => {
    root.unmount();
  });
});

it("routes asynchronous edits and vetoes to the matching native report", async () => {
  const metadata = { identity: { id: "42" }, title: "Checkout", url: "", fields: [], consoleErrors: ["private"] };
  const request = {
    id: "1",
    json: JSON.stringify({ metadata, text: "Hello" }),
    hasAudio: true,
    hasEvents: true,
    hasCrash: true,
    hasVideo: true,
  };
  for (const beforeSend of [
    async (report) => ({
      ...report,
      keepAudio: false,
      keepEvents: false,
      keepCrash: false,
      keepVideo: false,
      metadata: { ...report.metadata, identity: null, consoleErrors: [] },
    }),
    () => null,
    () => {
      throw new Error("failed");
    },
  ]) {
    await Tellfix.start({ projectKey: "pk_demo", beforeSend });
    listener(request);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const replies = calls.filter(([action]) => action === "reply").map(([, data]) => data);
  expect(JSON.parse(replies[0].result)).toEqual({
    ...metadata,
    text: "Hello",
    identity: null,
    consoleErrors: [],
    keepAudio: false,
    keepEvents: false,
    keepCrash: false,
    keepVideo: false,
  });
  expect(replies.slice(1)).toEqual([
    { id: "1", result: null },
    { id: "1", result: null },
  ]);
});

it("tracks readiness and route changes, updates identity and removes listeners on unmount", async () => {
  let route;
  const listeners = new Map();
  const navigation = {
    isReady: () => !!route,
    getCurrentRoute: () => route,
    addListener(name, cb) {
      listeners.set(name, cb);
      return () => listeners.delete(name);
    },
  };
  function Screen() {
    useTellfixScreenTracking(navigation);
    expect(useTellfix()).toBe(Tellfix);
    return <TellfixMask>secret</TellfixMask>;
  }
  function tree(id, projectKey = "pk_demo") {
    return (
      <TellfixProvider projectKey={projectKey} identity={id && { id }}>
        <Screen />
      </TellfixProvider>
    );
  }
  let root;
  await act(() => {
    root = create(tree("42"));
  });
  expect(root.toJSON().props.collapsable).toBe(false);
  route = { name: "Home" };
  listeners.get("ready")();
  route = { name: "Checkout" };
  listeners.get("state")();
  await act(() => {
    root.update(tree(null));
  });
  expect(calls.filter(([action]) => action === "start")).toHaveLength(1);
  expect(calls).toContainEqual(["setScreen", { screen: "Home" }]);
  expect(calls).toContainEqual(["setScreen", { screen: "Checkout" }]);
  expect(calls).toContainEqual(["identify", { identity: null }]);
  calls.length = 0;
  await act(() => {
    root.update(tree(null, "pk_next"));
  });
  expect(calls).toContainEqual(["setScreen", { screen: "Checkout" }]);
  await act(() => {
    root.unmount();
  });
  expect(listeners.size).toBe(0);
  expect(calls).toContainEqual(["stop", {}]);
});

it("adds microphone permission only on request and preserves unrelated manifest and plist entries", async () => {
  const config = { name: "demo", slug: "demo" };
  expect(withTellfix(config)).toBe(config);
  expect(withTellfix(config, { voiceNotes: false })).toBe(config);
  const { mods } = withTellfix(config, { voiceNotes: true, microphonePermission: "Demo voice" });
  const plist = { CFBundleName: "Example" };
  const manifest = { manifest: { "uses-permission": [{ $: { "android:name": "android.permission.INTERNET" } }] } };
  await mods.ios.infoPlist({ modResults: plist, modRequest: {} });
  await mods.android.manifest({ modResults: manifest, modRequest: {} });
  await mods.android.manifest({ modResults: manifest, modRequest: {} });
  expect(plist).toEqual({ CFBundleName: "Example", NSMicrophoneUsageDescription: "Demo voice" });
  expect(manifest.manifest["uses-permission"]).toEqual([
    { $: { "android:name": "android.permission.INTERNET" } },
    { $: { "android:name": "android.permission.RECORD_AUDIO" } },
  ]);
});
