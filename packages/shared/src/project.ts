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
  /** Whether and how the people who report bugs hear that they were fixed. */
  reporterNotify: ReporterNotify;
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

/**
 * Telling the person who sent a bug report that it was fixed, once the report
 * moves to `resolved` (from the dashboard, the CLI, an agent over MCP, or a
 * tracker's status sync). Off until a project turns it on.
 */
export interface ReporterNotify {
  /** Email the reporter, when the report carries their address (from
   *  `identify()`, or a field of type `email`). Every email has an
   *  unsubscribe link. */
  email: boolean;
  /** Show "Fixed since you reported it" in the widget, the next time the
   *  reporter's browser loads it. */
  widget: boolean;
  /** The project's own words for both, in place of the default. Plain text. */
  message: string | null;
}

/** The widget asking which of the reports its browser sent have been fixed:
 *  the JSON body of `POST /ingest/fixed`. */
export interface FixedReportsQuery {
  projectKey: ProjectKey;
  /** Ids `/ingest` answered with, most recent last. */
  ids: string[];
}

/** The answer to `FixedReportsQuery`. Empty unless the project shows the
 *  notice in the widget. */
export interface FixedReportsAnswer {
  /** Asked-about reports that are resolved now. */
  fixed: string[];
  /** Asked-about reports no longer worth asking about: closed for another
   *  reason, or not this project's. */
  forget: string[];
  /** The project's own words, or null for the widget's default. */
  message: string | null;
}
