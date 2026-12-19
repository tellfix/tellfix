import type { Deps } from "../deps.ts";
import { reporterFixedEmail } from "../email/templates/reporter-fixed.ts";
import type { IssueStatusMove } from "../integrations/webhook-events.ts";
import { sign, verify } from "../lib/signed.ts";
import type { IssueRecord, ProjectRecord } from "../store/types.ts";
import { DEFAULT_FIXED_MESSAGE } from "./settings.ts";

// Closing the loop with whoever reported a bug: when a report moves to
// `resolved`, from anywhere (the dashboard, the CLI and MCP through the triage
// routes, or a tracker's status sync, routes/webhooks.ts), its reporter is
// emailed, if the project turned that on and the report carries their
// address. The widget's "Fixed since you reported it" notice asks for itself
// (routes/ingest.ts).

/** A bug report that has just become resolved. Feature requests are left
 *  out: they are answered by their Feature, not one by one. */
export function becameFixed({ from, issue }: IssueStatusMove): boolean {
  return issue.kind === "bug" && from !== "resolved" && issue.status === "resolved";
}

const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

/** The reporter's address, lower-cased: the one `identify()` gave, else the
 *  first field of type `email`. Null when there is none that looks like an
 *  address. */
export function reporterEmail(issue: Pick<IssueRecord, "metadata">): string | null {
  const { identity, fields } = issue.metadata;
  const given = identity?.email ?? fields?.find((f) => f.type === "email")?.value;
  const email = given?.trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL.test(email)) return null;
  return email;
}

// The app secret signs other things too (file links): the prefix keeps one
// kind of token from being taken for another.
const UNSUBSCRIBE = "reporter-unsubscribe:";

/** The token in an unsubscribe link: which project, which address. Never
 *  expires, as the link in an old email has to keep working. */
export function unsubscribeToken(secret: string, projectId: string, email: string): string {
  return sign(UNSUBSCRIBE + JSON.stringify({ p: projectId, e: email }), secret);
}

/** What an unsubscribe token says, or null when it isn't one we signed. */
export function readUnsubscribeToken(secret: string, token: string): { projectId: string; email: string } | null {
  const payload = verify(token, secret);
  if (!payload?.startsWith(UNSUBSCRIBE)) return null;
  try {
    const { p, e } = JSON.parse(payload.slice(UNSUBSCRIBE.length)) as { p?: unknown; e?: unknown };
    if (typeof p !== "string" || typeof e !== "string") return null;
    return { projectId: p, email: e };
  } catch {
    return null;
  }
}

const EXCERPT_MAX = 200;

/** `text` on one line, cut to `EXCERPT_MAX` characters. */
function excerptOf(text: string | null): string | null {
  const line = text?.replace(/\s+/g, " ").trim();
  if (!line) return null;
  return line.length > EXCERPT_MAX ? `${line.slice(0, EXCERPT_MAX - 1)}…` : line;
}

/**
 * After triage changes: email the reporter of every bug report among them
 * that has just become resolved, when its project emails reporters, the
 * report carries an address, and that address hasn't opted out of the
 * project's emails. Never throws: a failure is logged, and costs the change
 * nothing.
 */
export async function notifyFixed(deps: Deps, moves: readonly IssueStatusMove[]): Promise<void> {
  const projects = new Map<string, Promise<ProjectRecord | null>>();
  for (const move of moves) {
    if (!becameFixed(move)) continue;
    const { issue } = move;
    try {
      const email = reporterEmail(issue);
      if (!email) continue;
      let project = projects.get(issue.projectId);
      if (!project) {
        project = deps.store.projects.get(issue.projectId);
        projects.set(issue.projectId, project);
      }
      const settings = (await project)?.reporterNotify;
      const name = (await project)?.name;
      if (!settings?.email || name === undefined) continue;
      if (await deps.store.projects.hasOptedOut(issue.projectId, email)) continue;
      const token = unsubscribeToken(deps.options.secret, issue.projectId, email);
      const rendered = reporterFixedEmail({
        projectName: name,
        message: settings.message ?? DEFAULT_FIXED_MESSAGE,
        excerpt: excerptOf(issue.text),
        pageUrl: issue.metadata.url || null,
        unsubscribeUrl: `${deps.options.publicUrl.replace(/\/+$/, "")}/unsubscribe/${token}`,
      });
      await deps.emailer.send({
        to: email,
        ...rendered,
        ...(deps.options.replyTo ? { replyTo: deps.options.replyTo } : {}),
      });
    } catch (err) {
      console.error(`[notify] could not tell the reporter of issue ${issue.id} that it was fixed:`, err);
    }
  }
}
