import type { TriageRuleActions, TriageRuleDelivery } from "@tellfix/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";

import { projectAccess } from "../lib/access.ts";
import { toTriageRule } from "../lib/serialize.ts";
import {
  hasRuleEffect,
  MAX_ACTIVE_TRIAGE_RULES,
  MAX_CONDITIONS_PER_RULE,
  MAX_RULES_PER_PROJECT,
} from "../lib/triage-rules.ts";
import { requireModule } from "../store/modules.ts";
import type { ProjectRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

const conditionSchema = z.discriminatedUnion("field", [
  z.object({
    field: z.literal("kind"),
    operator: z.enum(["is", "is_not"]),
    value: z.enum(["bug", "feature"]),
  }),
  z.object({
    field: z.literal("url"),
    operator: z.enum(["contains", "starts_with", "equals"]),
    value: z.string().trim().min(1).max(500),
  }),
  z.object({
    field: z.literal("platform"),
    operator: z.enum(["is", "is_not"]),
    value: z.enum(["web", "ios", "android"]),
  }),
  z.object({
    field: z.literal("custom_field"),
    label: z.string().trim().min(1).max(120),
    operator: z.enum(["equals", "contains"]),
    value: z.string().trim().min(1).max(300),
  }),
  z.object({
    field: z.literal("reporter_email"),
    operator: z.enum(["domain_is", "contains"]),
    value: z.string().trim().min(1).max(255),
  }),
  z.object({
    field: z.literal("console_errors"),
    operator: z.enum(["present", "absent"]),
  }),
]);

const actionsSchema = z.object({
  assigneeId: z.string().min(1).nullable().optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).nullable().optional(),
  tagIds: z
    .array(z.string().min(1))
    .max(50)
    .transform((ids) => [...new Set(ids)])
    .optional(),
});

const deliverySchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("default") }),
  z.object({ mode: z.literal("suppress") }),
  z.object({
    mode: z.literal("only"),
    destinationIds: z
      .array(z.string().min(1))
      .min(1, "Select at least one destination")
      .max(50)
      .transform((ids) => [...new Set(ids)]),
  }),
]);

const createRuleSchema = z.object({
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean().optional().default(true),
  conditions: z.array(conditionSchema).min(1).max(MAX_CONDITIONS_PER_RULE),
  actions: actionsSchema,
  delivery: deliverySchema.optional().default({ mode: "default" }),
  stopOnMatch: z.boolean().optional().default(false),
});

const updateRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    enabled: z.boolean().optional(),
    conditions: z.array(conditionSchema).min(1).max(MAX_CONDITIONS_PER_RULE).optional(),
    actions: actionsSchema.optional(),
    delivery: deliverySchema.optional(),
    stopOnMatch: z.boolean().optional(),
  })
  .refine(
    (b) =>
      b.name !== undefined ||
      b.enabled !== undefined ||
      b.conditions !== undefined ||
      b.actions !== undefined ||
      b.delivery !== undefined ||
      b.stopOnMatch !== undefined,
    { message: "nothing to update" },
  );

const reorderSchema = z.object({
  ruleIds: z.array(z.string().min(1)).max(MAX_RULES_PER_PROJECT),
});

function normalizeActions(actions: TriageRuleActions): TriageRuleActions {
  const out: TriageRuleActions = {};
  if (actions.assigneeId) out.assigneeId = actions.assigneeId;
  if (actions.priority) out.priority = actions.priority;
  if (actions.tagIds && actions.tagIds.length > 0) out.tagIds = [...new Set(actions.tagIds)];
  return out;
}

/** Validates assigneeId, tagIds, and destinationIds referenced by a rule on save. */
async function validateRuleTargets(
  c: Context<AppEnv>,
  project: ProjectRecord,
  actions: TriageRuleActions,
  delivery: TriageRuleDelivery,
): Promise<Response | null> {
  const store = c.get("store");

  if (actions.assigneeId) {
    if (store.teams) {
      const member = await store.teams.membership(project.teamId, actions.assigneeId);
      if (!member) {
        return c.json({ error: "Assignee must be a member of the project's team" }, 400);
      }
    } else if (store.auth) {
      const user = await store.auth.adapter().getUser?.(actions.assigneeId);
      if (!user) return c.json({ error: "Assignee not found" }, 400);
    }
  }

  if (actions.tagIds && actions.tagIds.length > 0) {
    if (!store.collaboration) {
      return c.json({ error: "Tags are not available on this deployment" }, 400);
    }
    const projectTags = await store.collaboration.listTags(project.id);
    const validTags = new Set(projectTags.map((t) => t.id));
    for (const tagId of actions.tagIds) {
      if (!validTags.has(tagId)) {
        return c.json({ error: "Tag does not belong to this project" }, 400);
      }
    }
  }

  if (delivery.mode === "only") {
    if (!store.integrations) {
      return c.json({ error: "Destinations are not available on this deployment" }, 400);
    }
    const destinations = await store.integrations.listDestinations(project.id);
    const validDestinations = new Set(destinations.map((d) => d.id));
    for (const destId of delivery.destinationIds) {
      if (!validDestinations.has(destId)) {
        return c.json({ error: "Destination does not belong to this project" }, 400);
      }
    }
  }

  return null;
}

