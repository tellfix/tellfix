import type { ProjectTeam } from "./team.ts";
import type { WidgetCopyOverrides, WidgetLocaleSetting } from "./widget-locale.ts";

/** A project's public key, embedded in the widget snippet (`data-project`). */
export type ProjectKey = `pk_${string}`;

/** How the widget is opened. `floating` renders our FAB; `manual` is the
 *  customer's own element (`data-mount`, `window.Tellfix.open()`, or
 *  `useTellfixWidget().open()` in React). */
export type TriggerMode = "floating" | "manual";

/** The widget's colours: `system` follows the visitor's OS setting. */
export type WidgetTheme = "dark" | "light" | "system";

/** Whether the widget asks unauthenticated visitors for an email address. */
export type EmailCaptureMode = "off" | "optional" | "required";

/** Input control type for a project-configured custom widget form field. */
export type WidgetFormFieldType = "select" | "text" | "textarea" | "checkbox";

/** Which widget composers display a custom form field. */
export type WidgetFormFieldScope = "bug" | "feature" | "both";

/** A project-configured custom input rendered in the widget composer and
 *  submitted alongside host-supplied `metadata.fields`. */
export interface WidgetFormField {
  id: string;
  label: string;
  type: WidgetFormFieldType;
  placeholder?: string;
  /** Choices shown when `type === "select"`. */
  options?: string[];
  required: boolean;
  appliesTo: WidgetFormFieldScope;
}

/** Device classes supported by dashboard widget targeting rules. */
export type WidgetTargetingDevice = "desktop" | "tablet" | "mobile";

/** Comparison operators supported by user-segment targeting rules. */
export type WidgetTargetingSegmentOperator = "equals" | "not_equals" | "contains";

/** A single user-segment condition matched against `setFields()` labels and values. */
export interface WidgetTargetingSegmentRule {
  field: string;
  operator: WidgetTargetingSegmentOperator;
  value: string;
}

/** Client-side visibility rules for the floating launcher and page shortcuts.
 *  Absent or empty fields mean no restriction on that dimension. */
export interface WidgetTargeting {
  /** URL path globs (`*`, `**`) where the widget may show; empty means all paths. */
  includePaths?: string[];
  /** URL path globs (`*`, `**`) where the widget is always hidden (overrides include). */
  excludePaths?: string[];
  /** Allowed viewport device classes; empty or all three means all devices. */
  devices?: WidgetTargetingDevice[];
  /** User-segment rules (AND-ed) matched against fields passed via `setFields()`. */
  segments?: WidgetTargetingSegmentRule[];
}

/** Floating launcher button shape. */
export type WidgetLauncherStyle = "circle" | "pill" | "tab";

