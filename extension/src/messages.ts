import type { BridgeReport, StartMode } from "@tellfix/widget/extension-bridge";
import type { Account, ProjectSummary } from "./api.ts";

// What the popup and the content script ask the background, and what it
// answers. Every answer is wrapped: { ok: true, result } or { ok: false, error }.

/** Where a report from the popup should open: the page's own widget, or the
 *  extension's widget for the user's selected project. */
export type OpenTarget = "page" | "extension";

/** From the popup, about the tab it was opened over. */
export type PopupMessage =
  /** `load: false` reads what is there, without asking Tellfix for an account
   *  or projects that are missing: for right after a request that failed. */
  | { type: "status"; tabId: number; load?: boolean }
  | { type: "sign-in" }
  | { type: "cancel-sign-in" }
  | { type: "sign-out" }
  | { type: "refresh-projects" }
  | { type: "choose-project"; tabId: number; projectId: string }
  | { type: "choose-destination"; tabId: number; target: OpenTarget }
  | { type: "set-log-capture"; tabId: number; enabled: boolean }
  | { type: "open"; tabId: number; target?: OpenTarget; mode?: StartMode };

/** A report as the content script passes it on: runtime messages carry
 *  JSON, so each file travels as a `data:` URL. */
export type WireReport = Omit<BridgeReport, "screenshot" | "session" | "audio" | "attachments"> & {
  screenshot?: string;
  session?: string;
  audio?: string;
  /** A `data:` URL has no room for a file's name, so it goes beside it. */
  attachments?: { name: string; data: string }[];
};

/** From a tab's content script, for the widget the extension put there,
 *  with the key the widget was opened with. */
export type ContentMessage =
  | { type: "capture"; key: string; captureId?: string; tileIndex?: number }
  | { type: "report"; key: string; report: WireReport };

/** A sign-in in progress, as the popup shows it. */
interface LoginView {
  userCode: string;
  verificationUrl: string;
}

/** Everything the popup draws. */
export interface Status {
  account: Account | null;
  /** A sign-in waiting for its approval in the dashboard. */
  login: LoginView | null;
  /** Why the last sign-in ended without one, until the next starts. */
  loginError: string | null;
  projects: ProjectSummary[];
  /** Whether the projects list has been loaded from Tellfix, distinguishing an
   *  unloaded or failed fetch from a verified empty project list. */
  projectsLoaded: boolean;
  /** Why the last project fetch failed while projects are unloaded. */
  projectsError: string | null;
  /** Why the last keyboard shortcut on this tab failed, consumed when the popup opens. */
  commandError: string | null;
  /** The project this tab's reports go to, if there is one yet. */
  projectId: string | null;
  page: { ok: true; origin: string | null } | { ok: false; reason: string };
  /** Whether the tab already embeds its own Tellfix widget. */
  hasPageWidget: boolean;
  /** Which widget is currently open on this tab, if any. */
  openTarget?: OpenTarget | null;
  /** Where the person chose to report on this site, when it has its own
   *  widget; null when they haven't chosen (or are signed out). */
  destination: OpenTarget | null;
  /** Whether this site's errors and requests are kept from before the click;
   *  null where that can't be offered. */
  autoCapture: boolean | null;
  /** The Tellfix dashboard URL, for onboarding when the account has no projects. */
  dashboardUrl: string;
}

export type Answer<T> = { ok: true; result: T } | { ok: false; error: string };

/** Send `message` to the background and unwrap its answer. */
export async function ask<T>(
  send: (message: unknown) => Promise<unknown>,
  message: PopupMessage | ContentMessage,
): Promise<T> {
  const answer = (await send(message)) as Answer<T> | undefined;
  if (!answer) throw new Error("The Tellfix extension didn't answer. Try again.");
  if (!answer.ok) throw new Error(answer.error);
  return answer.result;
}
