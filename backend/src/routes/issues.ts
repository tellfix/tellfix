import { Hono, type Context } from "hono";
import { z } from "zod";
import type { IssueStatus, IssueTriagePatch, SimilarIssue } from "@tellfix/shared";

import { deliverIssue, takesNewReports } from "../integrations/dispatch.ts";
import { notifySlackTriageBatch, notifySlackTriageUpdate } from "../integrations/slack-updates.ts";
import { pushStatusBatch, pushStatusEverywhere } from "../integrations/syncs.ts";
import { sendIssueStatusEvents } from "../integrations/webhook-events.ts";
import { issueAccess, issuesAccess, getAccessCache, inHistory } from "../lib/access.ts";
import { deliveriesForIssues, enrichIssues } from "../lib/collaboration.ts";
import { sendResolutionEmail } from "../lib/lifecycle-emails.ts";
import { issueFileKeys } from "../lib/retention.ts";
import { runInBackground } from "../runtime/background.ts";
import { reportLinks, issueTitle, toDelivery, toIssue, toIssueEvent, toIssues } from "../lib/serialize.ts";
import { CANDIDATE_LIMIT, findSimilar, OPEN_STATUSES } from "../lib/similarity.ts";
import { InvalidAssigneeError, triageError } from "../store/issue-triage.ts";
import { requireModule } from "../store/modules.ts";
import type { IssueRecord, ProjectRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

const featureLink = z.object({ featureId: z.string().min(1).nullable() });

/** A manual send or retry; `provider` resends to that provider's
 *  destinations only, `destinationId` to that one (one webhook of several). */
const sendSchema = z
  .object({
    provider: z
      .enum([
        "github",
        "azure-devops",
        "slack",
        "linear",
        "jira",
        "webhook",
        "teams",
        "discord",
        "shortcut",
        "gitlab",
        "clickup",
        "trello",
        "asana",
        "notion",
        "zendesk",
        "intercom",
        "monday",
        "basecamp",
        "wrike",
        "teamwork",
      ])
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
    /** Assigned team member's user ID, or null to unassign. */
    assigneeId: z.string().min(1).nullable().optional(),
    /** Replace the issue's governed project tags with this exact list of tag IDs. */
    tagIds: z.array(z.string().min(1)).max(50).optional(),
    /** Attach these governed project tag IDs (for single or bulk updates). */
    addTagIds: z.array(z.string().min(1)).max(50).optional(),
    /** Detach these governed project tag IDs (for single or bulk updates). */
    removeTagIds: z.array(z.string().min(1)).max(50).optional(),
  })
  .refine(
    (p) =>
      p.status !== undefined ||
      p.priority !== undefined ||
      p.closeReason !== undefined ||
      p.duplicateOf !== undefined ||
      p.assigneeId !== undefined ||
      p.tagIds !== undefined ||
      p.addTagIds !== undefined ||
      p.removeTagIds !== undefined,
    { message: "nothing to update" },
  );

function hasTriageField(p: IssueTriagePatch): boolean {
  return (
    p.status !== undefined ||
    p.priority !== undefined ||
    p.closeReason !== undefined ||
    p.duplicateOf !== undefined ||
    p.assigneeId !== undefined
  );
}

function hasTagField(p: IssueTriagePatch): boolean {
  return p.tagIds !== undefined || p.addTagIds !== undefined || p.removeTagIds !== undefined;
}

/** Rejects assignment to a user who is not a member of every affected project's team. */
async function validateAssignee(
  c: Context<AppEnv>,
  projects: readonly ProjectRecord[],
  assigneeId: string | null | undefined,
): Promise<Response | null> {
  if (typeof assigneeId !== "string") return null;
  const store = c.get("store");
  if (store.teams) {
    const teamIds = [...new Set(projects.map((p) => p.teamId))];
    for (const teamId of teamIds) {
      const member = await store.teams.membership(teamId, assigneeId);
      if (!member) {
        return c.json({ error: "Assignee must be a member of the project's team" }, 400);
      }
    }
    return null;
  }
  if (store.auth) {
    const user = await store.auth.adapter().getUser?.(assigneeId);
    if (!user) return c.json({ error: "Assignee not found" }, 400);
  }
  return null;
}

function assignmentFailure(error: unknown): InvalidAssigneeError {
  if (error instanceof InvalidAssigneeError) return error;
  throw error;
}

/** Validates the tags a patch attaches (tagIds / addTagIds) against each affected project's tag catalog. */
async function validateTagPatch(
  c: Context<AppEnv>,
  projects: readonly ProjectRecord[],
  patch: IssueTriagePatch,
): Promise<Response | null> {
  if (!hasTagField(patch)) return null;
  if (patch.tagIds !== undefined && (patch.addTagIds !== undefined || patch.removeTagIds !== undefined)) {
    return c.json({ error: "Provide either tagIds or addTagIds/removeTagIds, not both" }, 400);
  }
  const collab = c.get("store").collaboration;
  if (!collab) return c.json({ error: "Collaboration module is not available" }, 404);
  // only tags being attached must be the project's own; detaching an id the
  // issue doesn't carry (a tag deleted meanwhile, or another project's) does nothing
  const referenced = [...new Set([...(patch.tagIds ?? []), ...(patch.addTagIds ?? [])])];
  if (referenced.length === 0) return null;
  const uniqueProjects = [...new Map(projects.map((p) => [p.id, p])).values()];
  for (const project of uniqueProjects) {
    const projectTags = await collab.listTags(project.id);
    const valid = new Set(projectTags.map((t) => t.id));
    for (const tagId of referenced) {
      if (!valid.has(tagId)) {
        return c.json({ error: "Tag does not belong to this project" }, 400);
      }
    }
  }
  return null;
}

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
    target = await issueAccess(c, target.issue.duplicateOf, "member", { anyAge: true });
    if (!(target instanceof Response) && !inHistory(target.issue, target.benefits.since)) {
      return c.json({ error: "That report was merged into one older than your plan's report history" }, 400);
    }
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

/** Bulk permanent deletion: up to 100 issues per request. */
const bulkDeleteSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
});

