import { requireNativeModule, requireNativeView } from "expo";
import { useEffect, useLayoutEffect, useRef, type ReactElement, type ReactNode } from "react";
import { Platform, View, type ViewProps } from "react-native";
import { captureErrors } from "./errors";

export interface Identity {
  id?: string;
  email?: string;
  name?: string;
  phone?: string;
}

export interface ReportField {
  label: string;
  value: string;
  type?: "text" | "email" | "phone" | "url" | "id";
  highlight?: boolean;
}

type Kind = "bug" | "feature";
type Level = "debug" | "info" | "warning" | "error";

export interface Report {
  readonly kind: Kind;
  readonly importance?: "nice" | "important" | "critical";
  readonly region?: Readonly<{ x: number; y: number; width: number; height: number }>;
  text: string;
  keepAudio: boolean;
  keepEvents: boolean;
  keepCrash: boolean;
  keepVideo: boolean;
  metadata: {
    title: string;
    url: string;
    identity?: Identity | null;
    fields: ReportField[];
    consoleErrors: string[];
    readonly platform: "ios" | "android";
    readonly userAgent: string;
    readonly app: Readonly<{ id: string; name?: string; version: string; build: string }>;
    readonly device: Readonly<{
      model: string;
      manufacturer: string;
      osName: string;
      osVersion: string;
      orientation?: string;
      network: string;
    }>;
    readonly sdk: Readonly<{ name: string; version: string }>;
  };
}

type BeforeSend = (report: Report) => Report | null | Promise<Report | null>;

export interface TellfixOptions {
  projectKey: string;
  endpoint?: string;
  trigger?: "manual" | "shake" | "button";
  optIn?: boolean;
  voiceNotes?: boolean;
  trail?: boolean;
  crashContext?: boolean;
  crashPrompt?: boolean;
  replaySeconds?: number;
  captureErrors?: boolean;
  beforeSend?: BeforeSend;
}

type Request = {
  id: string;
  json: string;
  hasAudio: boolean;
  hasEvents: boolean;
  hasCrash: boolean;
  hasVideo: boolean;
};
interface Native {
  dispatch(action: string, json: string): Promise<boolean>;
  addListener(event: "beforeSend", handle: (event: Request) => void): { remove(): void };
}

// An app that also builds for the web must still load there, where every call
// does nothing and resolves to false.
const native = Platform.OS === "web" ? undefined : requireNativeModule<Native>("Tellfix");
const Mask = native ? requireNativeView<ViewProps>("Tellfix") : View;

async function dispatch(action: string, data: object = {}) {
  return native ? native.dispatch(action, JSON.stringify(data)) : false;
}

async function filter({ id, json, hasAudio, hasEvents, hasCrash, hasVideo }: Request, hook: BeforeSend) {
  let result: string | null = null;
  try {
    const report = await hook({
      ...JSON.parse(json),
      keepAudio: hasAudio,
      keepEvents: hasEvents,
      keepCrash: hasCrash,
      keepVideo: hasVideo,
    });
    if (report) {
      const { title, url, identity, fields, consoleErrors } = report.metadata;
      result = JSON.stringify({
        text: report.text,
        keepAudio: report.keepAudio,
        keepEvents: report.keepEvents,
        keepCrash: report.keepCrash,
        keepVideo: report.keepVideo,
        title,
        url,
        identity,
        fields,
        consoleErrors,
      });
    }
  } catch {
    // A failed hook vetoes this report.
  }
  await dispatch("reply", { id, result });
}

// A new native client starts without a screen, even when navigation has not changed.
const trackers = new Set<() => void>();
let cleanup: (() => void) | undefined;
function start({ beforeSend, captureErrors: capture = true, ...options }: TellfixOptions) {
  if (!native) return Promise.resolve(false);
  cleanup?.();
  const { major, minor, patch } = Platform.constants.reactNativeVersion;
  const subscription = beforeSend
    ? native.addListener("beforeSend", (event) => {
        void filter(event, beforeSend);
      })
    : undefined;
  const restore = capture
    ? captureErrors((message) => {
        void Tellfix.log(message).catch(() => undefined);
      })
    : undefined;
  cleanup = () => {
    restore?.();
    subscription?.remove();
  };
  const started = dispatch("start", {
    ...options,
    version: [major, minor, patch].join("."),
    filter: Boolean(beforeSend),
  });
  for (const update of trackers) update();
  return started;
}

