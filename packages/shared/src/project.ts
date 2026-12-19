import type { ProjectTeam } from "./team.ts";

/** A project's public key, embedded in the widget snippet (`data-project`). */
export type ProjectKey = `pk_${string}`;

/** How the widget is opened. `floating` renders our FAB; `manual` is the
 *  customer's own element (`data-mount`, `window.Tellfix.open()`, or
 *  `useTellfixWidget().open()` in React). */
export type TriggerMode = "floating" | "manual";

/** The widget's colours: `system` follows the visitor's OS setting. */
export type WidgetTheme = "dark" | "light" | "system";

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
  /** The Sentry organization's slug (`acme` in acme.sentry.io), for links
   *  from a report to its Sentry event, replay and trace. Set in Settings, or
   *  by connecting Sentry. */
  sentryOrg?: string;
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

/** The latest access ping recorded for a project when widget.js loaded on a page. */
export interface InstallSignal {
  /** The Origin header sent by the browser, or null when no Origin header was present. */
  origin: string | null;
  /** When the ping was recorded (ISO 8601). */
  seenAt: string;
  outcome: InstallSignalOutcome;
}

/** Live install verification status returned by GET /api/projects/:id/install-status. */
export interface ProjectInstallStatus {
  allowedOrigins: string[];
  lastSignal: InstallSignal | null;
}