/** Reading an issue: the core. Its deliveries come along when the store keeps them. */
export const issuesRoute = new Hono<AppEnv>()
  .get("/:id", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const deps = c.get("deps");
    const sent = deps.store.integrations ? await deps.store.integrations.listDeliveries(access.issue.id) : undefined;
    const [issue] = await enrichIssues(deps, [access.issue], {
      deliveriesByIssue: sent ? new Map([[access.issue.id, sent]]) : undefined,
      sentryOrgByIssue: new Map([[access.issue.id, access.project.sentryOrg]]),
      limitedHistory: access.benefits.since !== undefined,
      duplicateTargets: (target) => inHistory(target, access.benefits.since),
      teamIds: [access.project.teamId],
    });
    return c.json(issue);
  })
  // The open reports that look like the same problem, most alike first
  // (lib/similarity.ts), among the project's newest open ones. Only a
  // suggestion: merging is a triage change someone makes.
  .get("/:id/similar", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const { store } = c.get("deps");
    const candidates = await store.issues.listSimilarityCandidates(access.issue.projectId, {
      status: OPEN_STATUSES,
      since: access.benefits.since,
      kind: access.issue.kind,
      limit: CANDIDATE_LIMIT,
    });
    const found = findSimilar(access.issue, candidates);
    const fullRows = found.length > 0 ? await store.issues.getMany(found.map((f) => f.row.id)) : [];
    const org = access.project.sentryOrg;
    const issues = await toIssues(fullRows, reportLinks(c.get("deps"), access.benefits.since !== undefined), {
      sentryOrg: org,
    });
    const byId = new Map(issues.map((issue) => [issue.id, issue]));
    const similar: SimilarIssue[] = found.flatMap(({ row, score, reasons }) => {
      const issue = byId.get(row.id);
      return issue ? [{ issue, score, reasons }] : [];
    });
    return c.json(similar);
  });

/** Delete known files first so a failed storage operation leaves a retryable row. */
async function deleteReports(c: Context<AppEnv>, rows: IssueRecord[]) {
  const { store, storage } = c.get("deps");
  const keys = rows.flatMap(issueFileKeys);
  if (keys.length > 0) {
    if (!storage.delete) return c.json({ error: "File storage cannot delete files" }, 501);
    await storage.delete(keys);
  }
  const deleted = await requireModule(store, "triage").deleteIssues(rows.map((row) => row.id));
  // A background crop can finish between the access read and row deletion.
  // After deletion the worker removes any later upload that it cannot attach.
  const possibleCrops = rows
    .filter((row) => !row.cropKey && row.region && row.screenshotKey?.endsWith(".png"))
    .map((row) => `${row.projectId}/${row.id}/crop.png`);
  if (possibleCrops.length > 0) await storage.delete?.(possibleCrops);
  return c.json({ ok: true, deleted });
}