/** A customer's project as rendered in the dashboard. */
export interface Project {
  id: string;
  name: string;
  key: ProjectKey;
  allowedOrigins: string[];
  /** The bundle IDs and package names whose reports this project takes.
   *  Empty takes any app. A filter against mistakes, not authentication: an
   *  app's ID is a string in the report, and anyone with the key can send
   *  any value. */
  allowedApps: string[];
  /** Client-side widget visibility rules for URL paths, devices, and user segments.
   *  Absent or null when unrestricted. */
  widgetTargeting?: WidgetTargeting | null;
  /** The Sentry organization's slug (`acme` in acme.sentry.io), for links
   *  from a report to its Sentry event, replay and trace. Set in Settings, or
   *  by connecting Sentry. */
  sentryOrg?: string;
  /** Whether the widget asks unauthenticated visitors for their email before
   *  sending. Default `"off"`. */
  emailCapture: EmailCaptureMode;
  /** Whether the widget asks unauthenticated visitors for an optional name.
   *  Default `false`. */
  nameCapture: boolean;
  /** Custom form fields shown in the widget bug/feature composers (max 10). */
  widgetFormFields?: WidgetFormField[];
  /** Effective widget footer. Null shows Tellfix, empty hides it, otherwise
   *  the plain text names the customer's brand. */
  widgetBrand?: string | null;
  widgetBranding?: "powered-by" | "removable" | "white-label";
  /** Project default widget language (`"auto"` or a built-in locale). Default `"en"`. */
  widgetLocale?: WidgetLocaleSetting;
  /** Optional plain-text overrides for key widget labels. */
  widgetCopy?: WidgetCopyOverrides;
  /** Brand accent color as 6-digit #RRGGBB hex; null for default monochrome. */
  widgetColor?: string | null;
  /** Floating launcher shape: icon-only circle, rounded pill, or edge side-tab. */
  widgetLauncherStyle?: WidgetLauncherStyle;
  /** Custom launcher label (up to 24 chars); null for default "Send feedback". */
  widgetLauncherLabel?: string | null;
  /** Signed public URL for the uploaded chooser logo; null when unset. */
  widgetLogoUrl?: string | null;
  /** Absent when the team has unrestricted history. */
  historyMonths?: number;
  /** Send an automated confirmation email to reporters who supply an email. */
  sendReceiptEmail: boolean;
  /** Send an automated update email to reporters when their issue is resolved. */
  sendResolutionEmail: boolean;
  /** Optional Reply-To email address used on automated reporter emails. */
  replyToEmail: string | null;
  /** Show "Fixed since you reported it" in the widget, the next time the
   *  browser that sent a bug report loads it after the report is resolved. */
  showFixedNotice: boolean;
  /** The project's own words for a resolved report, added to the resolution
   *  email and shown in the widget's fixed notice. Plain text; null for none. */
  resolutionMessage: string | null;
  /** Team email addresses that receive an alert when a new report arrives
   *  (capped at 20 addresses per project). */
  teamAlertEmails: string[];
  /** Whether the opt-in public feature-voting portal and roadmap is live. */
  portalEnabled: boolean;
  /** Unique URL slug for `/p/:slug/features`; null when unset. */
  portalSlug: string | null;
  /** Whether declined features appear on the public roadmap. Default `false`. */
  portalShowDeclined: boolean;
  /** Whether visitors can submit new feature ideas from the public portal. Default `false`. */
  portalAllowSubmissions: boolean;
  /** Whether visitors can read and post public comments on portal features. Default `false`. */
  portalAllowComments: boolean;
  /** The Team that owns it, and what the caller may do there. */
  team: ProjectTeam;
  createdAt: string; // ISO 8601
  /** Whether the project has an OpenAI key of its own, used only to compare
   *  what reports mean when looking for duplicates. The key never leaves the
   *  backend. Without one, duplicates are found by plain heuristics. */
  aiKey: boolean;
  issueCount?: number; // present on the list endpoint, bugs and feature requests
  /** How many of `issueCount` are feature requests; on the list endpoint. */
  featureRequestCount?: number;
}

/** Whether a widget's POST /ingest/access ping was allowed or rejected by allowedOrigins. */
export type InstallSignalOutcome = "ok" | "origin_blocked";

/** A widget access ping recorded for a project as widget.js loaded on a page. */
export interface InstallSignal {
  /** The page's origin, as the browser sent it; null when it isn't an
   *  http(s) origin (a sandboxed frame or a file sends "null"). */
  origin: string | null;
  /** When it was recorded (ISO 8601). Pings are recorded at most once a
   *  minute per project and outcome. */
  seenAt: string;
}

/** Live install verification status returned by GET /api/projects/:id/install-status:
 *  the latest ping that was let in and the latest one turned away, each kept
 *  apart so one stray page can't hide the other. */
export interface ProjectInstallStatus {
  allowedOrigins: string[];
  lastOk: InstallSignal | null;
  lastBlocked: InstallSignal | null;
}

/** The widget asking which of the bug reports its browser sent have been
 *  fixed: the JSON body of `POST /ingest/fixed`. */
export interface FixedReportsQuery {
  projectKey: ProjectKey;
  /** Ids `/ingest` answered with, most recent last. */
  ids: string[];
}

/** The answer to `FixedReportsQuery`. While the project doesn't show the
 *  fixed notice, nothing is fixed and every asked-about id is to forget. */
export interface FixedReportsAnswer {
  /** Asked-about reports that are resolved now. */
  fixed: string[];
  /** Asked-about reports no longer worth asking about: closed for another
   *  reason, a feature request, not this project's, or every one while the
   *  notice is off. */
  forget: string[];
  /** The project's own words (`resolutionMessage`), or null for the
   *  widget's default. */
  message: string | null;
}
