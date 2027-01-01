import type { EmailCaptureMode, WidgetFormField, WidgetLauncherStyle, WidgetTargeting } from "./project.ts";
import type { WidgetCopyOverrides, WidgetLocaleSetting } from "./widget-locale.ts";

// Review links: a project's way to let someone without an account, such as an
// agency's client, send reports as themselves. Each link is a secret made for
// one named reviewer. Opening the site through it tells the widget who is
// reviewing for the rest of that browser session, every report they send says
// which link it came through, and revoking the link ends all of that on the
// next request. A project can also show its widget only to visitors who came
// through a link that still works.

/** A review link as the project's team sees it listed. The secret is shown
 *  once, when the link is made, and never again. */
export interface ReviewLink {
  id: string;
  /** Who the link is for, as reports show them. */
  name: string;
  /** Absent when none was given. */
  email?: string;
  createdAt: string;
  /** Absent on a link that never expires. */
  expiresAt?: string;
  /** Present once revoked: the link no longer works. */
  revokedAt?: string;
  /** Absent until a page first opens with it. Kept to the few minutes, not
   *  the request. */
  lastUsedAt?: string;
}

/** POST /api/projects/:id/review-links: the new link, with its secret this
 *  once. A page's address with `?tellfix_review=<token>` added is the link. */
export interface CreatedReviewLink extends ReviewLink {
  token: string;
}

/** GET /api/projects/:id/review-links. */
export interface ReviewLinks {
  /** The widget shows only to visitors who came through a working link, and
   *  reports without one are refused. */
  required: boolean;
  /** Newest first, revoked ones included. */
  links: ReviewLink[];
}

/** On a report sent through a review link: which one, as it was named when
 *  the report arrived. Set by the backend from a link that worked; whatever a
 *  widget sends in its place is dropped. */
export interface ReportReviewLink {
  id: string;
  name: string;
}

/** POST /ingest/access: whether the widget should show on this page view,
 *  and what became of the review link it came with. */
export interface WidgetAccess {
  show: boolean;
  /** `valid` for a link that works, `invalid` for one that is revoked,
   *  expired, unknown or another project's, `none` when none was sent. */
  review: "valid" | "invalid" | "none";
  /** The link's reviewer, when it works. */
  reviewer?: { name: string; email?: string };
  /** The project's widget email capture mode (`off`, `optional`, or `required`). */
  emailCapture?: EmailCaptureMode;
  /** Whether the widget asks unauthenticated visitors for an optional name. */
  nameCapture?: boolean;
  /** Omitted for Tellfix attribution, empty for no footer, otherwise plain text. */
  widgetBrand?: string;
  /** Project-configured custom form fields; omitted when none are configured. */
  formFields?: WidgetFormField[];
  /** Project default widget locale when non-English (`"auto"` or a built-in locale). */
  widgetLocale?: WidgetLocaleSetting;
  /** Non-empty plain-text overrides for key widget labels. */
  widgetCopy?: WidgetCopyOverrides;
  /** Active client-side targeting rules for URL paths, devices, and user segments.
   *  Omitted when the project has no targeting rules configured. */
  targeting?: WidgetTargeting;
  /** 6-digit #RRGGBB accent color; omitted for default monochrome. */
  widgetColor?: string;
  /** Floating launcher shape; omitted for default "circle". */
  widgetLauncherStyle?: WidgetLauncherStyle;
  /** Custom launcher label (up to 24 chars); omitted for default "Send feedback". */
  widgetLauncherLabel?: string;
  /** Signed immutable public URL for the chooser logo; omitted when unset. */
  widgetLogoUrl?: string;
}
