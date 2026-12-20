import type { ReportReviewLink } from "./review-links.ts";
import type { ComponentInfo } from "./region.ts";

/** Who filed the feedback. Supplied by the customer via `Tellfix.identify()`. */
export interface Identity {
  id?: string;
  email?: string;
  name?: string;
  phone?: string;
}

/** How the dashboard shows a field's value: a link for `email`, `phone` and
 *  `url`, plain text otherwise (`id` included). */
export type ReportFieldType = "text" | "email" | "phone" | "url" | "id";

/**
 * A detail the host app attaches to every report, such as which clinic or
 * plan the user is on. The app decides which fields exist and what they are
 * called; Tellfix stores and shows them as given, so adding one needs no
 * change on the Tellfix side. Supplied via `Tellfix.setFields()`.
 */
export interface ReportField {
  label: string;
  value: string;
  type?: ReportFieldType;
  /** Shown under the reporter's name too, for the one or two details that
   *  say where a report came from at a glance (a clinic, a workspace). */
  highlight?: boolean;
}

/** A console method the widget can listen to. */
export type ConsoleLevel = "error" | "warn" | "info" | "log" | "debug";

/** One console message (or uncaught error, as `error`), when it happened. */
export interface ConsoleEntry {
  /** Epoch milliseconds, the clock rrweb's events use too. */
  at: number;
  level: ConsoleLevel;
  text: string;
  /** How many times it was logged in a row within a second of `at`, when
   *  more than once. Later copies are entries of their own. */
  repeats?: number;
}

/** One request the page made with `fetch` or `XMLHttpRequest`: where it went
 *  and how it ended. Headers and bodies are omitted by default and only
 *  present (redacted and size-bounded) when the host explicitly opts in. */
export interface RequestEntry {
  /** When it started, in epoch milliseconds. */
  at: number;
  method: string;
  /** The full address, with secret-looking parameter values removed. */
  url: string;
  /** The HTTP status, once a response came. */
  status?: number;
  /** How long it took, once it ended. */
  ms?: number;
  /** Why no response came. With no `status` and no `failed`, it was still
   *  running when the report was made. */
  failed?: "network" | "aborted" | "timeout";
  /** Redacted request headers, when payload capture is opted in. */
  requestHeaders?: Record<string, string>;
  /** Redacted response headers, when payload capture is opted in. */
  responseHeaders?: Record<string, string>;
  /** Redacted, truncated text request body, when payload capture is opted in. */
  requestBody?: string;
  /** Redacted, truncated text response body, when payload capture is opted in. */
  responseBody?: string;
}

/** A kind of user action the trail records. */
export type ActionType = "click" | "input" | "navigate";

/** One user action the page saw: a click, a form input/change, or an SPA route
 *  navigation. Never carries typed input values. */
export interface ActionEntry {
  /** Epoch milliseconds, the clock rrweb's events and the rest of the trail use. */
  at: number;
  type: ActionType;
  /** CSS path of the element (`click` or `input`), when the element could be named. */
  target?: string;
  /** Safe non-PII label for a non-input interactive element (`click`). */
  label?: string;
  /** Redacted destination URL (`navigate`). */
  url?: string;
  /** How many times the same input repeated in a row within a short window,
   *  when more than once. */
  repeats?: number;
}

/** One interaction (a click or tap, or a key press) the page was slow to
 *  answer: from the input to the next frame painted, its worst moment. */
export interface SlowInteraction {
  /** When the input came, in epoch milliseconds. */
  at: number;
  type: "click" | "keypress";
  /** CSS path of the element it was on, when that element was still on the
   *  page to name. */
  target?: string;
  /** From the input to the next paint, in milliseconds. */
  ms: number;
}

/** A comment left on the live page in the widget's Comment mode: what it was
 *  about. Its words are the report's `text`; the element's CSS path is
 *  `CapturedMetadata.selector`. */
export interface PageComment {
  /** The page text the user selected to comment on. Never from a form field,
   *  an editor or text the host masks. */
  quote?: string;
  /** The element, named for a person: `button "Save"`, `h2 "Pricing"`. */
  element?: string;
}

/**
 * The page's Sentry ids when the report was made, so the report can be read
 * beside what Sentry recorded. Ids only, never the contents of an event.
 * Every part is optional: an event can be dropped or sampled out, Replay can
 * be off, and a host that passes ids by hand may know only one of them.
 */
export interface SentryContext {
  /** The last error event the page sent (`Sentry.lastEventId()`), 32 hex
   *  characters. */
  eventId?: string;
  /** The Session Replay running on the page, 32 hex characters. */
  replayId?: string;
  /** The trace the page was in, 32 hex characters. Present even without an
   *  error. */
  traceId?: string;
  /** From the DSN: the numeric Sentry organization (`o123.ingest...`)... */
  orgId?: string;
  /** ...the numeric Sentry project... */
  projectId?: string;
  /** ...and the host it sends to (`o123.ingest.us.sentry.io`). */
  host?: string;
}

