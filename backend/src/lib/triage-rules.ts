import type {
  CapturedMetadata,
  IssueKind,
  TriageRuleActions,
  TriageRuleCondition,
  TriageRuleDelivery,
  TriageRulePriority,
} from "@tellfix/shared";

/** Maximum number of enabled triage rules allowed per project. */
export const MAX_ACTIVE_TRIAGE_RULES = 25;

/** Maximum number of IF conditions allowed on a single triage rule. */
export const MAX_CONDITIONS_PER_RULE = 10;

/** Maximum total triage rules (enabled + disabled) allowed per project. */
export const MAX_RULES_PER_PROJECT = 100;

/** Minimal shape of a triage rule required for synchronous evaluation. */
export interface EvaluableTriageRule {
  id: string;
  name: string;
  enabled: boolean;
  position: number;
  conditions: readonly TriageRuleCondition[];
  actions: TriageRuleActions;
  delivery: TriageRuleDelivery;
  stopOnMatch: boolean;
  createdAt?: Date;
}

/** Report fields available at ingest time for synchronous rule evaluation. */
export interface TriageReportInput {
  kind: IssueKind;
  metadata: CapturedMetadata;
}

/** Merged outcome of evaluating all matching enabled triage rules for a report. */
export interface TriageEvaluationResult {
  matchedRuleIds: string[];
  matchedRuleNames: string[];
  assigneeId?: string;
  assigneeRuleName?: string;
  priority?: TriageRulePriority;
  priorityRuleName?: string;
  tagIds: string[];
  tagsRuleName?: string;
  delivery: TriageRuleDelivery;
}

/** Normalize an email domain (strip leading `@` and lowercase). */
function normalizeDomain(value: string): string {
  return value.trim().replace(/^@+/, "").toLowerCase();
}

/** Extract the pathname (+ search/hash) from a URL when valid, else null. */
function urlPathname(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).pathname.toLowerCase();
  } catch {
    return null;
  }
}

/** Evaluate a single structured IF condition synchronously in memory. */
export function matchesCondition(condition: TriageRuleCondition, report: TriageReportInput): boolean {
  switch (condition.field) {
    case "kind": {
      const equal = report.kind === condition.value;
      return condition.operator === "is" ? equal : !equal;
    }
    case "url": {
      const url = (report.metadata.url ?? "").toLowerCase();
      const target = condition.value.trim().toLowerCase();
      if (!target) return false;
      if (condition.operator === "contains") return url.includes(target);
      if (condition.operator === "equals") return url === target;
      // starts_with: match either the full URL prefix or the URL's pathname prefix when target starts with "/"
      if (url.startsWith(target)) return true;
      if (target.startsWith("/")) {
        const pathname = urlPathname(report.metadata.url ?? "");
        if (pathname !== null && pathname.startsWith(target)) return true;
      }
      return false;
    }
    case "platform": {
      // Absent metadata.platform means "web" (packages/shared/src/metadata.ts).
      const platform = report.metadata.platform ?? "web";
      const equal = platform === condition.value;
      return condition.operator === "is" ? equal : !equal;
    }
    case "custom_field": {
      const fields = report.metadata.fields;
      if (!fields || fields.length === 0) return false;
      const wantedLabel = condition.label.trim().toLowerCase();
      const wantedValue = condition.value.trim().toLowerCase();
      if (!wantedLabel || !wantedValue) return false;
      return fields.some((field) => {
        if (field.label.trim().toLowerCase() !== wantedLabel) return false;
        const actual = field.value.trim().toLowerCase();
        return condition.operator === "equals" ? actual === wantedValue : actual.includes(wantedValue);
      });
    }
    case "reporter_email": {
      const email = report.metadata.identity?.email?.trim().toLowerCase();
      if (!email) return false;
      if (condition.operator === "contains") {
        const needle = condition.value.trim().toLowerCase();
        return needle.length > 0 && email.includes(needle);
      }
      const at = email.lastIndexOf("@");
      if (at === -1) return false;
      const emailDomain = email.slice(at + 1);
      const targetDomain = normalizeDomain(condition.value);
      return targetDomain.length > 0 && emailDomain === targetDomain;
    }
    case "console_errors": {
      const hasErrors = (report.metadata.consoleErrors?.length ?? 0) > 0;
      return condition.operator === "present" ? hasErrors : !hasErrors;
    }
  }
}

/** True when a rule is enabled, has at least one condition, and every condition matches. */
export function matchesRule(rule: EvaluableTriageRule, report: TriageReportInput): boolean {
  if (!rule.enabled || rule.conditions.length === 0) return false;
  return rule.conditions.every((condition) => matchesCondition(condition, report));
}

/**
 * Evaluate enabled project triage rules in ascending execution order
 * synchronously in memory (no I/O or network calls).
 *
 * When multiple rules match and `stopOnMatch` is false:
 * - `assigneeId` and `priority`: the last matching rule setting that field wins.
 * - `tagIds`: deduplicated union across matching rules in match order.
 * - `delivery`: the last matching rule with `delivery.mode !== "default"` wins.
 */
export function evaluateTriageRules(
  rules: readonly EvaluableTriageRule[],
  report: TriageReportInput,
): TriageEvaluationResult {
  const ordered = [...rules]
    .filter((r) => r.enabled)
    .sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      const timeDiff = (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0);
      if (timeDiff !== 0) return timeDiff;
      return a.id.localeCompare(b.id);
    });

  const matchedRuleIds: string[] = [];
  const matchedRuleNames: string[] = [];
  let assigneeId: string | undefined;
  let assigneeRuleName: string | undefined;
  let priority: TriageRulePriority | undefined;
  let priorityRuleName: string | undefined;
  const tagIds: string[] = [];
  const seenTags = new Set<string>();
  const tagRuleNames: string[] = [];
  let delivery: TriageRuleDelivery = { mode: "default" };

  for (const rule of ordered) {
    if (!matchesRule(rule, report)) continue;
    matchedRuleIds.push(rule.id);
    matchedRuleNames.push(rule.name);

    if (rule.actions.assigneeId) {
      assigneeId = rule.actions.assigneeId;
      assigneeRuleName = rule.name;
    }
    if (rule.actions.priority) {
      priority = rule.actions.priority;
      priorityRuleName = rule.name;
    }
    if (rule.actions.tagIds && rule.actions.tagIds.length > 0) {
      let added = false;
      for (const tagId of rule.actions.tagIds) {
        if (!seenTags.has(tagId)) {
          seenTags.add(tagId);
          tagIds.push(tagId);
          added = true;
        }
      }
      if (added && !tagRuleNames.includes(rule.name)) {
        tagRuleNames.push(rule.name);
      }
    }
    if (rule.delivery.mode !== "default") {
      delivery = rule.delivery;
    }

    if (rule.stopOnMatch) break;
  }

  return {
    matchedRuleIds,
    matchedRuleNames,
    ...(assigneeId !== undefined && { assigneeId, assigneeRuleName }),
    ...(priority !== undefined && { priority, priorityRuleName }),
    tagIds,
    ...(tagRuleNames.length > 0 && { tagsRuleName: tagRuleNames.join(", ") }),
    delivery,
  };
}

/** True when a rule specifies at least one THEN action or a non-default delivery override. */
export function hasRuleEffect(actions: TriageRuleActions, delivery: TriageRuleDelivery): boolean {
  return (
    Boolean(actions.assigneeId) ||
    Boolean(actions.priority) ||
    (actions.tagIds !== undefined && actions.tagIds.length > 0) ||
    delivery.mode !== "default"
  );
}
