import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, GripVertical, Pencil, Plus, Trash2, X } from "lucide-react";
import type { Project, WidgetFormField, WidgetFormFieldScope, WidgetFormFieldType } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { savedFields, type ProjectChange } from "../lib/useProject";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select, type SelectOption } from "./ui/select";

const TYPE_OPTIONS: readonly SelectOption[] = [
  { value: "select", label: "Dropdown" },
  { value: "text", label: "Short text" },
  { value: "textarea", label: "Long text" },
  { value: "checkbox", label: "Checkbox" },
];

const SCOPE_OPTIONS: readonly SelectOption[] = [
  { value: "both", label: "Both" },
  { value: "bug", label: "Bugs" },
  { value: "feature", label: "Features" },
];

const MAX_FIELDS = 10;
const MAX_LABEL_LENGTH = 60;
const MAX_PLACEHOLDER_LENGTH = 120;
const MAX_OPTIONS = 20;
const MAX_OPTION_LENGTH = 100;
// room for a whole pasted list, commas included
const MAX_OPTION_INPUT = MAX_OPTIONS * (MAX_OPTION_LENGTH + 2);

const TYPE_LABELS: Record<WidgetFormFieldType, string> = {
  select: "Dropdown",
  text: "Short text",
  textarea: "Long text",
  checkbox: "Checkbox",
};

const SCOPE_LABELS: Record<WidgetFormFieldScope, string> = {
  bug: "Bugs",
  feature: "Features",
  both: "Both",
};

