import { useEffect, useId, useMemo, useRef, useState, type DragEvent } from "react";
import { ArrowDown, ArrowUp, GripVertical, Pencil, Plus, Trash2, X } from "lucide-react";
import type {
  CreateTriageRuleInput,
  ProjectDestination,
  ProjectTag,
  TeamMember,
  TriageRule,
  TriageRuleCondition,
  TriageRuleDelivery,
  TriageRulePriority,
} from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { DESTINATION_PROVIDERS } from "../lib/destinations";
import { useConfirm } from "./confirm-context";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { LoadError } from "./ui/load-error";
import { Select, type SelectOption } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";
import { Switch } from "./ui/switch";

const MAX_ACTIVE_RULES = 25;
const MAX_CONDITIONS = 10;

const FIELD_OPTIONS: ReadonlyArray<SelectOption> = [
  { value: "kind", label: "Report kind" },
  { value: "url", label: "Page URL" },
  { value: "platform", label: "Platform" },
  { value: "custom_field", label: "Custom field" },
  { value: "reporter_email", label: "Reporter email" },
  { value: "console_errors", label: "Console errors" },
];

const KIND_VALUE_OPTIONS: ReadonlyArray<SelectOption> = [
  { value: "bug", label: "Bug" },
  { value: "feature", label: "Feature" },
];

const PLATFORM_VALUE_OPTIONS: ReadonlyArray<SelectOption> = [
  { value: "web", label: "Web" },
  { value: "ios", label: "iOS" },
  { value: "android", label: "Android" },
];

