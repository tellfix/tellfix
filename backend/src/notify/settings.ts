import type { ReporterNotify } from "@tellfix/shared";

/** A new project's setting: nobody is told anything until the project asks. */
export const REPORTER_NOTIFY_OFF: ReporterNotify = Object.freeze({ email: false, widget: false, message: null });

/** The longest message a project may set, in characters. */
export const REPORTER_MESSAGE_MAX = 1000;

/** What a reporter reads when the project wrote nothing of its own. */
export const DEFAULT_FIXED_MESSAGE = "Thanks for reporting it. The team has fixed it.";

/** A copy of `notify`, so a stored record never shares it with a caller. */
export function copyReporterNotify(notify: ReporterNotify): ReporterNotify {
  return { email: notify.email, widget: notify.widget, message: notify.message };
}