/** Where a report was sent from. Absent means `web`: every report from before
 *  the mobile SDKs, and every report from the widget. */
export type ReportPlatform = "web" | "ios" | "android";

/** The native app a report came from. */
export interface AppInfo {
  /** The bundle ID (iOS) or application ID (Android), e.g. `com.acme.app`. */
  id: string;
  /** The name people see under the icon. */
  name?: string;
  /** The version people see, e.g. `2.3.0` (iOS `CFBundleShortVersionString`,
   *  Android `versionName`). */
  version: string;
  /** The build, e.g. `45` (iOS `CFBundleVersion`, Android `versionCode`). */
  build: string;
}

/** How a phone or tablet is connected when the report is sent. */
export type NetworkState = "wifi" | "cellular" | "ethernet" | "offline" | "unknown";

/** The phone or tablet a report came from. */
export interface DeviceInfo {
  /** The hardware model as the OS names it: `iPhone16,2`, `Pixel 8`. */
  model: string;
  /** `Google`, `samsung`. Usually absent on iOS. */
  manufacturer?: string;
  /** `iOS`, `iPadOS`, `Android`. */
  osName: string;
  osVersion: string;
  orientation?: "portrait" | "landscape";
  network?: NetworkState;
}

/** The Tellfix SDK that sent the report. */
export interface SdkInfo {
  /** `tellfix-ios`, `tellfix-android`, `tellfix-react-native`, `tellfix-flutter`. */
  name: string;
  version: string;
}

/**
 * Context captured at submit time. A web report describes the page; a report
 * from a native app (`platform` `ios` or `android`) fills the same required
 * fields as follows, so nothing that reads them breaks:
 *
 * - `url`: a deep link to the screen when the app has one, otherwise `""`.
 * - `title`: the screen's name.
 * - `viewport`: the window in points (iOS) or dp (Android), the unit of
 *   `region` too.
 * - `devicePixelRatio`: the screenshot's width over `viewport.width`.
 * - `userAgent`: one readable line naming the SDK, device, OS and app.
 * - `consoleErrors`: the app's recent error log lines, shown as "Recent logs".
 */
export interface CapturedMetadata {
  url: string;
  title: string;
  viewport: { width: number; height: number };
  devicePixelRatio: number;
  userAgent: string;
  language: string;
  timezone: string;
  /** CSS selector under the highlighted region (mirrors Region.selector). In
   *  an app: a view path or accessibility identifier. */
  selector?: string;
  /** React component under the highlighted region (mirrors Region.component). */
  component?: ComponentInfo;
  /** Rolling buffer of recent console errors / uncaught exceptions; in an
   *  app, its recent error log lines. */
  consoleErrors: string[];
  /** Recent console messages with their times: errors and warnings, or every
   *  level if the host asked. Absent from widgets older than it. */
  console?: ConsoleEntry[];
  /** Recent requests the page made, oldest first. Absent from widgets older
   *  than it, and when the host turned it off. */
  requests?: RequestEntry[];
  /** Recent user actions (clicks, form inputs, SPA route navigations), oldest
   *  first. Absent from widgets older than it, and when the host turned it off. */
  actions?: ActionEntry[];
  /** Recent interactions the page took 200 ms or more to answer, oldest
   *  first. Absent from widgets older than it, from browsers that can't time
   *  them (Safari), and when the host turned it off. */
  slowInteractions?: SlowInteraction[];
  identity?: Identity;
  /** The host app's own details, in the order it gave them. */
  fields?: ReportField[];
  /** How the report arrived, when not from a page's own widget: `extension`
   *  for the Tellfix browser extension, whose reports carry the signed-in
   *  person as `identity`. Set by the backend, never taken from the client. */
  source?: "extension";
  /** Absent means `web`. */
  platform?: ReportPlatform;
  /** On a report from a native app. */
  app?: AppInfo;
  /** On a report from a native app. */
  device?: DeviceInfo;
  /** On a report from a native SDK. */
  sdk?: SdkInfo;
  /** The review link the report came through. Set by the backend only. */
  reviewLink?: ReportReviewLink;
  /** Present when the report is a comment made on the live page. */
  comment?: PageComment;
  /** The end-user asked for this to go to a coding agent: `tellfix issue
   *  list --for-agent` and the MCP `list_issues` tool can list only these. */
  forAgent?: boolean;
  /** The page's Sentry ids, when it runs Sentry. Absent otherwise, on a
   *  feature request, and from widgets older than it. */
  sentry?: SentryContext;
}

/** Lean metadata projected for list views (`GET /api/projects/:id/issues?view=summary`).
 *  Omits heavy log arrays (`console`, `requests`, `consoleErrors`, `slowInteractions`)
 *  and environment fields only needed in the detail view. */
export interface IssueSummaryMetadata {
  url: string;
  title: string;
  platform?: ReportPlatform;
  identity?: Identity;
  fields?: ReportField[];
  app?: AppInfo;
  device?: DeviceInfo;
  forAgent?: boolean;
}