export const Tellfix = {
  start,
  stop() {
    cleanup?.();
    cleanup = undefined;
    return dispatch("stop");
  },
  identify: (identity: Identity | null) => dispatch("identify", { identity }),
  setFields: (fields: ReportField[]) => dispatch("setFields", { fields }),
  setScreen: (screen: string | null) => dispatch("setScreen", { screen }),
  log: (message: string, level: Level = "error") => dispatch("log", { message, level }),
  clearLogs: () => dispatch("clearLogs"),
  open: (kind?: Kind) => dispatch("open", { kind }),
  dismiss: () => dispatch("dismiss"),
  enable: () => dispatch("enable"),
  disable: () => dispatch("disable"),
  isEnabled: () => dispatch("isEnabled"),
  handleUrl: (url: string) => dispatch("handleUrl", { url }),
};

export function TellfixProvider({
  projectKey,
  endpoint,
  trigger,
  optIn,
  voiceNotes,
  trail,
  crashContext,
  crashPrompt,
  replaySeconds,
  captureErrors: capture,
  beforeSend,
  identity,
  fields,
  children,
}: TellfixOptions & { identity?: Identity | null; fields?: ReportField[]; children?: ReactNode }): ReactElement {
  const hook = useRef(beforeSend);
  const hasHook = Boolean(beforeSend);
  useLayoutEffect(() => {
    hook.current = beforeSend;
  }, [beforeSend]);
  useLayoutEffect(() => {
    start({
      projectKey,
      endpoint,
      trigger,
      optIn,
      voiceNotes,
      trail,
      crashContext,
      crashPrompt,
      replaySeconds,
      captureErrors: capture,
      beforeSend: hasHook ? (report) => hook.current?.(report) ?? null : undefined,
    }).catch((error: unknown) => {
      console.warn("Tellfix could not start.", error);
    });
    return () => {
      void Tellfix.stop();
    };
  }, [
    projectKey,
    endpoint,
    trigger,
    optIn,
    voiceNotes,
    trail,
    crashContext,
    crashPrompt,
    replaySeconds,
    capture,
    hasHook,
  ]);
  // A prop that was never passed leaves what useTellfix() set alone. One that
  // goes away, as at sign-out, clears its value.
  const passed = useRef({ identity: false, fields: false });
  useLayoutEffect(() => {
    if (identity === undefined && !passed.current.identity) return;
    passed.current.identity = identity !== undefined;
    void Tellfix.identify(identity ?? null);
  }, [
    identity,
    projectKey,
    endpoint,
    trigger,
    optIn,
    voiceNotes,
    trail,
    crashContext,
    crashPrompt,
    replaySeconds,
    capture,
    hasHook,
  ]);
  useLayoutEffect(() => {
    if (fields === undefined && !passed.current.fields) return;
    passed.current.fields = fields !== undefined;
    void Tellfix.setFields(fields ?? []);
  }, [
    fields,
    projectKey,
    endpoint,
    trigger,
    optIn,
    voiceNotes,
    trail,
    crashContext,
    crashPrompt,
    replaySeconds,
    capture,
    hasHook,
  ]);
  return <>{children}</>;
}

export function useTellfix() {
  return Tellfix;
}

export function TellfixMask(props: ViewProps) {
  return <Mask {...props} collapsable={false} />;
}

interface NavigationRef {
  getCurrentRoute(): { name: string } | undefined;
  addListener(event: "state" | "ready", callback: () => void): () => void;
  isReady(): boolean;
}

export function useTellfixScreenTracking(navigationRef: NavigationRef) {
  useEffect(() => {
    function update() {
      if (navigationRef.isReady()) void Tellfix.setScreen(navigationRef.getCurrentRoute()?.name ?? null);
    }
    const ready = navigationRef.addListener("ready", update);
    const change = navigationRef.addListener("state", update);
    trackers.add(update);
    update();
    return () => {
      trackers.delete(update);
      ready();
      change();
      void Tellfix.setScreen(null);
    };
  }, [navigationRef]);
}
