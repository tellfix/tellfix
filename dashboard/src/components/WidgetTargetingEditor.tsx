import { useMemo, useState } from "react";
import {
  evaluateWidgetTargeting,
  MAX_TARGETING_EXCLUDE_PATHS,
  MAX_TARGETING_INCLUDE_PATHS,
  MAX_TARGETING_SEGMENTS,
  normalizeWidgetTargeting,
  validateTargetingPathPattern,
} from "@tellfix/core";
import type {
  Project,
  WidgetTargeting,
  WidgetTargetingDevice,
  WidgetTargetingSegmentOperator,
  WidgetTargetingSegmentRule,
} from "@tellfix/shared";
import { CheckCircle2, Monitor, Plus, Smartphone, Tablet, Trash2, X, XCircle } from "lucide-react";

import { api } from "../lib/api";
import { saveLabel, useSaveFeedback } from "../lib/use-save-feedback";
import { savedFields, type ProjectChange } from "../lib/useProject";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Select, type SelectOption } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

const ALL_DEVICES: WidgetTargetingDevice[] = ["desktop", "tablet", "mobile"];

const DEVICE_META: Array<{ id: WidgetTargetingDevice; label: string; Icon: typeof Monitor }> = [
  { id: "desktop", label: "Desktop", Icon: Monitor },
  { id: "tablet", label: "Tablet", Icon: Tablet },
  { id: "mobile", label: "Mobile", Icon: Smartphone },
];

const OPERATOR_LABELS: Record<WidgetTargetingSegmentOperator, string> = {
  equals: "equals",
  not_equals: "does not equal",
  contains: "contains",
};

const OPERATOR_OPTIONS: readonly SelectOption[] = [
  { value: "equals", label: "equals" },
  { value: "not_equals", label: "does not equal" },
  { value: "contains", label: "contains" },
];

interface DraftTargeting {
  includePaths: string[];
  excludePaths: string[];
  devices: WidgetTargetingDevice[];
  segments: Array<{ id: number; field: string; operator: WidgetTargetingSegmentOperator; value: string }>;
}

function toDraft(targeting: WidgetTargeting | null | undefined): DraftTargeting {
  return {
    includePaths: targeting?.includePaths ? [...targeting.includePaths] : [],
    excludePaths: targeting?.excludePaths ? [...targeting.excludePaths] : [],
    devices: targeting?.devices && targeting.devices.length > 0 ? [...targeting.devices] : [...ALL_DEVICES],
    segments: (targeting?.segments ?? []).map((rule, index) => ({
      id: index + 1,
      field: rule.field,
      operator: rule.operator,
      value: rule.value,
    })),
  };
}

function toPayload(draft: DraftTargeting): WidgetTargeting | null {
  const segments: WidgetTargetingSegmentRule[] = draft.segments
    .map((s) => ({ field: s.field.trim(), operator: s.operator, value: s.value.trim() }))
    .filter((s) => s.field.length > 0 && s.value.length > 0);
  return normalizeWidgetTargeting({
    includePaths: draft.includePaths,
    excludePaths: draft.excludePaths,
    devices: draft.devices,
    segments,
  });
}

function sameTargeting(a: WidgetTargeting | null | undefined, b: WidgetTargeting | null | undefined): boolean {
  const normA = normalizeWidgetTargeting(a);
  const normB = normalizeWidgetTargeting(b);
  return JSON.stringify(normA) === JSON.stringify(normB);
}

function formatDevices(devices: WidgetTargetingDevice[]): string {
  if (devices.length === 0 || devices.length === ALL_DEVICES.length) return "All devices";
  return DEVICE_META.filter((d) => devices.includes(d.id))
    .map((d) => d.label)
    .join(", ");
}