/** Triage: status, priority, assignee, tags and close reason, one issue or many,
 *  and the activity log. Mounted with the triage module. */
export const triageRoute = new Hono<AppEnv>()
  .patch("/:id", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const parsed = triageSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const { notifyReporter, ...triageInput } = parsed.data;
    const error = triageError(access.issue, triageInput);
    if (error) return c.json({ error }, 400);
    const assigneeErr = await validateAssignee(c, [access.project], parsed.data.assigneeId);
    if (assigneeErr) return assigneeErr;
    const tagErr = await validateTagPatch(c, [access.project], parsed.data);
    if (tagErr) return tagErr;
    const patch = await mergeTarget(c, [access.issue], triageInput);
    if (patch instanceof Response) return patch;
    const store = c.get("store");
    let row: IssueRecord | undefined = access.issue;
    if (hasTriageField(patch)) {
      const triage = requireModule(store, "triage");
      const result = await triage.apply([access.issue.id], patch, access.uid).catch(assignmentFailure);
      if (result instanceof InvalidAssigneeError) return c.json({ error: result.message }, 400);
      [row] = result;
      if (!row) return c.json({ error: "Not found" }, 404);
    }
    if (hasTagField(patch) && store.collaboration) {
      if (patch.tagIds !== undefined) {
        await store.collaboration.setIssueTags(row.id, patch.tagIds, access.uid);
      } else {
        await store.collaboration.bulkUpdateIssueTags(
          [row.id],
          { addTagIds: patch.addTagIds, removeTagIds: patch.removeTagIds },
          access.uid,
        );
      }
    }
    const deps = c.get("deps");
    const deliveriesByIssue = deliveriesForIssues(deps.store, [row.id]);
    runInBackground(c, pushStatusEverywhere(deps, access.issue.status, row, undefined, { deliveriesByIssue }));
    runInBackground(
      c,
      notifySlackTriageUpdate(deps, access.issue, row, {
        actorId: access.uid,
        project: access.project,
        deliveriesByIssue,
      }),
    );
    runInBackground(
      c,
      sendIssueStatusEvents(deps, [{ from: access.issue.status, issue: row }], { type: "user", id: access.uid }),
    );
    if (access.issue.status !== "resolved" && row.status === "resolved" && notifyReporter !== false) {
      runInBackground(c, sendResolutionEmail(deps, access.project, row));
    }
    // The reply replaces the report in the list, so it keeps its deliveries.
    const [enriched] = await enrichIssues(deps, [row], {
      deliveriesByIssue: await deliveriesByIssue,
      sentryOrgByIssue: new Map([[row.id, access.project.sentryOrg]]),
      limitedHistory: access.benefits.since !== undefined,
      duplicateTargets: (target) => inHistory(target, access.benefits.since),
      teamIds: [access.project.teamId],
    });
    return c.json(enriched);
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
    const beforeIssues = new Map<string, IssueRecord>();
    const sentryOrgs = new Map<string, string | null>();
    const found: IssueRecord[] = [];
    const { notifyReporter, ...triageInput } = parsed.data.patch;
    const affectedProjects: ProjectRecord[] = [];
    for (const id of unique) {
      const issue = access.issues.get(id);
      if (!issue) return c.json({ error: "Not found" }, 404);
      const error = triageError(issue, triageInput);
      if (error) return c.json({ error, id }, 400);
      before.set(id, issue.status);
      beforeIssues.set(id, issue);
      const project = access.projects.get(issue.projectId);
      sentryOrgs.set(id, project?.sentryOrg ?? null);
      if (project) affectedProjects.push(project);
      found.push(issue);
    }
    const assigneeErr = await validateAssignee(c, affectedProjects, parsed.data.patch.assigneeId);
    if (assigneeErr) return assigneeErr;
    const tagErr = await validateTagPatch(c, affectedProjects, parsed.data.patch);
    if (tagErr) return tagErr;
    const patch = await mergeTarget(c, found, triageInput);
    if (patch instanceof Response) return patch;
    const store = c.get("store");
    const updated = hasTriageField(patch)
      ? await requireModule(store, "triage").apply(unique, patch, access.uid).catch(assignmentFailure)
      : found;
    if (updated instanceof InvalidAssigneeError) return c.json({ error: updated.message }, 400);
    if (hasTagField(patch) && store.collaboration) {
      if (patch.tagIds !== undefined) {
        await store.collaboration.bulkSetIssueTags(unique, patch.tagIds, access.uid);
      } else {
        await store.collaboration.bulkUpdateIssueTags(
          unique,
          { addTagIds: patch.addTagIds, removeTagIds: patch.removeTagIds },
          access.uid,
        );
      }
    }
    const deps = c.get("deps");
    const moves = updated.map((row) => ({ from: before.get(row.id) ?? row.status, issue: row }));
    const deliveriesByIssue = deliveriesForIssues(
      deps.store,
      updated.map((row) => row.id),
    );
    runInBackground(c, pushStatusBatch(deps, moves, { deliveriesByIssue }));
    runInBackground(
      c,
      notifySlackTriageBatch(
        deps,
        updated.map((row) => ({ before: beforeIssues.get(row.id) ?? row, after: row })),
        { actorId: uid, deliveriesByIssue, projects: access.projects },
      ),
    );
    runInBackground(c, sendIssueStatusEvents(deps, moves, { type: "user", id: uid }));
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
      await enrichIssues(deps, updated, {
        deliveriesByIssue: await deliveriesByIssue,
        sentryOrgByIssue: sentryOrgs,
        limitedHistory: affectedProjects.some((p) => getAccessCache(c).teamAccess.get(p.teamId)?.since !== undefined),
        duplicateTargets: (target) => {
          const project = access.projects.get(target.projectId);
          return !!project && inHistory(target, getAccessCache(c).teamAccess.get(project.teamId)?.since);
        },
        teamIds: affectedProjects.map((p) => p.teamId),
      }),
    );
  })
  .get("/:id/activity", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const store = c.get("store");
    const events = await requireModule(store, "triage").listEvents(access.issue.id);
    const adapter = requireModule(store, "auth").adapter();
    const userIds = new Set<string>();
    for (const e of events) {
      if (e.actorId) userIds.add(e.actorId);
      if (e.kind === "assignee") {
        if (e.from) userIds.add(e.from);
        if (e.to) userIds.add(e.to);
      }
    }
    const names = new Map<string, string>();
    for (const userId of userIds) {
      const user = await adapter.getUser?.(userId);
      const name = user?.name ?? user?.email;
      if (name) names.set(userId, name);
    }
    const targetIds = [...new Set(events.flatMap((e) => (e.kind === "duplicate_of" && e.to ? [e.to] : [])))];
    const targetRows = targetIds.length > 0 ? await store.issues.getMany(targetIds) : [];
    const targetTitles = new Map(
      targetRows
        .filter((t) => t.projectId === access.issue.projectId && inHistory(t, access.benefits.since))
        .map((t) => [t.id, issueTitle(t)]),
    );
    return c.json(
      events.map((e) => {
        const serialized = toIssueEvent(e, names, targetTitles);
        if (e.kind === "assignee") {
          return {
            ...serialized,
            ...(e.from && { from: names.get(e.from) ?? e.from }),
            ...(e.to && { to: names.get(e.to) ?? e.to }),
          };
        }
        return serialized;
      }),
    );
  })
  .delete("/:id", async (c) => {
    const access = await issueAccess(c, c.req.param("id"), "admin", { anyAge: true });
    if (access instanceof Response) return access;
    return deleteReports(c, [access.issue]);
  })
  // Bulk permanent deletion of up to 100 issues for team admins and owners.
  .delete("/", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const parsed = bulkDeleteSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const unique = [...new Set(parsed.data.ids)];
    const access = await issuesAccess(c, unique, "admin", { anyAge: true });
    if (access instanceof Response) return access;
    const found: IssueRecord[] = [];
    for (const id of unique) {
      const issue = access.issues.get(id);
      if (!issue) return c.json({ error: "Not found" }, 404);
      found.push(issue);
    }
    return deleteReports(c, found);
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
  return c.json(await toIssue(row, reportLinks(c.get("deps"), access.benefits.since !== undefined)));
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
  const inFlight = deliveries.filter(
    (d) => d.status === "pending" && d.destinationId !== null && asked.has(d.destinationId),
  );
  if (attempted.length === 0 && inFlight.length > 0) {
    return c.json(
      { error: "This report is already being sent. Try again in a moment.", code: "delivery_in_flight" },
      409,
    );
  }
  return c.json(deliveries.map(toDelivery));
});
