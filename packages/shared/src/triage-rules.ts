import type { IssueKind } from "./feedback.ts";
import type { IssuePriority } from "./issue.ts";
import type { ReportPlatform } from "./metadata.ts";

/** Priorities a triage rule can assign (excludes `"none"`). */
export type TriageRulePriority = Exclude<IssuePriority, "none">;

/** One structured IF condition evaluated synchronously against an incoming report. */
export type TriageRuleCondition =
  | {
      field: "kind";
      operator: "is" | "is_not";
      value: IssueKind;
    }
  | {
      field: "url";
      operator: "contains" | "starts_with" | "equals";
      value: string;
    }
  | {
      field: "platform";
      operator: "is" | "is_not";
      value: ReportPlatform;
    }
  | {
      field: "custom_field";
      label: string;
      operator: "equals" | "contains";
      value: string;
    }
  | {
      field: "reporter_email";
      operator: "domain_is" | "contains";
      value: string;
    }
  | {
      field: "console_errors";
      operator: "present" | "absent";
    };

/** THEN triage mutations applied to a matching report. */
export interface TriageRuleActions {
  /** Team member user ID to assign; omit or null to leave unchanged. */
  assigneeId?: string | null;
  /** Priority to set; omit or null to leave unchanged. */
  priority?: TriageRulePriority | null;
  /** Governed project tag IDs to attach. */
  tagIds?: string[];
}

/** Optional automatic delivery override for a matching report. */
export type TriageRuleDelivery =
  | { mode: "default" }
  | { mode: "suppress" }
  | { mode: "only"; destinationIds: string[] };

/** One ordered per-project triage automation rule. */
export interface TriageRule {
  id: string;
  projectId: string;
  name: string;
  enabled: boolean;
  position: number;
  conditions: TriageRuleCondition[];
  actions: TriageRuleActions;
  delivery: TriageRuleDelivery;
  stopOnMatch: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Request body for `POST /api/projects/:id/triage-rules`. */
export interface CreateTriageRuleInput {
  name: string;
  enabled?: boolean;
  conditions: TriageRuleCondition[];
  actions: TriageRuleActions;
  delivery?: TriageRuleDelivery;
  stopOnMatch?: boolean;
}

/** Request body for `PATCH /api/projects/:id/triage-rules/:ruleId`. */
export interface UpdateTriageRuleInput {
  name?: string;
  enabled?: boolean;
  conditions?: TriageRuleCondition[];
  actions?: TriageRuleActions;
  delivery?: TriageRuleDelivery;
  stopOnMatch?: boolean;
}

/** Request body for `PUT /api/projects/:id/triage-rules/reorder`. */
export interface ReorderTriageRulesInput {
  ruleIds: string[];
}