function ReadOnlySummary({ targeting }: { targeting: WidgetTargeting | null | undefined }) {
  const active = normalizeWidgetTargeting(targeting);
  if (!active) {
    return (
      <div className="rounded-xl bg-elevated px-4 py-3.5 text-sm text-default">Shown on all pages and devices.</div>
    );
  }

  const includePaths = active.includePaths ?? [];
  const excludePaths = active.excludePaths ?? [];
  const devices = active.devices ?? [];
  const segments = active.segments ?? [];

  return (
    <div className="space-y-2.5 rounded-xl bg-elevated px-4 py-3.5 text-sm text-default">
      {includePaths.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted">Show only on:</span>
          {includePaths.map((p) => (
            <code key={p} className="rounded bg-interactive-hover px-2 py-0.5 text-xs text-emphasis">
              {p}
            </code>
          ))}
        </div>
      )}
      {excludePaths.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted">Hide on:</span>
          {excludePaths.map((p) => (
            <code key={p} className="rounded bg-interactive-hover px-2 py-0.5 text-xs text-emphasis">
              {p}
            </code>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-muted">Devices:</span>
        <span className="text-xs text-emphasis">{formatDevices(devices)}</span>
      </div>
      {segments.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted">User segments:</span>
          {segments.map((rule, idx) => (
            <span
              key={`${rule.field}:${rule.operator}:${rule.value}:${idx}`}
              className="rounded bg-interactive-hover px-2 py-0.5 text-xs text-emphasis"
            >
              {rule.field} {OPERATOR_LABELS[rule.operator]} {rule.value}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function WidgetTargetingEditor({
  project,
  admin,
  onChange,
}: {
  project: Project;
  admin: boolean;
  onChange: (changed: ProjectChange) => void;
}) {
  const [draft, setDraft] = useState<DraftTargeting>(() => toDraft(project.widgetTargeting));
  const [nextSegmentId, setNextSegmentId] = useState(() => (project.widgetTargeting?.segments?.length ?? 0) + 1);
  const [includeInput, setIncludeInput] = useState("");
  const [excludeInput, setExcludeInput] = useState("");
  const [includeError, setIncludeError] = useState<string | null>(null);
  const [excludeError, setExcludeError] = useState<string | null>(null);
  const [segmentError, setSegmentError] = useState<string | null>(null);
  const [testPath, setTestPath] = useState("");
  const [testedPath, setTestedPath] = useState<string | null>(null);
  const feedback = useSaveFeedback();

  const deviceError = draft.devices.length === 0 ? "Select at least one device type." : null;
  const incompleteSegment = draft.segments.some((s) => (s.field.trim() === "") !== (s.value.trim() === ""));
  const hasEmptySegment = draft.segments.some((s) => s.field.trim() === "" || s.value.trim() === "");

  const dirty = useMemo(() => {
    if (draft.devices.length === 0 || hasEmptySegment) return true;
    return !sameTargeting(toPayload(draft), project.widgetTargeting);
  }, [draft, hasEmptySegment, project.widgetTargeting]);

  const testResult = useMemo(() => {
    if (testedPath === null) return null;
    const raw = testedPath.trim() || "/";
    const normalizedPath = raw.startsWith("/") ? raw : `/${raw}`;
    return {
      path: normalizedPath,
      evaluation: evaluateWidgetTargeting(
        {
          includePaths: draft.includePaths,
          excludePaths: draft.excludePaths,
          devices: ALL_DEVICES,
          segments: [],
        },
        { pathname: normalizedPath, device: "desktop" },
      ),
    };
  }, [testedPath, draft.includePaths, draft.excludePaths]);

  if (!admin) {
    return <ReadOnlySummary targeting={project.widgetTargeting} />;
  }

  function addPath(kind: "include" | "exclude") {
    const raw = (kind === "include" ? includeInput : excludeInput).trim();
    const list = kind === "include" ? draft.includePaths : draft.excludePaths;
    const cap = kind === "include" ? MAX_TARGETING_INCLUDE_PATHS : MAX_TARGETING_EXCLUDE_PATHS;
    const setErr = kind === "include" ? setIncludeError : setExcludeError;
    const setVal = kind === "include" ? setIncludeInput : setExcludeInput;

    setErr(null);
    feedback.clear();
    if (!raw) return;

    const validation = validateTargetingPathPattern(raw);
    if (!validation.ok) {
      setErr(validation.error);
      return;
    }
    const pattern = validation.pattern;
    if (list.includes(pattern)) {
      setVal("");
      return;
    }
    if (list.length >= cap) {
      setErr(`You can add up to ${cap} ${kind === "include" ? "included" : "excluded"} paths.`);
      return;
    }

    setDraft((prev) => ({
      ...prev,
      [kind === "include" ? "includePaths" : "excludePaths"]: [...list, pattern],
    }));
    setVal("");
  }

  function removePath(kind: "include" | "exclude", pattern: string) {
    feedback.clear();
    if (kind === "include") setIncludeError(null);
    else setExcludeError(null);
    setDraft((prev) => ({
      ...prev,
      [kind === "include" ? "includePaths" : "excludePaths"]:
        kind === "include"
          ? prev.includePaths.filter((p) => p !== pattern)
          : prev.excludePaths.filter((p) => p !== pattern),
    }));
  }

  function toggleDevice(device: WidgetTargetingDevice) {
    feedback.clear();
    setDraft((prev) => {
      const exists = prev.devices.includes(device);
      const next = exists ? prev.devices.filter((d) => d !== device) : [...prev.devices, device];
      return { ...prev, devices: next };
    });
  }

  function addSegment() {
    feedback.clear();
    setSegmentError(null);
    if (draft.segments.length >= MAX_TARGETING_SEGMENTS) {
      setSegmentError(`You can add up to ${MAX_TARGETING_SEGMENTS} segment rules.`);
      return;
    }
    const id = nextSegmentId;
    setNextSegmentId(id + 1);
    setDraft((prev) => ({
      ...prev,
      segments: [...prev.segments, { id, field: "", operator: "equals", value: "" }],
    }));
  }

  function updateSegment(
    id: number,
    patch: Partial<{ field: string; operator: WidgetTargetingSegmentOperator; value: string }>,
  ) {
    feedback.clear();
    setSegmentError(null);
    setDraft((prev) => ({
      ...prev,
      segments: prev.segments.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    }));
  }

  function removeSegment(id: number) {
    feedback.clear();
    setSegmentError(null);
    setDraft((prev) => ({
      ...prev,
      segments: prev.segments.filter((s) => s.id !== id),
    }));
  }

  async function save() {
    if (feedback.pending || deviceError) return;
    if (hasEmptySegment) {
      setSegmentError("Fill in both the field name and value for every segment rule, or remove empty rows.");
      return;
    }
    const payload = toPayload(draft);
    await feedback.run(async () => {
      const updated = await api.updateProject(project.id, { widgetTargeting: payload });
      onChange(savedFields(updated, { widgetTargeting: payload }));
      setDraft(toDraft(updated.widgetTargeting ?? payload));
    }, "Saved");
  }

  return (
    <div className="space-y-6 rounded-xl bg-elevated px-4 py-4">
      {/* URL paths */}
      <div className="space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-emphasis">URL paths</h3>
          <span className="text-xs text-muted">Supports * and ** wildcards</span>
        </div>

        {/* Show only on paths */}
        <div className="space-y-1.5">
          <label htmlFor="targeting-include-input" className="block text-xs text-muted">
            Show only on paths
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            {draft.includePaths.map((pattern) => (
              <span
                key={pattern}
                className="flex h-8 items-center gap-1.5 rounded-md bg-interactive-hover pl-2.5 pr-1 text-xs font-mono text-default"
              >
                {pattern}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove included path ${pattern}`}
                  disabled={feedback.pending}
                  onClick={() => removePath("include", pattern)}
                  className="rounded-full text-muted hover:bg-interactive-hover hover:text-error"
                >
                  <X className="size-3" />
                </Button>
              </span>
            ))}
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
              <input
                id="targeting-include-input"
                type="text"
                value={includeInput}
                onChange={(e) => {
                  setIncludeInput(e.target.value);
                  setIncludeError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addPath("include");
                  }
                }}
                placeholder="/app/** or /dashboard/*"
                disabled={feedback.pending}
                aria-invalid={includeError ? true : undefined}
                className="h-8 min-w-0 flex-1 rounded-md border border-interactive px-3 font-mono text-xs text-emphasis placeholder:font-sans placeholder:text-muted focus-ring aria-invalid:border-error disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted sm:w-56 sm:flex-none"
              />
              <button
                type="button"
                disabled={feedback.pending || !includeInput.trim()}
                onClick={() => addPath("include")}
                className="flex h-8 items-center gap-1.5 rounded-md border border-default px-3 text-xs text-default focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted disabled:opacity-60"
              >
                <Plus className="size-3.5" /> Add
              </button>
            </div>
          </div>
          {includeError ? (
            <p className="text-xs text-error" role="alert">
              {includeError}
            </p>
          ) : (
            draft.includePaths.length === 0 && <p className="text-xs text-muted">Leave empty to show on all paths.</p>
          )}
        </div>

        {/* Hide on paths */}
        <div className="space-y-1.5">
          <label htmlFor="targeting-exclude-input" className="block text-xs text-muted">
            Hide on paths
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            {draft.excludePaths.map((pattern) => (
              <span
                key={pattern}
                className="flex h-8 items-center gap-1.5 rounded-md bg-interactive-hover pl-2.5 pr-1 text-xs font-mono text-default"
              >
                {pattern}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove excluded path ${pattern}`}
                  disabled={feedback.pending}
                  onClick={() => removePath("exclude", pattern)}
                  className="rounded-full text-muted hover:bg-interactive-hover hover:text-error"
                >
                  <X className="size-3" />
                </Button>
              </span>
            ))}
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
              <input
                id="targeting-exclude-input"
                type="text"
                value={excludeInput}
                onChange={(e) => {
                  setExcludeInput(e.target.value);
                  setExcludeError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addPath("exclude");
                  }
                }}
                placeholder="/pricing or /checkout/**"
                disabled={feedback.pending}
                aria-invalid={excludeError ? true : undefined}
                className="h-8 min-w-0 flex-1 rounded-md border border-interactive px-3 font-mono text-xs text-emphasis placeholder:font-sans placeholder:text-muted focus-ring aria-invalid:border-error disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted sm:w-56 sm:flex-none"
              />
              <button
                type="button"
                disabled={feedback.pending || !excludeInput.trim()}
                onClick={() => addPath("exclude")}
                className="flex h-8 items-center gap-1.5 rounded-md border border-default px-3 text-xs text-default focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted disabled:opacity-60"
              >
                <Plus className="size-3.5" /> Add
              </button>
            </div>
          </div>
          {excludeError && (
            <p className="text-xs text-error" role="alert">
              {excludeError}
            </p>
          )}
        </div>
      </div>

      {/* Devices */}
      <div className="space-y-2.5">
        <h3 className="text-sm font-bold text-emphasis">Devices</h3>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Target devices">
          {DEVICE_META.map(({ id, label, Icon }) => {
            const checked = draft.devices.includes(id);
            return (
              <label
                key={id}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm select-none",
                  checked
                    ? "border-interactive bg-interactive-hover text-emphasis"
                    : "border-default bg-transparent text-muted hover:text-default",
                )}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={feedback.pending}
                  onChange={() => toggleDevice(id)}
                  className="size-3.5 accent-[var(--bg-brand)]"
                />
                <Icon className="size-3.5 text-muted" />
                <span>{label}</span>
              </label>
            );
          })}
        </div>
        {deviceError && (
          <p className="text-xs text-error" role="alert">
            {deviceError}
          </p>
        )}
      </div>

      {/* User segments */}
      <div className="space-y-2.5">
        <div>
          <h3 className="text-sm font-bold text-emphasis">User segments</h3>
          <p className="mt-0.5 text-xs text-muted">
            Match fields passed via <code className="text-default">setFields()</code>. All rules must match.
          </p>
        </div>

        {draft.segments.length > 0 && (
          <div className="space-y-2">
            {draft.segments.map((rule) => (
              <div key={rule.id} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <input
                  type="text"
                  value={rule.field}
                  disabled={feedback.pending}
                  onChange={(e) => updateSegment(rule.id, { field: e.target.value })}
                  placeholder="Field (e.g. plan)"
                  aria-label="Segment field"
                  className="h-8 min-w-0 flex-1 rounded-md border border-interactive px-2.5 text-xs text-emphasis placeholder:text-muted focus-ring disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted"
                />
                <Select
                  value={rule.operator}
                  disabled={feedback.pending}
                  onValueChange={(value) =>
                    updateSegment(rule.id, { operator: value as WidgetTargetingSegmentOperator })
                  }
                  options={OPERATOR_OPTIONS}
                  aria-label="Segment operator"
                  className="h-8 rounded-md border border-interactive bg-elevated px-2.5 text-xs text-emphasis disabled:opacity-60"
                />
                <input
                  type="text"
                  value={rule.value}
                  disabled={feedback.pending}
                  onChange={(e) => updateSegment(rule.id, { value: e.target.value })}
                  placeholder="Value (e.g. pro)"
                  aria-label="Segment value"
                  className="h-8 min-w-0 flex-1 rounded-md border border-interactive px-2.5 text-xs text-emphasis placeholder:text-muted focus-ring disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={feedback.pending}
                  aria-label={`Remove segment rule ${rule.field || rule.id}`}
                  onClick={() => removeSegment(rule.id)}
                  className="text-muted hover:text-error"
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={feedback.pending || draft.segments.length >= MAX_TARGETING_SEGMENTS}
            onClick={addSegment}
            className="flex h-8 items-center gap-1.5 rounded-md border border-default px-3 text-xs text-default focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted disabled:opacity-60"
          >
            <Plus className="size-3.5" /> Add rule
          </button>
          {draft.segments.length > 0 && (
            <span className="text-xs text-muted">
              {draft.segments.length}/{MAX_TARGETING_SEGMENTS}
            </span>
          )}
        </div>

        {(segmentError || incompleteSegment) && (
          <p className="text-xs text-error" role="alert">
            {segmentError ?? "Complete both field and value for each segment rule."}
          </p>
        )}
      </div>

      {/* Test a path */}
      <div className="space-y-2">
        <label htmlFor="targeting-test-path" className="block text-sm font-bold text-emphasis">
          Test a path
        </label>
        <div className="flex items-center gap-2">
          <input
            id="targeting-test-path"
            type="text"
            value={testPath}
            onChange={(e) => setTestPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                setTestedPath(testPath);
              }
            }}
            placeholder="/app/billing"
            className="h-8 min-w-0 flex-1 rounded-md border border-interactive px-3 font-mono text-xs text-emphasis placeholder:font-sans placeholder:text-muted focus-ring sm:max-w-xs"
          />
          <button
            type="button"
            onClick={() => setTestedPath(testPath)}
            className="flex h-8 items-center rounded-md border border-default px-3 text-xs text-default focus-ring hover:bg-interactive-hover hover:text-emphasis"
          >
            Test
          </button>
        </div>

        {testResult && (
          <div
            className={cn(
              "flex items-center gap-2 rounded-lg px-3 py-2 text-xs",
              testResult.evaluation.matched ? "bg-interactive-hover text-emphasis" : "bg-interactive-hover text-muted",
            )}
            role="status"
          >
            {testResult.evaluation.matched ? (
              <CheckCircle2 className="size-3.5 shrink-0 text-emphasis" />
            ) : (
              <XCircle className="size-3.5 shrink-0 text-error" />
            )}
            <span>
              {testResult.evaluation.reason === "excluded_path" && (
                <>
                  <strong className="font-bold text-emphasis">Hidden:</strong>{" "}
                  <code className="text-emphasis">{testResult.path}</code> matches excluded path{" "}
                  <code className="text-emphasis">{testResult.evaluation.matchedPattern}</code>
                </>
              )}
              {testResult.evaluation.reason === "not_included_path" && (
                <>
                  <strong className="font-bold text-emphasis">Hidden:</strong>{" "}
                  <code className="text-emphasis">{testResult.path}</code> does not match any included path
                </>
              )}
              {testResult.evaluation.matched && testResult.evaluation.matchedPattern && (
                <>
                  <strong className="font-bold text-emphasis">Visible:</strong>{" "}
                  <code className="text-emphasis">{testResult.path}</code> matches included path{" "}
                  <code className="text-emphasis">{testResult.evaluation.matchedPattern}</code>
                </>
              )}
              {testResult.evaluation.matched && !testResult.evaluation.matchedPattern && (
                <>
                  <strong className="font-bold text-emphasis">Visible:</strong>{" "}
                  <code className="text-emphasis">{testResult.path}</code> matches all paths
                </>
              )}
            </span>
          </div>
        )}
      </div>

      {/* Save bar */}
      <div className="flex items-center justify-between gap-3 pt-1">
        <p className="text-xs text-muted">Changes apply immediately on the next page load.</p>
        <Button
          type="button"
          variant="secondary"
          disabled={feedback.pending || !dirty || !!deviceError}
          onClick={() => void save()}
        >
          {saveLabel(feedback, "Save changes")}
        </Button>
      </div>

      {feedback.error && <StatusBanner className="text-xs">{feedback.error}</StatusBanner>}
    </div>
  );
}
