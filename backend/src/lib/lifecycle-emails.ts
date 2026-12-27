import { hashToken } from "../auth/tokens.ts";
import type { Deps, ResolvedOptions } from "../deps.ts";
import { reporterReceiptEmail } from "../email/templates/reporter-receipt.ts";
import { reporterResolvedEmail } from "../email/templates/reporter-resolved.ts";
import { reporterShippedEmail } from "../email/templates/reporter-shipped.ts";
import type { EmailMessage } from "../email/types.ts";
import { teamAlertEmail } from "../email/templates/team-alert.ts";
import type { IssueStatusMove } from "../integrations/webhook-events.ts";
import type { FeatureRecord, IssueRecord, ProjectRecord } from "../store/types.ts";
import { isValidEmail, normalizeEmail } from "./email-validation.ts";
import { checkRateLimit, type RateRule } from "./rate-limit.ts";
import { sign, verify } from "./signed.ts";

/** Caps on receipt emails. `/ingest` is public and a project's key sits in
 *  every page's snippet, so whoever has it can name any address: these keep
 *  that from turning into a mailing list. Counted in `deps.hitCounter`, shared
 *  by every instance when the store keeps rate limits. */
export const RECEIPT_EMAIL_LIMITS: { perProject: RateRule; perRecipient: RateRule } = {
  /** All receipts from one project. */
  perProject: { max: 100, windowMs: 60 * 60_000 },
  /** One address on one project: a person files a few reports, not dozens. */
  perRecipient: { max: 3, windowMs: 24 * 60 * 60_000 },
};

/** How many people who only voted on the public portal hear that a feature
 *  shipped. Anyone can type any address there, so this keeps a feature from
 *  becoming a mailing list; whoever voted first is told. */
export const MAX_VOTER_EMAILS_PER_FEATURE = 500;

/** Shipped emails sent at once. Each is claimed as its batch starts, so a host
 *  that stops the work part way leaves the rest unclaimed. */
export const SHIPPED_EMAIL_BATCH = 10;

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
export function verifyUnsubscribeToken(token: string, secret: string): { projectId: string; email: string } | null {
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
  if (await receiptLimited(deps, project.id, email)) {
    console.warn(`[email] receipt for issue ${issue.id} skipped: receipt rate limit reached`);
    return;
  }
  // Only what the project wrote goes in: the report's words and page come
  // from whoever called /ingest, and must not ride along to an inbox.
  const rendered = reporterReceiptEmail({
    projectName: project.name,
    issueId: issue.id,
    kind: issue.kind,
    unsubscribeUrl: unsubscribeUrl(deps.options, project.id, email),
  });
  const replyTo = replyToFor(deps, project);
  await deps.emailer.send({
    to: email,
    ...rendered,
    ...(replyTo && { replyTo }),
  });
  await deps.store.issues.markEmailSent(issue.id, "receipt", new Date());
}

/** Counts this receipt against both caps; true when either is spent. */
async function receiptLimited(deps: Deps, projectId: string, email: string): Promise<boolean> {
  const now = new Date();
  const project = await checkRateLimit(
    deps.hitCounter,
    `email:receipt:project:${projectId}`,
    RECEIPT_EMAIL_LIMITS.perProject,
    now,
  );
  if (project.limited) return true;
  // Hashed: the counter's keys are stored, and an address is personal data.
  const recipient = await checkRateLimit(
    deps.hitCounter,
    `email:receipt:to:${projectId}:${await hashToken(email)}`,
    RECEIPT_EMAIL_LIMITS.perRecipient,
    now,
  );
  return recipient.limited;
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

/** Concurrent status changes can both see the same unsent reports. Reserve
 *  them before contacting the mailer, without holding DB locks during I/O. */
async function sendResolutionOnce(deps: Deps, ids: string[], message: EmailMessage): Promise<void> {
  const at = new Date();
  if (!(await deps.store.issues.claimResolutionEmail(ids, at))) return;
  try {
    await deps.emailer.send(message);
  } catch (err) {
    await deps.store.issues.releaseResolutionEmail(ids, at);
    throw err;
  }
}

/** Sends the reporter resolution email when an issue transitions to `resolved`,
 *  once per report: resolving it again after a reopen sends nothing more.
 *  Runs in the background and never throws. */
export async function sendResolutionEmail(
  deps: Deps,
  project: ProjectRecord,
  issue: Pick<IssueRecord, "id" | "kind" | "text" | "metadata" | "resolutionEmailSentAt">,
): Promise<void> {
  if (!project.sendResolutionEmail || issue.resolutionEmailSentAt) return;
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
      message: project.resolutionMessage,
      unsubscribeUrl: unsubscribeUrl(deps.options, project.id, normalized),
    });
    const replyTo = replyToFor(deps, project);
    await sendResolutionOnce(deps, [issue.id], {
      to: normalized,
      ...rendered,
      ...(replyTo && { replyTo }),
    });
  } catch (err) {
    console.error(`[email] resolution email failed for issue ${issue.id}:`, err);
  }
}

/** Sends a shipped email to attached feature-request reporters, and to public
 *  portal voters who left an email, when a feature moves to `shipped` and
 *  resolution emails are enabled. One email per address per feature: each
 *  attached issue and vote is marked, so rapid status toggles never spam
 *  anyone. Runs in the background and never throws. */