const PRIORITY_OPTIONS: ReadonlyArray<SelectOption> = [
  { value: "", label: "Keep default" },
  { value: "urgent", label: "Urgent" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];

const DELIVERY_MODE_OPTIONS: ReadonlyArray<SelectOption> = [
  { value: "default", label: "Use project defaults" },
  { value: "suppress", label: "Skip automatic delivery" },
  { value: "only", label: "Send only to selected destinations" },
];

const SELECT_CLASS = "h-9 w-full rounded-lg border border-control bg-background px-3 text-sm text-emphasis";

type ConditionField = TriageRuleCondition["field"];

function operatorOptions(field: ConditionField): ReadonlyArray<SelectOption> {
  switch (field) {
    case "kind":
    case "platform":
      return [
        { value: "is", label: "is" },
        { value: "is_not", label: "is not" },
      ];
    case "url":
      return [
        { value: "contains", label: "contains" },
        { value: "starts_with", label: "starts with" },
        { value: "equals", label: "equals" },
      ];
    case "custom_field":
      return [
        { value: "equals", label: "equals" },
        { value: "contains", label: "contains" },
      ];
    case "reporter_email":
      return [
        { value: "domain_is", label: "domain is" },
        { value: "contains", label: "contains" },
      ];
    case "console_errors":
      return [
        { value: "present", label: "present" },
        { value: "absent", label: "absent" },
      ];
  }
}

function defaultCondition(field: ConditionField = "kind"): TriageRuleCondition {
  switch (field) {
    case "kind":
      return { field: "kind", operator: "is", value: "bug" };
    case "url":
      return { field: "url", operator: "contains", value: "" };
    case "platform":
      return { field: "platform", operator: "is", value: "ios" };
    case "custom_field":
      return { field: "custom_field", label: "", operator: "equals", value: "" };
    case "reporter_email":
      return { field: "reporter_email", operator: "domain_is", value: "" };
    case "console_errors":
      return { field: "console_errors", operator: "present" };
  }
}

function destinationLabel(dest: ProjectDestination): string {
  const providerName = DESTINATION_PROVIDERS.find((p) => p.provider === dest.provider)?.name ?? dest.provider;
  return dest.label ? `${providerName} (${dest.label})` : providerName;
}

function formatCondition(cond: TriageRuleCondition): string {
  switch (cond.field) {
    case "kind":
      return `Kind ${cond.operator === "is" ? "is" : "is not"} ${cond.value === "bug" ? "Bug" : "Feature"}`;
    case "url": {
      const op = cond.operator === "starts_with" ? "starts with" : cond.operator;
      return `URL ${op} "${cond.value}"`;
    }
    case "platform": {
      const val = cond.value === "ios" ? "iOS" : cond.value === "android" ? "Android" : "Web";
      return `Platform ${cond.operator === "is" ? "is" : "is not"} ${val}`;
    }
    case "custom_field":
      return `${cond.label} ${cond.operator} "${cond.value}"`;
    case "reporter_email":
      return `Email ${cond.operator === "domain_is" ? "domain is" : "contains"} "${cond.value}"`;
    case "console_errors":
      return `Console errors ${cond.operator}`;
  }
}

function formatRuleSummary(
  rule: TriageRule,
  members: readonly TeamMember[],
  tags: readonly ProjectTag[],
  destinations: readonly ProjectDestination[],
): string {
  const condText = rule.conditions.map(formatCondition).join(" and ");
  const parts: string[] = [];

  if (rule.actions.priority) {
    const p = rule.actions.priority.charAt(0).toUpperCase() + rule.actions.priority.slice(1);
    parts.push(`Priority ${p}`);
  }
  if (rule.actions.assigneeId) {
    const member = members.find((m) => m.userId === rule.actions.assigneeId);
    parts.push(`Assign to ${member ? (member.name ?? member.email) : "deleted member"}`);
  }
  if (rule.actions.tagIds && rule.actions.tagIds.length > 0) {
    const names = rule.actions.tagIds.map((id) => {
      const tag = tags.find((t) => t.id === id);
      return tag ? `"${tag.name}"` : '"deleted tag"';
    });
    parts.push(`Tag ${names.join(", ")}`);
  }
  if (rule.delivery.mode === "suppress") {
    parts.push("Skip automatic delivery");
  } else if (rule.delivery.mode === "only") {
    const names = rule.delivery.destinationIds.map((id) => {
      const dest = destinations.find((d) => d.id === id);
      return dest ? destinationLabel(dest) : "deleted destination";
    });
    parts.push(`Send to ${names.join(", ")}`);
  }

  return `IF ${condText} -> ${parts.join(", ")}.`;
}

interface RuleDraft {
  name: string;
  conditions: TriageRuleCondition[];
  assigneeId: string;
  priority: "" | TriageRulePriority;
  tagIds: string[];
  deliveryMode: TriageRuleDelivery["mode"];
  destinationIds: string[];
  stopOnMatch: boolean;
}

function emptyDraft(): RuleDraft {
  return {
    name: "",
    conditions: [defaultCondition("kind")],
    assigneeId: "",
    priority: "",
    tagIds: [],
    deliveryMode: "default",
    destinationIds: [],
    stopOnMatch: false,
  };
}

function draftFromRule(rule: TriageRule): RuleDraft {
  return {
    name: rule.name,
    conditions: rule.conditions.length > 0 ? rule.conditions.map((c) => ({ ...c })) : [defaultCondition("kind")],
    assigneeId: rule.actions.assigneeId ?? "",
    priority: rule.actions.priority ?? "",
    tagIds: [...(rule.actions.tagIds ?? [])],
    deliveryMode: rule.delivery.mode,
    destinationIds: rule.delivery.mode === "only" ? [...rule.delivery.destinationIds] : [],
    stopOnMatch: rule.stopOnMatch,
  };
}

function validateDraft(draft: RuleDraft): string | null {
  if (!draft.name.trim()) return "Enter a name for this rule.";
  if (draft.conditions.length === 0) return "Add at least one condition.";
  for (const cond of draft.conditions) {
    if (cond.field === "url" && !cond.value.trim()) return "Enter a Page URL value for each URL condition.";
    if (cond.field === "reporter_email" && !cond.value.trim()) return "Enter an email value for each email condition.";
    if (cond.field === "custom_field" && (!cond.label.trim() || !cond.value.trim())) {
      return "Enter both a field label and value for each custom field condition.";
    }
  }
  const hasAction = Boolean(draft.assigneeId || draft.priority || draft.tagIds.length > 0);
  if (!hasAction && draft.deliveryMode === "default") {
    return "Choose at least one action or a destination override.";
  }
  if (draft.deliveryMode === "only" && draft.destinationIds.length === 0) {
    return "Select at least one destination to send matching reports to.";
  }
  return null;
}

function draftToPayload(draft: RuleDraft): CreateTriageRuleInput {
  const delivery: TriageRuleDelivery =
    draft.deliveryMode === "only"
      ? { mode: "only", destinationIds: draft.destinationIds }
      : { mode: draft.deliveryMode };
  return {
    name: draft.name.trim(),
    conditions: draft.conditions.map((c) => {
      if (c.field === "url") return { ...c, value: c.value.trim() };
      if (c.field === "reporter_email") return { ...c, value: c.value.trim() };
      if (c.field === "custom_field") return { ...c, label: c.label.trim(), value: c.value.trim() };
      return c;
    }),
    actions: {
      assigneeId: draft.assigneeId || null,
      priority: draft.priority || null,
      tagIds: draft.tagIds,
    },
    delivery,
    stopOnMatch: draft.stopOnMatch,
  };
}

export interface TriageRulesSettingsProps {
  projectId: string;
  teamId: string;
  canManage: boolean;
  integrationsEnabled: boolean;
  collaborationEnabled: boolean;
}

export function TriageRulesSettings({
  projectId,
  teamId,
  canManage,
  integrationsEnabled,
  collaborationEnabled,
}: TriageRulesSettingsProps) {
  const confirm = useConfirm();
  const nameInputId = useId();
  const stopCheckboxId = useId();

  const [rules, setRules] = useState<TriageRule[] | null>(null);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [tags, setTags] = useState<ProjectTag[]>([]);
  const [destinations, setDestinations] = useState<ProjectDestination[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  const [editorMode, setEditorMode] = useState<string>("closed");
  const [draft, setDraft] = useState<RuleDraft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const orderQueue = useRef<Promise<void>>(Promise.resolve());
  const orderTurn = useRef(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.listTriageRules(projectId),
      // A list that fails to load must not look like deleted members, tags or
      // destinations: editing a rule drops the ones that are gone.
      api.listMembers(teamId),
      collaborationEnabled ? api.listProjectTags(projectId) : Promise.resolve([]),
      integrationsEnabled ? api.listDestinations(projectId) : Promise.resolve([]),
    ])
      .then(([ruleList, memberList, tagList, destList]) => {
        if (cancelled) return;
        setRules(ruleList);
        setMembers(memberList);
        setTags(tagList);
        setDestinations(destList);
        setLoadError(null);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setLoadError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, teamId, collaborationEnabled, integrationsEnabled, reload]);

  const activeCount = useMemo(() => (rules ?? []).filter((r) => r.enabled).length, [rules]);

  const assigneeOptions = useMemo<SelectOption[]>(
    () => [
      { value: "", label: "Leave unassigned" },
      ...members.map((m) => ({ value: m.userId, label: m.name ?? m.email })),
    ],
    [members],
  );

  const availableTagOptions = useMemo<SelectOption[]>(() => {
    const chosen = new Set(draft.tagIds);
    return tags.filter((t) => !chosen.has(t.id)).map((t) => ({ value: t.id, label: t.name }));
  }, [tags, draft.tagIds]);

  function openNewRule() {
    setError(null);
    setDraft(emptyDraft());
    setEditorMode("new");
  }

  function openEditRule(rule: TriageRule) {
    setError(null);
    // Without the ones deleted since: the API refuses them, and the form has
    // no row for a deleted destination to uncheck.
    const saved = draftFromRule(rule);
    setDraft({
      ...saved,
      assigneeId: members.some((m) => m.userId === saved.assigneeId) ? saved.assigneeId : "",
      tagIds: saved.tagIds.filter((id) => tags.some((t) => t.id === id)),
      destinationIds: saved.destinationIds.filter((id) => destinations.some((d) => d.id === id)),
    });
    setEditorMode(rule.id);
  }

  function closeEditor() {
    setError(null);
    setEditorMode("closed");
  }

  function updateCondition(index: number, next: TriageRuleCondition) {
    setDraft((prev) => ({
      ...prev,
      conditions: prev.conditions.map((c, i) => (i === index ? next : c)),
    }));
  }

  function removeCondition(index: number) {
    setDraft((prev) => ({
      ...prev,
      conditions: prev.conditions.filter((_, i) => i !== index),
    }));
  }

  function addCondition() {
    setDraft((prev) => {
      if (prev.conditions.length >= MAX_CONDITIONS) return prev;
      return { ...prev, conditions: [...prev.conditions, defaultCondition("url")] };
    });
  }

  async function saveDraft(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !canManage) return;
    const validation = validateDraft(draft);
    if (validation) {
      setError(validation);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const payload = draftToPayload(draft);
      if (editorMode === "new") {
        const created = await api.createTriageRule(projectId, payload);
        setRules((prev) => [...(prev ?? []), created]);
      } else if (editorMode !== "closed") {
        const updated = await api.updateTriageRule(projectId, editorMode, payload);
        setRules((prev) => (prev ?? []).map((r) => (r.id === updated.id ? updated : r)));
      }
      setEditorMode("closed");
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled(rule: TriageRule, enabled: boolean) {
    if (!canManage || togglingId) return;
    setTogglingId(rule.id);
    setError(null);
    try {
      const updated = await api.updateTriageRule(projectId, rule.id, { enabled });
      setRules((prev) => (prev ?? []).map((r) => (r.id === updated.id ? updated : r)));
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setTogglingId(null);
    }
  }

  function requestDelete(rule: TriageRule) {
    if (!canManage || busy) return;
    void confirm({
      title: `Delete rule "${rule.name}"?`,
      description: "New reports will no longer be triaged by this rule. Existing reports stay unchanged.",
      confirmLabel: "Delete rule",
      busyLabel: "Deleting…",
      tone: "destructive",
      onConfirm: async () => {
        setError(null);
        await api.deleteTriageRule(projectId, rule.id);
        setRules((prev) => (prev ?? []).filter((r) => r.id !== rule.id));
        if (editorMode === rule.id) setEditorMode("closed");
      },
    });
  }

  // One save at a time, newest order last: two at once could land in either
  // order, and quick clicks on an arrow would keep the older one.
  function commitOrder(nextList: TriageRule[]) {
    if (!canManage || busy) return;
    const turn = ++orderTurn.current;
    setRules(nextList.map((r, i) => ({ ...r, position: i })));
    setError(null);
    orderQueue.current = orderQueue.current.then(async () => {
      if (turn !== orderTurn.current) return;
      try {
        await api.reorderTriageRules(projectId, { ruleIds: nextList.map((r) => r.id) });
      } catch (err) {
        if (turn !== orderTurn.current) return;
        if (!isAuthRedirect(err)) setError((err as Error).message);
        // Back to the order the server has.
        setReload((n) => n + 1);
      }
    });
  }

  function moveRule(index: number, delta: -1 | 1) {
    if (!rules) return;
    const target = index + delta;
    if (target < 0 || target >= rules.length) return;
    const next = [...rules];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    commitOrder(next);
  }

  function onDragStart(ruleId: string, e: DragEvent<HTMLLIElement>) {
    setDraggingId(ruleId);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", ruleId);
  }

  function onDrop(targetId: string, e: DragEvent<HTMLLIElement>) {
    e.preventDefault();
    const sourceId = draggingId ?? e.dataTransfer.getData("text/plain");
    setDraggingId(null);
    if (!rules || !sourceId || sourceId === targetId) return;
    const fromIdx = rules.findIndex((r) => r.id === sourceId);
    const toIdx = rules.findIndex((r) => r.id === targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...rules];
    const [moved] = next.splice(fromIdx, 1);
    if (!moved) return;
    next.splice(toIdx, 0, moved);
    commitOrder(next);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-emphasis">Triage rules</h2>
          <p className="mt-1 text-sm text-muted">
            Rules run in order on every new report before it is sent to destinations.
            {!canManage && " Team admins manage automations."}
            {canManage &&
              activeCount >= MAX_ACTIVE_RULES &&
              ` Limit of ${MAX_ACTIVE_RULES} active rules reached: turn one off to add another.`}
          </p>
        </div>
        {canManage && (
          <Button
            type="button"
            size="sm"
            onClick={openNewRule}
            disabled={editorMode === "new" || activeCount >= MAX_ACTIVE_RULES}
          >
            <Plus className="size-3.5" aria-hidden /> Add rule
          </Button>
        )}
      </div>

      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}

      {canManage && editorMode !== "closed" && (
        <form onSubmit={(e) => void saveDraft(e)} className="rounded-xl bg-elevated p-5 space-y-5">
          <h3 className="text-sm font-bold text-emphasis">{editorMode === "new" ? "New rule" : "Edit rule"}</h3>

          <div className="space-y-1.5">
            <label htmlFor={nameInputId} className="block text-xs font-bold text-default">
              Rule name
            </label>
            <Input
              // The form opens above the list, which may be scrolled away.
              key={editorMode}
              autoFocus
              id={nameInputId}
              value={draft.name}
              onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="Checkout bugs to Payments"
              maxLength={100}
              disabled={busy}
            />
          </div>

          <div className="space-y-2.5">
            <div className="text-xs font-bold text-muted">IF</div>
            <div className="space-y-2">
              {draft.conditions.map((cond, idx) => {
                const ops = operatorOptions(cond.field);
                return (
                  <div key={idx} className="flex flex-wrap items-center gap-2">
                    <div className="min-w-36 flex-1">
                      <Select
                        aria-label={`Condition ${idx + 1} field`}
                        value={cond.field}
                        onValueChange={(nextField) =>
                          updateCondition(idx, defaultCondition(nextField as ConditionField))
                        }
                        options={FIELD_OPTIONS}
                        disabled={busy}
                        className={SELECT_CLASS}
                      />
                    </div>

                    {cond.field === "custom_field" && (
                      <Input
                        aria-label={`Condition ${idx + 1} field label`}
                        value={cond.label}
                        onChange={(e) => updateCondition(idx, { ...cond, label: e.target.value })}
                        placeholder="Field label"
                        maxLength={120}
                        disabled={busy}
                        className="min-w-32 flex-1"
                      />
                    )}

                    <div className="min-w-32 flex-1">
                      <Select
                        aria-label={`Condition ${idx + 1} operator`}
                        value={cond.operator}
                        onValueChange={(nextOp) =>
                          updateCondition(idx, { ...cond, operator: nextOp } as TriageRuleCondition)
                        }
                        options={ops}
                        disabled={busy}
                        className={SELECT_CLASS}
                      />
                    </div>

                    {cond.field === "kind" && (
                      <div className="min-w-36 flex-1">
                        <Select
                          aria-label={`Condition ${idx + 1} value`}
                          value={cond.value}
                          onValueChange={(nextVal) =>
                            updateCondition(idx, { ...cond, value: nextVal as "bug" | "feature" })
                          }
                          options={KIND_VALUE_OPTIONS}
                          disabled={busy}
                          className={SELECT_CLASS}
                        />
                      </div>
                    )}

                    {cond.field === "platform" && (
                      <div className="min-w-36 flex-1">
                        <Select
                          aria-label={`Condition ${idx + 1} value`}
                          value={cond.value}
                          onValueChange={(nextVal) =>
                            updateCondition(idx, { ...cond, value: nextVal as "web" | "ios" | "android" })
                          }
                          options={PLATFORM_VALUE_OPTIONS}
                          disabled={busy}
                          className={SELECT_CLASS}
                        />
                      </div>
                    )}

                    {(cond.field === "url" || cond.field === "custom_field" || cond.field === "reporter_email") && (
                      <Input
                        aria-label={`Condition ${idx + 1} value`}
                        value={cond.value}
                        onChange={(e) => updateCondition(idx, { ...cond, value: e.target.value })}
                        placeholder={
                          cond.field === "url"
                            ? "/checkout"
                            : cond.field === "reporter_email"
                              ? "acme.com"
                              : "Enterprise"
                        }
                        maxLength={cond.field === "url" ? 500 : 255}
                        disabled={busy}
                        className="min-w-40 flex-1"
                      />
                    )}

                    {draft.conditions.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Remove condition ${idx + 1}`}
                        disabled={busy}
                        onClick={() => removeCondition(idx)}
                      >
                        <X className="size-3.5" aria-hidden />
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>

            {draft.conditions.length < MAX_CONDITIONS ? (
              <Button type="button" variant="ghost" size="sm" onClick={addCondition} disabled={busy}>
                <Plus className="size-3.5" aria-hidden /> Add condition
              </Button>
            ) : (
              <p className="text-xs text-muted">Maximum of {MAX_CONDITIONS} conditions per rule.</p>
            )}
          </div>

          <div className="space-y-3 pt-1">
            <div className="text-xs font-bold text-muted">THEN</div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <span className="block text-xs font-bold text-default">Assign to</span>
                <Select
                  aria-label="Assign to"
                  value={draft.assigneeId}
                  onValueChange={(assigneeId) => setDraft((prev) => ({ ...prev, assigneeId }))}
                  options={assigneeOptions}
                  disabled={busy}
                  className={SELECT_CLASS}
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-bold text-default">Priority</span>
                <Select
                  aria-label="Priority"
                  value={draft.priority}
                  onValueChange={(priority) =>
                    setDraft((prev) => ({ ...prev, priority: priority as "" | TriageRulePriority }))
                  }
                  options={PRIORITY_OPTIONS}
                  disabled={busy}
                  className={SELECT_CLASS}
                />
              </div>

              {collaborationEnabled && (
                <div className="space-y-1.5">
                  <span className="block text-xs font-bold text-default">Add tag</span>
                  {tags.length === 0 ? (
                    <div className="rounded-lg bg-background px-3 py-2 text-xs text-muted">
                      No project tags yet. Add tags in General settings.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {availableTagOptions.length > 0 && (
                        <Select
                          aria-label="Add tag"
                          value=""
                          onValueChange={(tagId) => {
                            if (!tagId) return;
                            setDraft((prev) => ({
                              ...prev,
                              tagIds: prev.tagIds.includes(tagId) ? prev.tagIds : [...prev.tagIds, tagId],
                            }));
                          }}
                          options={availableTagOptions}
                          placeholder={draft.tagIds.length > 0 ? "Add another tag" : "Select a tag"}
                          disabled={busy}
                          className={SELECT_CLASS}
                        />
                      )}
                      {draft.tagIds.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {draft.tagIds.map((tagId) => {
                            const tag = tags.find((t) => t.id === tagId);
                            const label = tag?.name ?? "Deleted tag";
                            return (
                              <span
                                key={tagId}
                                className="inline-flex items-center gap-1 rounded-md bg-background px-2 py-1 text-xs text-emphasis"
                              >
                                <span>{label}</span>
                                <button
                                  type="button"
                                  aria-label={`Remove tag ${label}`}
                                  className="rounded text-muted hover:text-emphasis focus-ring"
                                  disabled={busy}
                                  onClick={() =>
                                    setDraft((prev) => ({
                                      ...prev,
                                      tagIds: prev.tagIds.filter((id) => id !== tagId),
                                    }))
                                  }
                                >
                                  <X className="size-3" aria-hidden />
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {integrationsEnabled && (
                <div className="space-y-1.5">
                  <span className="block text-xs font-bold text-default">Destinations</span>
                  <Select
                    aria-label="Destinations"
                    value={draft.deliveryMode}
                    onValueChange={(mode) => {
                      const nextMode = mode as TriageRuleDelivery["mode"];
                      setDraft((prev) => ({
                        ...prev,
                        deliveryMode: nextMode,
                        destinationIds:
                          nextMode === "only" && prev.destinationIds.length === 0 && destinations[0]
                            ? [destinations[0].id]
                            : prev.destinationIds,
                      }));
                    }}
                    options={DELIVERY_MODE_OPTIONS}
                    disabled={busy}
                    className={SELECT_CLASS}
                  />
                  {draft.deliveryMode === "only" && (
                    <div className="space-y-1.5 rounded-lg bg-background p-2.5">
                      {destinations.length === 0 ? (
                        <p className="text-xs text-muted">No destinations configured in Destinations settings.</p>
                      ) : (
                        destinations.map((dest) => {
                          const checked = draft.destinationIds.includes(dest.id);
                          return (
                            <label key={dest.id} className="flex items-center gap-2 text-xs text-default">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={busy}
                                onChange={(e) => {
                                  const isChecked = e.target.checked;
                                  setDraft((prev) => ({
                                    ...prev,
                                    destinationIds: isChecked
                                      ? [...prev.destinationIds, dest.id]
                                      : prev.destinationIds.filter((id) => id !== dest.id),
                                  }));
                                }}
                              />
                              <span className="truncate" title={destinationLabel(dest)}>
                                {destinationLabel(dest)}
                              </span>
                            </label>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <label htmlFor={stopCheckboxId} className="flex items-center gap-2 text-sm text-default">
              <input
                id={stopCheckboxId}
                type="checkbox"
                checked={draft.stopOnMatch}
                disabled={busy}
                onChange={(e) => setDraft((prev) => ({ ...prev, stopOnMatch: e.target.checked }))}
              />
              <span>Stop running later rules after this matches</span>
            </label>

            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={closeEditor} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={busy}>
                {busy ? "Saving…" : "Save rule"}
              </Button>
            </div>
          </div>
        </form>
      )}

      {rules === null ? (
        loadError ? (
          <LoadError
            variant="inline"
            compact
            message={loadError}
            onRetry={() => {
              setLoadError(null);
              setReload((n) => n + 1);
            }}
          />
        ) : (
          <div className="rounded-xl bg-elevated px-4 py-3.5 text-xs text-muted">Loading triage rules…</div>
        )
      ) : rules.length === 0 ? (
        editorMode === "closed" && (
          <div className="rounded-xl bg-elevated px-4 py-6 text-center space-y-2">
            <p className="text-sm font-bold text-emphasis">No triage rules yet</p>
            <p className="text-xs text-muted">
              {canManage
                ? "Add a rule to automatically assign owners, set priority, apply tags, or route destinations on incoming reports."
                : "No triage rules are configured for this project yet. A team admin can add them."}
            </p>
          </div>
        )
      ) : (
        <ol className="space-y-2.5" aria-label="Triage rules">
          {rules.map((rule, idx) => (
            <li
              key={rule.id}
              draggable={canManage && !busy}
              onDragStart={(e) => onDragStart(rule.id, e)}
              onDragOver={(e) => {
                if (canManage) e.preventDefault();
              }}
              onDrop={(e) => onDrop(rule.id, e)}
              onDragEnd={() => setDraggingId(null)}
              className="flex items-center justify-between gap-3 rounded-xl bg-elevated px-4 py-3.5"
            >
              <div className="flex min-w-0 items-start gap-3">
                {canManage && (
                  <span className="mt-1 shrink-0 cursor-grab text-muted" aria-hidden>
                    <GripVertical className="size-4" />
                  </span>
                )}
                <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-background text-xs font-bold text-muted">
                  {idx + 1}
                </span>
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-bold text-emphasis" title={rule.name}>
                      {rule.name}
                    </span>
                    {rule.stopOnMatch && <span className="text-xs text-muted">Stops after match</span>}
                  </div>
                  <p className="text-xs text-muted">{formatRuleSummary(rule, members, tags, destinations)}</p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Switch
                  checked={rule.enabled}
                  disabled={!canManage}
                  busy={togglingId === rule.id}
                  aria-label={`Enable ${rule.name}`}
                  onCheckedChange={(checked) => void toggleEnabled(rule, checked)}
                />
                {canManage && rules.length > 1 && (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move ${rule.name} up`}
                      disabled={idx === 0 || busy}
                      onClick={() => moveRule(idx, -1)}
                    >
                      <ArrowUp className="size-3.5" aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move ${rule.name} down`}
                      disabled={idx === rules.length - 1 || busy}
                      onClick={() => moveRule(idx, 1)}
                    >
                      <ArrowDown className="size-3.5" aria-hidden />
                    </Button>
                  </>
                )}
                {canManage && (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Edit ${rule.name}`}
                      disabled={busy}
                      onClick={() => openEditRule(rule)}
                    >
                      <Pencil className="size-3.5" aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Delete ${rule.name}`}
                      className="text-error hover:text-error"
                      disabled={busy}
                      onClick={() => requestDelete(rule)}
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