function createFieldId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `fld_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `fld_${Math.random().toString(36).slice(2, 10)}`;
}

function formatTypeBadge(field: WidgetFormField): string {
  if (field.type !== "select") return TYPE_LABELS[field.type];
  const opts = field.options ?? [];
  if (opts.length === 0) return "Dropdown";
  const preview = opts.slice(0, 4).join(", ");
  return opts.length > 4 ? `Dropdown (${preview}, …)` : `Dropdown (${preview})`;
}

function normalizeFields(fields: WidgetFormField[]): WidgetFormField[] {
  return fields.map((field) => {
    const label = field.label.trim();
    const placeholder =
      field.type === "text" || field.type === "textarea" ? field.placeholder?.trim() || undefined : undefined;
    const options =
      field.type === "select"
        ? [...new Set((field.options ?? []).map((o) => o.trim()).filter(Boolean))].slice(0, MAX_OPTIONS)
        : undefined;
    return {
      id: field.id,
      label,
      type: field.type,
      ...(placeholder !== undefined && { placeholder }),
      ...(options !== undefined && { options }),
      required: field.required,
      appliesTo: field.appliesTo,
    };
  });
}

/** Two fields a reporter would see on the same form under the same label. */
function sameLabelOnOneForm(a: WidgetFormField, b: WidgetFormField): boolean {
  const shareForm = a.appliesTo === "both" || b.appliesTo === "both" || a.appliesTo === b.appliesTo;
  return shareForm && a.label.trim().toLowerCase() === b.label.trim().toLowerCase();
}

/** `options` with what is typed in the "Add option" box, one or a comma-separated list. */
function withTypedOptions(options: string[], typed: string): string[] {
  const added = typed.split(",").map((option) => option.trim().slice(0, MAX_OPTION_LENGTH));
  return [...new Set([...options, ...added.filter(Boolean)])].slice(0, MAX_OPTIONS);
}

function validateFields(fields: WidgetFormField[]): string | null {
  if (fields.length > MAX_FIELDS) return `You can configure up to ${MAX_FIELDS} custom fields.`;
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (!f) continue;
    if (!f.label.trim()) return `Field ${i + 1} needs a label.`;
    if (f.type === "select" && (!f.options || f.options.length === 0)) {
      return `"${f.label.trim()}" needs at least one dropdown option.`;
    }
    if (fields.slice(0, i).some((other) => sameLabelOnOneForm(other, f))) {
      return `Two fields are called "${f.label.trim()}". Give each its own label.`;
    }
  }
  return null;
}

/** Project Settings builder for configuring custom widget form fields. */
export function WidgetFormFieldsEditor({
  project,
  admin,
  onChange,
}: {
  project: Project;
  admin: boolean;
  onChange: (changed: ProjectChange) => void;
}) {
  const configured = project.widgetFormFields ?? [];
  const [fields, setFields] = useState<WidgetFormField[]>(() => configured);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [optionDraft, setOptionDraft] = useState("");
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The id of the control to focus once the change that removes or moves the
  // focused one is on screen.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  });

  const draft = withPendingOption(fields);
  const normalizedDraft = normalizeFields(draft);
  const normalizedSaved = normalizeFields(configured);
  const dirty = JSON.stringify(normalizedDraft) !== JSON.stringify(normalizedSaved);
  const atLimit = fields.length >= MAX_FIELDS;

  /** `list` with an option that was typed but not added yet put in its field. */
  function withPendingOption(list: WidgetFormField[]): WidgetFormField[] {
    if (!optionDraft.trim()) return list;
    return list.map((f) =>
      f.id === editingId && f.type === "select" ? { ...f, options: withTypedOptions(f.options ?? [], optionDraft) } : f,
    );
  }

  /** Open one field's settings, or none, keeping an option typed in the last. */
  function edit(id: string | null) {
    setFields(withPendingOption);
    setOptionDraft("");
    setEditingId(id);
  }

  function updateField(id: string, patch: Partial<WidgetFormField>) {
    if (saving) return;
    setFields((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
    setError(null);
    setSavedNotice(false);
  }

  function addField() {
    if (atLimit || saving) return;
    const id = createFieldId();
    const next: WidgetFormField = {
      id,
      label: "",
      type: "text",
      required: false,
      appliesTo: "both",
    };
    edit(id);
    setFields((prev) => [...prev, next]);
    focusNext.current = `field-label-${id}`;
    setError(null);
    setSavedNotice(false);
  }

  function removeField(id: string) {
    if (saving) return;
    const index = fields.findIndex((f) => f.id === id);
    const neighbour = fields[index + 1] ?? fields[index - 1];
    focusNext.current = neighbour ? `field-edit-${neighbour.id}` : "field-add";
    setFields((prev) => prev.filter((f) => f.id !== id));
    if (editingId === id) setEditingId(null);
    setError(null);
    setSavedNotice(false);
  }

  function moveField(from: number, to: number) {
    if (saving || to < 0 || to >= fields.length || from === to) return;
    setFields((prev) => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      if (!moved) return prev;
      next.splice(to, 0, moved);
      return next;
    });
    setError(null);
    setSavedNotice(false);
  }

  function addOptionToField(field: WidgetFormField) {
    if (saving || !optionDraft.trim() || (field.options ?? []).length >= MAX_OPTIONS) return;
    updateField(field.id, { options: withTypedOptions(field.options ?? [], optionDraft) });
    focusNext.current = `field-option-input-${field.id}`;
    setOptionDraft("");
  }

  function removeOptionFromField(field: WidgetFormField, option: string) {
    if (saving) return;
    updateField(field.id, { options: (field.options ?? []).filter((o) => o !== option) });
    focusNext.current = `field-option-input-${field.id}`;
  }

  async function save() {
    if (saving || !dirty) return;
    const normalized = normalizedDraft;
    const problem = validateFields(normalized);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    try {
      const updated = await api.updateProject(project.id, { widgetFormFields: normalized });
      const persisted = updated.widgetFormFields ?? normalized;
      setFields(persisted);
      setOptionDraft("");
      setEditingId(null);
      setSavedNotice(true);
      onChange(savedFields(updated, { widgetFormFields: normalized }));
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (!admin) {
    return (
      <div className="rounded-xl bg-elevated p-5">
        {configured.length === 0 ? (
          <p className="text-sm text-muted">No custom fields configured.</p>
        ) : (
          <ul className="space-y-2">
            {configured.map((field) => (
              <li
                key={field.id}
                className="flex items-center justify-between gap-3 rounded-lg bg-background px-3.5 py-2.5"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="min-w-0 break-words text-sm font-bold text-emphasis">{field.label}</span>
                  <span className="rounded-md bg-elevated px-2 py-0.5 text-xs text-muted">
                    {formatTypeBadge(field)}
                  </span>
                  <span className="rounded-md bg-elevated px-2 py-0.5 text-xs text-muted">
                    {SCOPE_LABELS[field.appliesTo]}
                  </span>
                </div>
                <span className={`shrink-0 text-xs ${field.required ? "font-bold text-emphasis" : "text-muted"}`}>
                  {field.required ? "Required" : "Optional"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4 rounded-xl bg-elevated p-5">
      {fields.length === 0 ? (
        <p className="text-sm text-muted">
          No custom fields yet. Add fields to collect structured triage details like Priority, Category, or consent.
        </p>
      ) : (
        <ul className="space-y-2">
          {fields.map((field, index) => {
            const isEditing = editingId === field.id;
            return (
              <li
                key={field.id}
                draggable={!isEditing}
                onDragStart={() => setDragIndex(index)}
                onDragOver={(e) => {
                  if (dragIndex !== null && dragIndex !== index) e.preventDefault();
                }}
                onDrop={() => {
                  if (dragIndex !== null && dragIndex !== index) moveField(dragIndex, index);
                  setDragIndex(null);
                }}
                onDragEnd={() => setDragIndex(null)}
                className={`overflow-hidden rounded-lg bg-background ${dragIndex === index ? "opacity-60" : ""}`}
              >
                <div className="flex items-center justify-between gap-3 px-3.5 py-3 hover:bg-interactive-hover/40">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span aria-hidden="true" className="cursor-grab text-muted/70" title="Drag to reorder">
                      <GripVertical className="h-4 w-4 shrink-0" />
                    </span>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span
                        className="truncate text-sm font-bold text-emphasis"
                        title={field.label.trim() || undefined}
                      >
                        {field.label.trim() || "Untitled field"}
                      </span>
                      <span className="rounded-md bg-elevated px-2 py-0.5 text-xs text-muted">
                        {formatTypeBadge(field)}
                      </span>
                      <span className="rounded-md bg-elevated px-2 py-0.5 text-xs text-muted">
                        {SCOPE_LABELS[field.appliesTo]}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5">
                    <span className={`text-xs ${field.required ? "font-bold text-emphasis" : "text-muted"}`}>
                      {field.required ? "Required" : "Optional"}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={field.required}
                      aria-label={`Require ${field.label.trim() || `field ${index + 1}`}`}
                      aria-disabled={saving}
                      onClick={() => updateField(field.id, { required: !field.required })}
                      className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 focus-ring aria-disabled:opacity-50 ${
                        field.required ? "justify-end bg-brand" : "justify-start bg-interactive-hover"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`block h-4 w-4 rounded-full ${field.required ? "bg-background" : "bg-elevated"}`}
                      />
                    </button>

                    <div className="ml-1 flex items-center gap-0.5">
                      {fields.length > 1 && (
                        <>
                          <button
                            type="button"
                            aria-label={`Move ${field.label.trim() || `field ${index + 1}`} up`}
                            aria-disabled={saving || index === 0}
                            onClick={() => moveField(index, index - 1)}
                            className="rounded-md p-1 text-muted focus-ring hover:bg-interactive-hover hover:text-emphasis aria-disabled:opacity-30"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Move ${field.label.trim() || `field ${index + 1}`} down`}
                            id={`field-down-${field.id}`}
                            aria-disabled={saving || index === fields.length - 1}
                            onClick={() => {
                              if (saving || index === fields.length - 1) return;
                              moveField(index, index + 1);
                              // React takes the row out of the page to move it down, and focus goes with it
                              focusNext.current = `field-down-${field.id}`;
                            }}
                            className="rounded-md p-1 text-muted focus-ring hover:bg-interactive-hover hover:text-emphasis aria-disabled:opacity-30"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        aria-label={
                          isEditing
                            ? `Done editing ${field.label.trim() || `field ${index + 1}`}`
                            : `Edit ${field.label.trim() || `field ${index + 1}`}`
                        }
                        id={`field-edit-${field.id}`}
                        aria-disabled={saving}
                        onClick={() => {
                          if (!saving) edit(isEditing ? null : field.id);
                        }}
                        className="rounded-md p-1 text-muted focus-ring hover:bg-interactive-hover hover:text-emphasis aria-disabled:opacity-50"
                      >
                        {isEditing ? <Check className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${field.label.trim() || `field ${index + 1}`}`}
                        aria-disabled={saving}
                        onClick={() => removeField(field.id)}
                        className="rounded-md p-1 text-muted focus-ring hover:bg-interactive-hover hover:text-error aria-disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {isEditing && (
                  <div className="space-y-3 bg-background px-3.5 pb-3.5 pt-1">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="sm:col-span-1">
                        <label htmlFor={`field-label-${field.id}`} className="mb-1 block text-xs text-muted">
                          Label
                        </label>
                        <Input
                          id={`field-label-${field.id}`}
                          type="text"
                          value={field.label}
                          maxLength={MAX_LABEL_LENGTH}
                          placeholder="e.g. Priority"
                          readOnly={saving}
                          onChange={(e) => updateField(field.id, { label: e.target.value })}
                        />
                      </div>

                      <div>
                        <label htmlFor={`field-type-${field.id}`} className="mb-1 block text-xs text-muted">
                          Input type
                        </label>
                        <Select
                          id={`field-type-${field.id}`}
                          value={field.type}
                          options={TYPE_OPTIONS}
                          onValueChange={(v) => updateField(field.id, { type: v as WidgetFormFieldType })}
                          className="h-10 w-full rounded-lg border border-interactive bg-background px-3 text-sm text-emphasis focus-ring"
                        />
                      </div>

                      <div>
                        <label htmlFor={`field-scope-${field.id}`} className="mb-1 block text-xs text-muted">
                          Show on
                        </label>
                        <Select
                          id={`field-scope-${field.id}`}
                          value={field.appliesTo}
                          options={SCOPE_OPTIONS}
                          onValueChange={(v) => updateField(field.id, { appliesTo: v as WidgetFormFieldScope })}
                          className="h-10 w-full rounded-lg border border-interactive bg-background px-3 text-sm text-emphasis focus-ring"
                        />
                      </div>
                    </div>

                    {(field.type === "text" || field.type === "textarea") && (
                      <div>
                        <label htmlFor={`field-placeholder-${field.id}`} className="mb-1 block text-xs text-muted">
                          Placeholder (optional)
                        </label>
                        <Input
                          id={`field-placeholder-${field.id}`}
                          type="text"
                          value={field.placeholder ?? ""}
                          maxLength={MAX_PLACEHOLDER_LENGTH}
                          placeholder="Helpful hint for the reporter"
                          readOnly={saving}
                          onChange={(e) => updateField(field.id, { placeholder: e.target.value })}
                        />
                      </div>
                    )}

                    {field.type === "select" && (
                      <div>
                        <label htmlFor={`field-option-input-${field.id}`} className="mb-1 block text-xs text-muted">
                          Dropdown options ({(field.options ?? []).length}/{MAX_OPTIONS})
                        </label>
                        {(field.options ?? []).length > 0 && (
                          <div className="mb-2 flex flex-wrap gap-1.5">
                            {(field.options ?? []).map((opt) => (
                              <span
                                key={opt}
                                className="inline-flex items-center gap-1 rounded-md border border-default bg-elevated px-2 py-0.5 text-xs text-emphasis"
                              >
                                {opt}
                                <button
                                  type="button"
                                  aria-label={`Remove option ${opt}`}
                                  aria-disabled={saving}
                                  onClick={() => removeOptionFromField(field, opt)}
                                  className="rounded text-muted hover:text-error focus-ring"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="flex items-center gap-2">
                          <Input
                            id={`field-option-input-${field.id}`}
                            type="text"
                            value={optionDraft}
                            maxLength={MAX_OPTION_INPUT}
                            placeholder="Add option (or comma-separated list)"
                            readOnly={saving || (field.options ?? []).length >= MAX_OPTIONS}
                            onChange={(e) => setOptionDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                addOptionToField(field);
                              }
                            }}
                            className="flex-1"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-disabled={saving || !optionDraft.trim() || (field.options ?? []).length >= MAX_OPTIONS}
                            onClick={() => addOptionToField(field)}
                          >
                            Add option
                          </Button>
                        </div>
                      </div>
                    )}

                    <div className="flex justify-end">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-disabled={saving}
                        onClick={() => {
                          if (saving) return;
                          edit(null);
                          focusNext.current = `field-edit-${field.id}`;
                        }}
                      >
                        Done
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {error && (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex items-center gap-3">
          <Button
            id="field-add"
            type="button"
            variant="outline"
            size="sm"
            aria-disabled={saving || atLimit}
            onClick={addField}
          >
            <Plus className="h-3.5 w-3.5" /> Add field
          </Button>
          {atLimit && <span className="text-xs text-muted">Maximum of {MAX_FIELDS} fields reached.</span>}
          {savedNotice && !dirty && !error && <span className="text-xs text-muted">Saved.</span>}
        </div>
        <Button type="button" size="sm" aria-disabled={saving || !dirty} onClick={() => void save()}>
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </div>
  );
}
