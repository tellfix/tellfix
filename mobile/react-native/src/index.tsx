import { requireNativeModule, requireNativeView } from "expo";
import { useEffect, useLayoutEffect, useRef, type ReactElement, type ReactNode } from "react";
import { Platform, type ViewProps } from "react-native";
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
  captureErrors?: boolean;
  beforeSend?: BeforeSend;
}

type Request = { id: string; json: string; hasAudio: boolean };
const native = requireNativeModule<{
  dispatch(action: string, json: string): Promise<boolean>;
  addListener(event: "beforeSend", handle: (event: Request) => void): { remove(): void };
}>("Tellfix");
const Mask = requireNativeView<ViewProps>("Tellfix");

function dispatch(action: string, data: object = {}) {
  return native.dispatch(action, JSON.stringify(data));
}

async function filter({ id, json, hasAudio }: Request, hook: BeforeSend) {
  let result: string | null = null;
  try {
    const report = await hook({ ...JSON.parse(json), keepAudio: hasAudio });
    if (report) {
      const { title, url, identity, fields, consoleErrors } = report.metadata;
      result = JSON.stringify({
        text: report.text,
        keepAudio: report.keepAudio,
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
    void start({
      projectKey,
      endpoint,
      trigger,
      optIn,
      voiceNotes,
      captureErrors: capture,
      beforeSend: hasHook ? (report) => hook.current?.(report) ?? null : undefined,
    });
    return () => {
      void Tellfix.stop();
    };
  }, [projectKey, endpoint, trigger, optIn, voiceNotes, capture, hasHook]);
  useLayoutEffect(() => {
    void Tellfix.identify(identity ?? null);
    void Tellfix.setFields(fields ?? []);
  }, [identity, fields, projectKey, endpoint, trigger, optIn, voiceNotes, capture, hasHook]);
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
