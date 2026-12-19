import { Hono, type Context } from "hono";
import { z } from "zod";
import type { IssueStatus, IssueTriagePatch, SimilarIssue } from "@tellfix/shared";

import { deliverIssue, takesNewReports } from "../integrations/dispatch.ts";
import { pushStatusEverywhere } from "../integrations/syncs.ts";
import { sendIssueStatusEvents } from "../integrations/webhook-events.ts";
import { issueAccess, issuesAccess } from "../lib/access.ts";
import { sendResolutionEmail } from "../lib/lifecycle-emails.ts";
import { runInBackground } from "../runtime/background.ts";
import { toDelivery, toIssue, toIssueEvent } from "../lib/serialize.ts";
import { CANDIDATE_LIMIT, findSimilar, OPEN_STATUSES } from "../lib/similarity.ts";
import { triageError } from "../store/issue-triage.ts";
import { requireModule } from "../store/modules.ts";
import type { IssueRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

const featureLink = z.object({ featureId: z.string().min(1).nullable() });

/** A manual send or retry; `provider` resends to that provider's
 *  destinations only, `destinationId` to that one (one webhook of several). */
const sendSchema = z
  .object({
    provider: z
      .enum(["github", "azure-devops", "slack", "linear", "jira", "webhook", "teams", "discord", "shortcut", "gitlab", "clickup", "trello"])
      .optional(),
    destinationId: z.string().min(1).optional(),
  })
  .nullable();

const triageSchema = z
  .object({
    status: z.enum(["new", "open", "in_progress", "resolved", "closed"]).optional(),
    priority: z.enum(["none", "low", "medium", "high", "urgent"]).optional(),
    closeReason: z.enum(["wont_fix", "duplicate", "not_reproducible", "spam"]).nullable().optional(),
    /** Merge into this report: closes as a duplicate pointing there. */
    duplicateOf: z.string().min(1).nullable().optional(),
    /** When resolving, set false to suppress the automated resolution email. */
    notifyReporter: z.boolean().optional(),
  })
  .refine(
    (p) =>
      p.status !== undefined || p.priority !== undefined || p.closeReason !== undefined || p.duplicateOf !== undefined,
    { message: "nothing to update" },
  );

/** How far a chain of merges is followed to the report at its end. */
const MAX_MERGE_HOPS = 10;

/**
 * The patch to apply when merging `issues` into `patch.duplicateOf`: the
 * report merged into must be in the same project, and when it was itself
 * merged into another, the patch points at the end of that chain instead,
 * so every duplicate names the report still open. A 4xx response when the
 * merge can't happen; the patch unchanged when it isn't a merge.
 */
async function mergeTarget(
  c: Context<AppEnv>,
  issues: readonly IssueRecord[],
  patch: IssueTriagePatch,
): Promise<IssueTriagePatch | Response> {
  if (typeof patch.duplicateOf !== "string") return patch;
  const merged = new Set(issues.map((i) => i.id));
  let target = await issueAccess(c, patch.duplicateOf);
  for (let hop = 0; hop < MAX_MERGE_HOPS && !(target instanceof Response) && target.issue.duplicateOf; hop++) {
    target = await issueAccess(c, target.issue.duplicateOf);
  }
  if (target instanceof Response) return c.json({ error: "The report to merge into was not found" }, 404);
  const into = target.issue;
  if (issues.some((i) => i.projectId !== into.projectId)) {
    return c.json({ error: "Reports merge only within their project" }, 400);
  }
  if (merged.has(into.id)) {
    const error =
      into.id === patch.duplicateOf
        ? "A report can't be merged into itself"
        : "That report was merged into this one: reopen it before merging the other way";
    return c.json({ error }, 400);
  }
  return { ...patch, duplicateOf: into.id };
}

/** Bulk edits: one patch for up to 100 issues. */
const bulkSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
  patch: triageSchema,
});

/** Reading an issue: the core. Its deliveries come along when the store keeps them. */
export const issuesRoute = new Hono<AppEnv>()
  .get("/:id", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const { store, storage } = c.get("deps");
    const sent = store.integrations ? await store.integrations.listDeliveries(access.issue.id) : undefined;
    return c.json(await toIssue(access.issue, storage, sent, access.project.sentryOrg));
  })
  // The open reports that look like the same problem, most alike first
  // (lib/similarity.ts), among the project's newest open ones. Only a
  // suggestion: merging is a triage change someone makes.
  .get("/:id/similar", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const { store, storage } = c.get("deps");
    const candidates = await store.issues.listForProject(access.issue.projectId, {
      status: OPEN_STATUSES,
      kind: access.issue.kind,
      limit: CANDIDATE_LIMIT,
    });
    const found = findSimilar(access.issue, candidates);
    const org = access.project.sentryOrg;
    const similar: SimilarIssue[] = await Promise.all(
      found.map(async ({ row, score, reasons }) => ({
        issue: await toIssue(row, storage, undefined, org),
        score,
        reasons,
      })),
    );
    return c.json(similar);
  });

/** Triage: status, priority and close reason, one issue or many, and the
 *  activity log. Mounted with the triage module. */
