import type { ProjectSummary } from "./api.ts";

// Which project a page's reports go to. The person picks one in the popup;
// the extension remembers that pick for the site, so the next visit to it is
// one click. A site it has no pick for gets the project that lists it as an
// allowed origin (the project whose widget is meant for it), then the last
// project picked anywhere, then the only project there is.

/** Picks, per site origin, plus the last pick made anywhere. */
export interface ProjectMemory {
  byOrigin: Record<string, string>;
  last?: string;
}

export const EMPTY_MEMORY: ProjectMemory = { byOrigin: {} };

export type PickReason = "remembered" | "allowed-origin" | "last" | "only";

/** The project for a page at `origin` (null for a page with no origin), and
 *  why; null when there is nothing to go on and the person has to pick. */
export function pickProject(
  projects: readonly ProjectSummary[],
  origin: string | null,
  memory: ProjectMemory,
): { project: ProjectSummary; reason: PickReason } | null {
  const byId = (id: string | undefined) => projects.find((p) => p.id === id);
  const remembered = origin ? byId(memory.byOrigin[origin]) : undefined;
  if (remembered) return { project: remembered, reason: "remembered" };
  const listed = origin
    ? (projects.find((p) => p.allowedOrigins.includes(origin)) ??
      projects.find((p) => p.allowedOrigins.some((pattern) => coversSubdomain(pattern, origin))))
    : undefined;
  if (listed) return { project: listed, reason: "allowed-origin" };
  const last = byId(memory.last);
  if (last) return { project: last, reason: "last" };
  if (projects.length === 1 && projects[0]) return { project: projects[0], reason: "only" };
  return null;
}

/** Whether a `https://*.example.com` entry covers `origin` (one of its
 *  subdomains, same scheme and port), as the backend's ingest check reads it
 *  (backend/src/lib/origins.ts). A localhost wildcard picks nothing: many
 *  projects list it. */
function coversSubdomain(pattern: string, origin: string): boolean {
  const match = /^(https?:\/\/)\*\.([a-z0-9.-]+)(:\d+)?$/i.exec(pattern);
  if (!match) return false;
  const [, scheme = "", suffix = "", port = ""] = match;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const portOf = (p: string) =>
    (p === ":80" && scheme === "http://") || (p === ":443" && scheme === "https://") ? "" : p;
  return (
    `${url.protocol}//` === scheme.toLowerCase() &&
    (url.port ? `:${url.port}` : "") === portOf(port) &&
    url.hostname.endsWith(`.${suffix.toLowerCase()}`)
  );
}

/** The memory with `projectId` picked for `origin`, and as the last pick. */
export function rememberPick(memory: ProjectMemory, origin: string | null, projectId: string): ProjectMemory {
  return {
    byOrigin: origin ? { ...memory.byOrigin, [origin]: projectId } : memory.byOrigin,
    last: projectId,
  };
}

/** A page's origin as a project's allowed origins spell it, for http(s)
 *  pages; null for anything else. */
export function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** Pages the browser never lets an extension script, by address. Others
 *  (a PDF in the browser's viewer, a page the person's policy protects)
 *  only show it when the injection fails. */
const STORES = [
  "https://chromewebstore.google.com/",
  "https://chrome.google.com/webstore",
  "https://addons.mozilla.org/",
  "https://microsoftedge.microsoft.com/addons",
];

/** Whether the extension can put the widget on a page at `url`, and if not,
 *  what to tell the person. */
export function reportable(url: string | undefined): { ok: true } | { ok: false; reason: string } {
  if (!url)
    return { ok: false, reason: "Tellfix can't see this tab. Click the Tellfix button while you're on the page." };
  const scheme = url.slice(0, url.indexOf(":") + 1);
  if (scheme !== "http:" && scheme !== "https:" && scheme !== "file:") {
    return {
      ok: false,
      reason: "Browsers don't let extensions report on their own pages. Open the site you're testing.",
    };
  }
  if (STORES.some((store) => url.startsWith(store))) {
    return { ok: false, reason: "Browsers don't let extensions run on their add-on stores." };
  }
  return { ok: true };
}
