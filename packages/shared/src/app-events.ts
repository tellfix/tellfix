// What a native app sends besides the screenshot: the steps the user took
// (the `events` part) and, after a crash, what the system recorded about it
// (the `crash` part). Both are JSON. packages/server/README.md documents the
// wire format; these are its types.

/** A network state, as `DeviceInfo.network` names them. */
export type AppNetwork = "wifi" | "cellular" | "ethernet" | "offline" | "unknown";

/** A log level, as `Tellfix.log()` takes it. */
export type AppLogLevel = "debug" | "info" | "warn" | "error";

/** Fields every event has. `at` is milliseconds before the report was
 *  started (the shake, or the report button), so 0 is that moment and a
 *  larger number is further back. Never the device's wall clock: it counts
 *  the same however the device's time is set. */
interface AppEventBase {
  at: number;
}

/** A screen came into view. `name` is the screen name the host (or the React
 *  Native or Flutter wrapper) set, else the view controller or activity. */
export interface AppScreenEvent extends AppEventBase {
  type: "screen";
  name: string;
  /** The view controller or activity class, when it isn't `name`. */
  class?: string;
}

/** A tap. Never on a masked view: the SDK leaves those out. */
export interface AppTapEvent extends AppEventBase {
  type: "tap";
  /** The element's accessibility label (its visible name). */
  label?: string;
  /** Its accessibility identifier or view ID. */
  id?: string;
  /** What kind of element: `button`, `switch`, `cell`, `tab`, `link`, ... */
  element?: string;
  /** Where, in points (iOS) or dp (Android) from the window's top left: the
   *  unit of `metadata.viewport`. */
  x?: number;
  y?: number;
}

/** Text was typed into a field. Never the text. */
export interface AppInputEvent extends AppEventBase {
  type: "input";
  /** The field's label, placeholder or identifier. */
  field?: string;
}

/** A scroll. The SDK sends one per gesture; readers merge a run of them. */
export interface AppScrollEvent extends AppEventBase {
  type: "scroll";
  /** The scrolled view's label or identifier; absent for the screen. */
  target?: string;
  direction?: "up" | "down" | "left" | "right";
}

/** The app went to the background or came back. */
export interface AppStateEvent extends AppEventBase {
  type: "app";
  state: "background" | "foreground";
}

/** The app started: the first event of a session. */
export interface AppLaunchEvent extends AppEventBase {
  type: "launch";
}

/** The network changed. */
export interface AppNetworkEvent extends AppEventBase {
  type: "network";
  status: AppNetwork;
}

/** A line the host logged with `Tellfix.log()`. */
export interface AppLogEvent extends AppEventBase {
  type: "log";
  level?: AppLogLevel;
  message: string;
}

export type AppEvent =
  | AppScreenEvent
  | AppTapEvent
  | AppInputEvent
  | AppScrollEvent
  | AppStateEvent
  | AppLaunchEvent
  | AppNetworkEvent
  | AppLogEvent;

/** The `events` part: the app's recent steps, oldest first. Readers skip an
 *  event whose `type` they don't know, so an SDK can add types. */
export interface AppEventLog {
  v: 1;
  events: AppEvent[];
}

/** How the app ended: a crash, an ANR (Android: the main thread blocked
 *  long enough for the system to kill the app) or a hang (iOS). */
export type CrashKind = "crash" | "anr" | "hang";

/** The `crash` part: what the system recorded about the app's last exit,
 *  read on the next launch (Android `ApplicationExitInfo`, iOS MetricKit). */
export interface CrashContext {
  kind: CrashKind;
  /** Milliseconds before the report was started, as an event's `at`. */
  at: number;
  /** The system's reason, e.g. `REASON_CRASH: java.lang.IllegalStateException`. */
  reason: string;
  /** The exception type, e.g. `EXC_BAD_ACCESS` or `java.lang.IllegalStateException`. */
  exception?: string;
  /** The signal, e.g. `SIGSEGV`. */
  signal?: string;
  /** The raw stack or ANR trace: unsymbolicated addresses on iOS, possibly
   *  R8-obfuscated frames on Android. */
  stack: string;
  /** The version and build that crashed, which may not be the one reporting. */
  appVersion: string;
  build: string;
}

/** A crash as stored with a report: everything but the stack, which is cut
 *  to its first lines. The whole of it is in the stored `crash.json`. */
export interface CrashSummary extends Omit<CrashContext, "stack"> {
  /** The stack's first lines. */
  stackHead: string;
  /** How many lines the whole stack has. */
  stackLines: number;
}