export const triageRoute = new Hono<AppEnv>()
  .patch("/:id", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const parsed = triageSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const { notifyReporter, ...triageInput } = parsed.data;
    const error = triageError(access.issue, triageInput);
    if (error) return c.json({ error }, 400);
    const patch = await mergeTarget(c, [access.issue], triageInput);
    if (patch instanceof Response) return patch;
    const triage = requireModule(c.get("store"), "triage");
    const [row] = await triage.apply([access.issue.id], patch, access.uid);
    if (!row) return c.json({ error: "Not found" }, 404);
    const deps = c.get("deps");
    runInBackground(c, pushStatusEverywhere(deps, access.issue.status, row));
    runInBackground(
      c,
      sendIssueStatusEvents(deps, [{ from: access.issue.status, issue: row }], { type: "user", id: access.uid }),
    );
    if (access.issue.status !== "resolved" && row.status === "resolved" && notifyReporter !== false) {
      runInBackground(c, sendResolutionEmail(deps, access.project, row));
    }
    return c.json(await toIssue(row, deps.storage, undefined, access.project.sentryOrg));
  })
  .patch("/", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const parsed = bulkSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const { ids } = parsed.data;
    // Check every id before changing any; the store then writes them all in
    // one transaction, so the edit is all or nothing.
    const unique = [...new Set(ids)];
    const access = await issuesAccess(c, unique);
    if (access instanceof Response) return access;
    const before = new Map<string, IssueStatus>();
    const sentryOrgs = new Map<string, string | null>();
    const found: IssueRecord[] = [];
    const { notifyReporter, ...triageInput } = parsed.data.patch;
    for (const id of unique) {
      const issue = access.issues.get(id);
      if (!issue) return c.json({ error: "Not found" }, 404);
      const error = triageError(issue, triageInput);
      if (error) return c.json({ error, id }, 400);
      before.set(id, issue.status);
      sentryOrgs.set(id, access.projects.get(issue.projectId)?.sentryOrg ?? null);
      found.push(issue);
    }
    const patch = await mergeTarget(c, found, triageInput);
    if (patch instanceof Response) return patch;
    const updated = await requireModule(c.get("store"), "triage").apply(unique, patch, access.uid);
    const deps = c.get("deps");
    runInBackground(
      c,
      Promise.all(updated.map((row) => pushStatusEverywhere(deps, before.get(row.id) ?? row.status, row))),
    );
    runInBackground(
      c,
      sendIssueStatusEvents(
        deps,
        updated.map((row) => ({ from: before.get(row.id) ?? row.status, issue: row })),
        { type: "user", id: uid },
      ),
    );
    if (notifyReporter !== false) {
      const newlyResolved = updated.filter((row) => before.get(row.id) !== "resolved" && row.status === "resolved");
      if (newlyResolved.length > 0) {
        runInBackground(
          c,
          Promise.all(
            newlyResolved.map((row) => {
              const project = access.projects.get(row.projectId);
              return project ? sendResolutionEmail(deps, project, row) : Promise.resolve();
            }),
          ),
        );
      }
    }
    return c.json(
      await Promise.all(updated.map((row) => toIssue(row, deps.storage, undefined, sentryOrgs.get(row.id)))),
    );
  })
  .get("/:id/activity", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const store = c.get("store");
    const events = await requireModule(store, "triage").listEvents(access.issue.id);
    const adapter = requireModule(store, "auth").adapter();
    const names = new Map<string, string>();
    for (const actorId of new Set(events.map((e) => e.actorId))) {
      if (!actorId) continue;
      const user = await adapter.getUser?.(actorId);
      const name = user?.name ?? user?.email;
      if (name) names.set(actorId, name);
    }
    return c.json(events.map((e) => toIssueEvent(e, names)));
  });

/** Attach a feature request to one of its project's features, or send it
 *  back to waiting with { featureId: null }. Mounted with the features module. */
export const issueFeatureRoute = new Hono<AppEnv>().put("/:id/feature", async (c) => {
  const parsed = featureLink.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
  const access = await issueAccess(c, c.req.param("id"));
  if (access instanceof Response) return access;
  const { issue } = access;
  const store = c.get("store");
  const features = requireModule(store, "features");
  if (issue.kind !== "feature") return c.json({ error: "Only a feature request joins a feature" }, 400);
  const { featureId } = parsed.data;
  if (featureId !== null) {
    const feature = await features.get(featureId);
    if (!feature || feature.projectId !== issue.projectId) {
      return c.json({ error: "Feature not found" }, 404);
    }
  }
  await features.attach(issue.id, featureId);
  const row = await store.issues.get(issue.id);
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(await toIssue(row, c.get("deps").storage));
});

/** Send an issue to its destinations now, and answer with every delivery of
 *  the issue, not just the ones sent now. 409 when nothing was sent because
 *  each delivery asked for is already being sent (`claimDelivery`): a double
 *  click, or two people at once. Mounted with the integrations module. */
export const issueDeliveriesRoute = new Hono<AppEnv>().post("/:id/deliveries", async (c) => {
  const parsed = sendSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
  const access = await issueAccess(c, c.req.param("id"));
  if (access instanceof Response) return access;
  const integrations = requireModule(c.get("store"), "integrations");
  const provider = parsed.data?.provider;
  const destinationId = parsed.data?.destinationId;
  // A delivery outlives its destination, so check what is configured, not what was sent.
  // A webhook that only takes status changes isn't sent reports, by hand either.
  const targets = (await integrations.deliveryTargets(access.issue.projectId, { includePaused: true })).filter(
    (t) =>
      (!provider || t.destination.provider === provider) &&
      (!destinationId || t.destination.id === destinationId) &&
      takesNewReports(t.destination),
  );
  if (targets.length === 0) return c.json({ error: "No destination configured" }, 409);
  const attempted = await deliverIssue(c.get("deps"), access.issue.id, { force: true, provider, destinationId });
  const deliveries = await integrations.listDeliveries(access.issue.id);
  const asked = new Set(targets.map((t) => t.destination.id));
  const inFlight = deliveries.filter((d) => d.status === "pending" && d.destinationId !== null && asked.has(d.destinationId));
  if (attempted.length === 0 && inFlight.length > 0) {
    return c.json({ error: "This report is already being sent. Try again in a moment.", code: "delivery_in_flight" }, 409);
  }
  return c.json(deliveries.map(toDelivery));
});
