import type { SentryContext } from "./metadata.ts";

/** One stack frame of a Sentry event, the app's own code only. */
export interface SentryFrame {
  /** The file, as Sentry shows it after source maps (`src/cart.ts`). */
  file: string;
  function?: string;
  line?: number;
  column?: number;
}

/** What Tellfix keeps of the Sentry event a report points at, read through
 *  the Team's Sentry connection: enough for a person or an agent to go to the
 *  file and line without opening Sentry. */
export interface SentryEventSummary {
  /** `TypeError: Cannot read properties of undefined (reading 'id')`. */
  title: string;
  /** Where Sentry says it happened, often a function or a route. */
  culprit?: string;
  level?: string;
  release?: string;
  environment?: string;
  /** The Sentry issue (group) the event belongs to. */
  issueId?: string;
  /** Link to that issue in Sentry. */
  issueUrl?: string;
  /** The Sentry project's slug. */
  project?: string;
  /** The topmost frames of the app's own code, innermost first. At most 5. */
  frames: SentryFrame[];
}

/** A report's Sentry side, as the API serves it: the ids the widget caught,
 *  the Sentry organization's slug when Tellfix knows it (from the project's
 *  settings or its Sentry connection), and the event itself once the
 *  connection has read it. */
export interface IssueSentry extends SentryContext {
  /** The Sentry organization's slug, for links (`acme` in acme.sentry.io). */
  org?: string;
  event?: SentryEventSummary;
}
