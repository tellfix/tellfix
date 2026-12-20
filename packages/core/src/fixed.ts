import type { FixedReportsAnswer, FixedReportsQuery, ProjectKey } from "@tellfix/shared";
import { untracked } from "./trail.ts";

/** Bug reports this browser sent that were fixed since, for a "Fixed since
 *  you reported it" notice. */
export interface FixedReports {
  /** How many of this browser's reports are fixed. At least one. */
  count: number;
  /** The project's own words, or null for the UI's default. */
  message: string | null;
  /** Stop counting these: call once the notice has been shown. */
  dismiss(): void;
}

/** The most report ids kept per project: the oldest go first. Matches what
 *  the backend answers about at once. */
export const REMEMBERED_REPORTS_MAX = 20;

/** The longest id the backend asks about. Report ids are UUIDs. */
const REPORT_ID_MAX = 100;

/** Where a browser keeps the ids of the bug reports it sent to a project. */
const storageKey = (projectKey: ProjectKey) => `tellfix:reports:${projectKey}`;

/** `localStorage`, or null where it is missing or refused (a sandboxed
 *  iframe, storage turned off). */
function local(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function read(projectKey: ProjectKey): string[] {
  try {
    const raw = local()?.getItem(storageKey(projectKey));
    const ids: unknown = raw ? JSON.parse(raw) : [];
    // What the backend takes, so one odd entry can't fail every question.
    return Array.isArray(ids)
      ? ids
          .filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= REPORT_ID_MAX)
          .slice(-REMEMBERED_REPORTS_MAX)
      : [];
  } catch {
    return [];
  }
}

function write(projectKey: ProjectKey, ids: string[]): void {
  try {
    const store = local();
    if (!store) return;
    if (ids.length === 0) store.removeItem(storageKey(projectKey));
    else store.setItem(storageKey(projectKey), JSON.stringify(ids.slice(-REMEMBERED_REPORTS_MAX)));
  } catch {
    // full or refused: the notice is a nicety, never worth an error
  }
}

/** Keep a sent bug report's id, to ask about it on a later visit. */
export function rememberReport(projectKey: ProjectKey, id: string): void {
  write(projectKey, [...read(projectKey).filter((kept) => kept !== id), id]);
}

/** The address beside `/ingest` that answers which reports are fixed. */
export function fixedEndpoint(endpoint: string): string {
  const url = new URL(endpoint, typeof location === "undefined" ? undefined : location.href);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/fixed`;
  return url.toString();
}

/**
 * Ask the backend which of the reports this browser sent to the project are
 * fixed. Forgets the ones it says to stop asking about. Null when there are
 * none to tell of, and on any failure: an endpoint that isn't Tellfix's, an
 * older backend, no network. `credentials` is the transport's, as for its
 * reports.
 */
export async function fetchFixedReports(
  endpoint: string,
  projectKey: ProjectKey,
  credentials: RequestCredentials = "same-origin",
): Promise<FixedReports | null> {
  const ids = read(projectKey);
  if (ids.length === 0) return null;
  let answer: FixedReportsAnswer;
  try {
    const query: FixedReportsQuery = { projectKey, ids };
    const res = await untracked(() =>
      fetch(fixedEndpoint(endpoint), {
        method: "POST",
        mode: "cors",
        credentials,
        // text/plain, as for the access check: a simple request, no preflight
        headers: { "content-type": "text/plain;charset=UTF-8" },
        body: JSON.stringify(query),
      }),
    );
    if (!res.ok) return null;
    answer = (await res.json()) as FixedReportsAnswer;
    if (!Array.isArray(answer.fixed) || !Array.isArray(answer.forget)) return null;
  } catch {
    return null;
  }
  if (answer.forget.length > 0) {
    const forget = new Set(answer.forget);
    write(
      projectKey,
      read(projectKey).filter((id) => !forget.has(id)),
    );
  }
  const fixed = new Set(answer.fixed.filter((id) => ids.includes(id)));
  if (fixed.size === 0) return null;
  return {
    count: fixed.size,
    message: typeof answer.message === "string" && answer.message ? answer.message : null,
    dismiss: () =>
      write(
        projectKey,
        read(projectKey).filter((id) => !fixed.has(id)),
      ),
  };
}