export async function sendFeatureShippedEmails(
  deps: Deps,
  project: ProjectRecord,
  feature: Pick<FeatureRecord, "id"> & Partial<Pick<FeatureRecord, "title" | "isPublic">>,
): Promise<void> {
  if (!project.sendResolutionEmail) return;
  try {
    const [attached, votes] = await Promise.all([
      deps.store.issues.listForProject(project.id, { featureId: feature.id }),
      deps.store.features?.listEmailVotes(feature.id) ?? [],
    ]);
    const byEmail = new Map<string, ShippedRecipient>();
    const recipient = (raw: string | null | undefined) => {
      const address = raw?.trim();
      if (!address || !isValidEmail(address)) return null;
      const email = normalizeEmail(address);
      const known = byEmail.get(email);
      if (known) return known;
      const added: ShippedRecipient = { email, issueIds: [], voteIds: [], told: false };
      byEmail.set(email, added);
      return added;
    };
    for (const issue of attached) recipient(issue.metadata.identity?.email)?.issueIds.push(issue.id);
    for (const vote of votes) {
      const voter = recipient(vote.voterEmail);
      if (!voter) continue;
      voter.voteIds.push(vote.id);
      if (vote.shippedEmailSentAt) voter.told = true;
    }

    const all = [...byEmail.values()];
    const votersOnly = all.filter((r) => r.issueIds.length === 0);
    const waiting = votersOnly.filter((r) => !r.told);
    const room = Math.max(0, MAX_VOTER_EMAILS_PER_FEATURE - (votersOnly.length - waiting.length));
    if (waiting.length > room) {
      console.warn(
        `[email] feature ${feature.id}: ${waiting.length - room} portal voters past the cap were not emailed`,
      );
    }
    const recipients = [...all.filter((r) => r.issueIds.length > 0), ...waiting.slice(0, room)];
    if (recipients.length === 0) return;

    const unsubscribed = await deps.store.projects.listUnsubscribedEmails(
      project.id,
      recipients.map((r) => r.email),
    );
    const eligible = recipients.filter((to) => !unsubscribed.has(to.email));
    if (eligible.length === 0) return;

    const replyTo = replyToFor(deps, project);
    // The title can be a reporter's own words, so it is named only once the
    // team has published it.
    const title = project.portalEnabled && feature.isPublic ? feature.title : undefined;
    for (let i = 0; i < eligible.length; i += SHIPPED_EMAIL_BATCH) {
      await Promise.all(
        eligible.slice(i, i + SHIPPED_EMAIL_BATCH).map(async (to) => {
          try {
            const rendered = reporterShippedEmail({
              projectName: project.name,
              featureTitle: title,
              message: project.resolutionMessage,
              unsubscribeUrl: unsubscribeUrl(deps.options, project.id, to.email),
            });
            await sendShippedOnce(deps, to, { to: to.email, ...rendered, ...(replyTo && { replyTo }) });
          } catch (err) {
            console.error(`[email] shipped email failed for feature ${feature.id}:`, err);
          }
        }),
      );
    }
  } catch (err) {
    console.error(`[email] shipped emails failed for feature ${feature.id}:`, err);
  }
}

interface ShippedRecipient {
  email: string;
  issueIds: string[];
  voteIds: string[];
  /** Already told about this feature, through a vote. */
  told: boolean;
}

/** One shipped email to one address. A vote asked for this very email, so for
 *  a voter the vote decides: a report of theirs that was resolved, and mailed
 *  about, earlier doesn't stand in for it. Without a vote the reports decide. */
async function sendShippedOnce(deps: Deps, to: ShippedRecipient, message: EmailMessage): Promise<void> {
  const { issues, features } = deps.store;
  const { issueIds, voteIds } = to;
  const at = new Date();
  if (features && voteIds.length > 0) {
    if (!(await features.claimVoteShippedEmail(voteIds, at))) return;
    if (issueIds.length > 0) await issues.claimResolutionEmail(issueIds, at);
  } else if (!(await issues.claimResolutionEmail(issueIds, at))) {
    return;
  }
  try {
    await deps.emailer.send(message);
  } catch (err) {
    // each gives back only what this attempt marked
    await issues.releaseResolutionEmail(issueIds, at);
    await features?.releaseVoteShippedEmail(voteIds, at);
    throw err;
  }
}

function replyToFor(deps: Deps, project: ProjectRecord): string | undefined {
  return project.replyToEmail?.trim() || deps.options.replyTo?.trim() || undefined;
}

/** Resolution emails for status moves made elsewhere, such as a linked
 *  tracker closing its ticket: each move into `resolved` emails its reporter
 *  as a dashboard Resolve does. Never throws. */
export async function sendResolutionEmailsForMoves(deps: Deps, moves: readonly IssueStatusMove[]): Promise<void> {
  const resolved = moves.filter((m) => m.from !== "resolved" && m.issue.status === "resolved");
  await Promise.all(
    resolved.map(async ({ issue }) => {
      try {
        const project = await deps.store.projects.get(issue.projectId);
        if (project) await sendResolutionEmail(deps, project, issue);
      } catch (err) {
        console.error(`[email] resolution email failed for issue ${issue.id}:`, err);
      }
    }),
  );
}
