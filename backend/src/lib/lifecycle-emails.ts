import type { Deps, ResolvedOptions } from "../deps.ts";
import { reporterReceiptEmail } from "../email/templates/reporter-receipt.ts";
import { reporterResolvedEmail } from "../email/templates/reporter-resolved.ts";
import { teamAlertEmail } from "../email/templates/team-alert.ts";
import type { IssueRecord, ProjectRecord } from "../store/types.ts";
import { isValidEmail, normalizeEmail } from "./email-validation.ts";
import { sign, verify } from "./signed.ts";

const UNSUB_PREFIX = "unsub:";

/** Signed one-click unsubscribe URL for automated reporter emails on a project. */
export function unsubscribeUrl(
  options: Pick<ResolvedOptions, "publicUrl" | "secret">,
  projectId: string,
  email: string,
): string {
  const payload = `${UNSUB_PREFIX}${JSON.stringify({ projectId, email: normalizeEmail(email) })}`;
  const base = options.publicUrl.replace(/\/+$/, "");
  return `${base}/unsubscribe/${sign(payload, options.secret)}`;
}

/** Verifies a signed unsubscribe token and returns `{ projectId, email }`, or
 *  null when the token is invalid or tampered with. */
export function verifyUnsubscribeToken(
  token: string,
  secret: string,
): { projectId: string; email: string } | null {
  const verified = verify(token, secret);
  if (!verified || !verified.startsWith(UNSUB_PREFIX)) return null;
  try {
    const parsed = JSON.parse(verified.slice(UNSUB_PREFIX.length)) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "projectId" in parsed &&
      "email" in parsed &&
      typeof parsed.projectId === "string" &&
      typeof parsed.email === "string" &&
      parsed.projectId.length > 0 &&
      isValidEmail(parsed.email)
    ) {
      return { projectId: parsed.projectId, email: normalizeEmail(parsed.email) };
    }
    return null;
  } catch {
    return null;
  }
}

/** Sends the reporter receipt email and team alert emails for a newly accepted
 *  report. Runs in the background and never throws. */
export async function sendIngestEmails(
  deps: Deps,
  project: ProjectRecord,
  issue: Pick<IssueRecord, "id" | "projectId" | "kind" | "text" | "metadata">,
): Promise<void> {
  const tasks: Promise<void>[] = [];
  const reporterEmail = issue.metadata.identity?.email?.trim();

  if (project.sendReceiptEmail && reporterEmail && isValidEmail(reporterEmail)) {
    tasks.push(
      sendReporterReceipt(deps, project, issue, normalizeEmail(reporterEmail)).catch((err: unknown) => {
        console.error(`[email] receipt failed for issue ${issue.id}:`, err);
      }),
    );
  }

  if (project.teamAlertEmails.length > 0) {
    tasks.push(
      sendTeamAlerts(deps, project, issue).catch((err: unknown) => {
        console.error(`[email] team alerts failed for issue ${issue.id}:`, err);
      }),
    );
  }

  if (tasks.length > 0) await Promise.allSettled(tasks);
}

async function sendReporterReceipt(
  deps: Deps,
  project: ProjectRecord,
  issue: Pick<IssueRecord, "id" | "kind" | "text" | "metadata">,
  email: string,
): Promise<void> {
  if (await deps.store.projects.isEmailUnsubscribed(project.id, email)) return;
  const rendered = reporterReceiptEmail({
    projectName: project.name,
    issueId: issue.id,
    kind: issue.kind,
    summary: issue.text,
    pageUrl: issue.metadata.url || null,
    unsubscribeUrl: unsubscribeUrl(deps.options, project.id, email),
  });
  await deps.emailer.send({
    to: email,
    ...rendered,
    ...(deps.options.replyTo && { replyTo: deps.options.replyTo }),
  });
  await deps.store.issues.markEmailSent(issue.id, "receipt", new Date());
}

async function sendTeamAlerts(
  deps: Deps,
  project: ProjectRecord,
  issue: Pick<IssueRecord, "id" | "projectId" | "kind" | "text" | "metadata">,
): Promise<void> {
  const identity = issue.metadata.identity;
  const reporter = identity?.name
    ? identity.email
      ? `${identity.name} (${identity.email})`
      : identity.name
    : identity?.email || null;
  const dashboardUrl = `${deps.options.dashboardOrigin.replace(/\/+$/, "")}/projects/${issue.projectId}/issues/${issue.id}`;
  const rendered = teamAlertEmail({
    projectName: project.name,
    issueId: issue.id,
    kind: issue.kind,
    summary: issue.text,
    reporter,
    pageUrl: issue.metadata.url || null,
    dashboardUrl,
  });
  await Promise.allSettled(
    project.teamAlertEmails.map(async (recipient) => {
      if (!isValidEmail(recipient)) return;
      try {
        await deps.emailer.send({
          to: normalizeEmail(recipient),
          ...rendered,
          ...(deps.options.replyTo && { replyTo: deps.options.replyTo }),
        });
      } catch (err) {
        console.error(`[email] team alert to ${recipient} failed for issue ${issue.id}:`, err);
      }
    }),
  );
}

/** Sends the reporter resolution email when an issue transitions to `resolved`.
 *  Runs in the background and never throws. */
export async function sendResolutionEmail(
  deps: Deps,
  project: ProjectRecord,
  issue: Pick<IssueRecord, "id" | "kind" | "text" | "metadata">,
): Promise<void> {
  if (!project.sendResolutionEmail) return;
  const reporterEmail = issue.metadata.identity?.email?.trim();
  if (!reporterEmail || !isValidEmail(reporterEmail)) return;
  const normalized = normalizeEmail(reporterEmail);
  try {
    if (await deps.store.projects.isEmailUnsubscribed(project.id, normalized)) return;
    const rendered = reporterResolvedEmail({
      projectName: project.name,
      issueId: issue.id,
      kind: issue.kind,
      summary: issue.text,
      unsubscribeUrl: unsubscribeUrl(deps.options, project.id, normalized),
    });
    await deps.emailer.send({
      to: normalized,
      ...rendered,
      ...(deps.options.replyTo && { replyTo: deps.options.replyTo }),
    });
    await deps.store.issues.markEmailSent(issue.id, "resolution", new Date());
  } catch (err) {
    console.error(`[email] resolution email failed for issue ${issue.id}:`, err);
  }
}