/** Ordered per-project triage automation rules: mounted under `/api/projects`. */
export const triageRulesRoute = new Hono<AppEnv>()
  .get("/:id/triage-rules", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const triage = requireModule(c.get("store"), "triage");
    const rows = await triage.listRules(access.project.id);
    return c.json(rows.map(toTriageRule));
  })
  .post("/:id/triage-rules", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const parsed = createRuleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    }
    const actions = normalizeActions(parsed.data.actions);
    const delivery = parsed.data.delivery;
    if (!hasRuleEffect(actions, delivery)) {
      return c.json({ error: "Choose at least one triage action or delivery override" }, 400);
    }
    const triage = requireModule(c.get("store"), "triage");
    const existing = await triage.listRules(access.project.id);
    if (existing.length >= MAX_RULES_PER_PROJECT) {
      return c.json({ error: `A project can have at most ${MAX_RULES_PER_PROJECT} triage rules` }, 400);
    }
    const activeCount = existing.filter((r) => r.enabled).length;
    if (parsed.data.enabled && activeCount >= MAX_ACTIVE_TRIAGE_RULES) {
      return c.json({ error: `A project can have at most ${MAX_ACTIVE_TRIAGE_RULES} active triage rules` }, 400);
    }
    const invalid = await validateRuleTargets(c, access.project, actions, delivery);
    if (invalid) return invalid;

    const created = await triage.createRule({
      projectId: access.project.id,
      name: parsed.data.name,
      enabled: parsed.data.enabled,
      conditions: parsed.data.conditions,
      actions,
      delivery,
      stopOnMatch: parsed.data.stopOnMatch,
    });
    return c.json(toTriageRule(created), 201);
  })
  .put("/:id/triage-rules/reorder", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const parsed = reorderSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    }
    const triage = requireModule(c.get("store"), "triage");
    const existing = await triage.listRules(access.project.id);
    const expectedIds = new Set(existing.map((r) => r.id));
    const uniqueIncoming = new Set(parsed.data.ruleIds);
    if (
      parsed.data.ruleIds.length !== existing.length ||
      uniqueIncoming.size !== existing.length ||
      parsed.data.ruleIds.some((id) => !expectedIds.has(id))
    ) {
      return c.json({ error: "ruleIds must list every triage rule in this project exactly once" }, 400);
    }
    const reordered = await triage.reorderRules(access.project.id, parsed.data.ruleIds);
    return c.json(reordered.map(toTriageRule));
  })
  .patch("/:id/triage-rules/:ruleId", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const parsed = updateRuleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    }
    const triage = requireModule(c.get("store"), "triage");
    const current = await triage.getRule(access.project.id, c.req.param("ruleId"));
    if (!current) return c.json({ error: "Triage rule not found" }, 404);

    const nextActions = parsed.data.actions !== undefined ? normalizeActions(parsed.data.actions) : current.actions;
    const nextDelivery = parsed.data.delivery ?? current.delivery;
    if (!hasRuleEffect(nextActions, nextDelivery)) {
      return c.json({ error: "Choose at least one triage action or delivery override" }, 400);
    }
    if (parsed.data.enabled === true && !current.enabled) {
      const existing = await triage.listRules(access.project.id);
      const activeCount = existing.filter((r) => r.enabled).length;
      if (activeCount >= MAX_ACTIVE_TRIAGE_RULES) {
        return c.json({ error: `A project can have at most ${MAX_ACTIVE_TRIAGE_RULES} active triage rules` }, 400);
      }
    }
    if (parsed.data.actions !== undefined || parsed.data.delivery !== undefined) {
      const invalid = await validateRuleTargets(c, access.project, nextActions, nextDelivery);
      if (invalid) return invalid;
    }

    const updated = await triage.updateRule(access.project.id, current.id, {
      ...(parsed.data.name !== undefined && { name: parsed.data.name }),
      ...(parsed.data.enabled !== undefined && { enabled: parsed.data.enabled }),
      ...(parsed.data.conditions !== undefined && { conditions: parsed.data.conditions }),
      ...(parsed.data.actions !== undefined && { actions: nextActions }),
      ...(parsed.data.delivery !== undefined && { delivery: nextDelivery }),
      ...(parsed.data.stopOnMatch !== undefined && { stopOnMatch: parsed.data.stopOnMatch }),
    });
    if (!updated) return c.json({ error: "Triage rule not found" }, 404);
    return c.json(toTriageRule(updated));
  })
  .delete("/:id/triage-rules/:ruleId", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const triage = requireModule(c.get("store"), "triage");
    const deleted = await triage.deleteRule(access.project.id, c.req.param("ruleId"));
    if (!deleted) return c.json({ error: "Triage rule not found" }, 404);
    return c.json({ ok: true });
  });
