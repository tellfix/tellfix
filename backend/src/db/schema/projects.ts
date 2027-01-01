import { boolean, index, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type {
  EmailCaptureMode,
  ProjectKey,
  WidgetCopyOverrides,
  WidgetFormField,
  WidgetLauncherStyle,
  WidgetLocaleSetting,
  WidgetTargeting,
} from "@tellfix/shared";

import type { SealedCredentials } from "../../store/credentials.ts";

import { teams } from "./teams.ts";

export const projects = pgTable(
  "projects",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    key: text("key").$type<ProjectKey>().notNull().unique(),
    // CORS / ingest allowlist (empty = allow all in v0). Used in step 3.
    allowedOrigins: jsonb("allowed_origins").$type<string[]>().notNull().default([]),
    // Bundle IDs and package names whose reports it takes (empty = any app).
    // A filter against mistakes: an app's ID is only a string in the report.
    allowedApps: jsonb("allowed_apps").$type<string[]>().notNull().default([]),
    // Client-side widget visibility rules (URL paths, devices, user segments).
    // Null when unrestricted.
    widgetTargeting: jsonb("widget_targeting").$type<WidgetTargeting | null>(),
    // The Sentry organization's slug, for links from a report to its Sentry
    // event, replay and trace. Null when unset.
    sentryOrg: text("sentry_org"),
    // The project's own OpenAI key, sealed (store/credentials.ts), used only to
    // embed reports for duplicate detection. Null without one.
    aiKey: text("ai_key").$type<SealedCredentials>(),
    // The widget shows only to visitors who came through a working review link
    // (review-links.ts), and reports without one are refused.
    reviewLinksOnly: boolean("review_links_only").notNull().default(false),
    // Whether the widget asks unauthenticated visitors for an email address.
    emailCapture: text("email_capture").$type<EmailCaptureMode>().notNull().default("off"),
    widgetBrand: text("widget_brand"),
    // Project default widget language (`auto` or a built-in locale code).
    widgetLocale: text("widget_locale").$type<WidgetLocaleSetting>().notNull().default("en"),
    // Optional plain-text copy overrides for key visitor-facing widget labels.
    widgetCopy: jsonb("widget_copy").$type<WidgetCopyOverrides>().notNull().default({}),
    widgetColor: text("widget_color"),
    widgetLauncherStyle: text("widget_launcher_style").$type<WidgetLauncherStyle>().notNull().default("circle"),
    widgetLauncherLabel: text("widget_launcher_label"),
    widgetLogoKey: text("widget_logo_key"),
    // Whether the widget asks unauthenticated visitors for an optional name.
    nameCapture: boolean("name_capture").notNull().default(false),
    // Project-configured custom widget form fields (max 10).
    widgetFormFields: jsonb("widget_form_fields").$type<WidgetFormField[]>().notNull().default([]),
    // Automated confirmation email sent to reporters who supply an email.
    sendReceiptEmail: boolean("send_receipt_email").notNull().default(false),
    // Automated resolution email sent to reporters when an issue is resolved.
    sendResolutionEmail: boolean("send_resolution_email").notNull().default(false),
    // Optional Reply-To email address for automated reporter emails.
    replyToEmail: text("reply_to_email"),
    // "Fixed since you reported it" in the widget, on the reporter's next visit.
    showFixedNotice: boolean("show_fixed_notice").notNull().default(false),
    // The project's own words for a resolved report (email and widget notice).
    resolutionMessage: text("resolution_message"),
    // Team alert email recipients notified when a new report arrives (max 20).
    teamAlertEmails: jsonb("team_alert_emails").$type<string[]>().notNull().default([]),
    // Opt-in public voting portal and roadmap at /p/:slug/features.
    portalEnabled: boolean("portal_enabled").notNull().default(false),
    portalSlug: text("portal_slug").unique(),
    portalShowDeclined: boolean("portal_show_declined").notNull().default(false),
    portalAllowSubmissions: boolean("portal_allow_submissions").notNull().default(false),
    portalAllowComments: boolean("portal_allow_comments").notNull().default(false),
    // The latest widget access pings (POST /ingest/access) let in and turned
    // away by allowedOrigins, at most one write a minute each
    // (lib/install-status.ts). Overwritten in place: never more than one each.
    installOkOrigin: text("install_ok_origin"),
    installOkAt: timestamp("install_ok_at", { mode: "date", withTimezone: true }),
    installBlockedOrigin: text("install_blocked_origin"),
    installBlockedAt: timestamp("install_blocked_at", { mode: "date", withTimezone: true }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("projects_team_id_idx").on(t.teamId)],
);

// Reporters who clicked a one-click unsubscribe link for a project. Emails are
// stored lower-cased so matching is case-insensitive.
export const emailUnsubscribes = pgTable(
  "email_unsubscribes",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.email] })],
);
