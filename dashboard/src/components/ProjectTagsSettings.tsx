import { useEffect, useId, useState } from "react";
import { Check, Pencil, Plus, Tag, Trash2, X } from "lucide-react";
import type { ProjectTag } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { useConfirm } from "./confirm-context";
import { Button } from "./ui/button";
import { FormField } from "./ui/form-field";
import { Input } from "./ui/input";
import { LoadError } from "./ui/load-error";
import { StatusBanner } from "./ui/status-banner";

/** Project-level governed tags catalog editor for Settings. Only team owners
 *  and admins may change it (the backend refuses anyone else); members see
 *  the list. */
export function ProjectTagsSettings({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const confirm = useConfirm();
  const [tags, setTags] = useState<ProjectTag[] | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const createErrorId = useId();
  const editErrorId = useId();

  useEffect(() => {
    let cancelled = false;
    api
      .listProjectTags(projectId)
      .then((list) => {
        if (!cancelled) {
          setTags(list);
          setLoadError(null);
        }
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setLoadError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, reload]);

  async function addTag(e: React.SubmitEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setCreateError(null);
    try {
      const created = await api.createProjectTag(projectId, {
        name: trimmed,
        description: description.trim() || null,
      });
      // A list that never loaded isn't empty: ask for it again.
      if (tags) setTags([...tags, created].sort((a, b) => a.name.localeCompare(b.name)));
      else setReload((n) => n + 1);
      setName("");
      setDescription("");
    } catch (err) {
      if (!isAuthRedirect(err)) setCreateError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(tagId: string) {
    const trimmed = editName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setEditError(null);
    try {
      const updated = await api.updateProjectTag(projectId, tagId, {
        name: trimmed,
        description: editDescription.trim() || null,
      });
      setTags((prev) =>
        (prev ?? []).map((t) => (t.id === updated.id ? updated : t)).sort((a, b) => a.name.localeCompare(b.name)),
      );
      setEditingId(null);
    } catch (err) {
      if (!isAuthRedirect(err)) setEditError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function requestDeleteTag(tag: ProjectTag) {
    if (busy) return;
    void confirm({
      title: `Delete tag ${tag.name}?`,
      description: `This removes ${tag.name} from every report in this project immediately. This cannot be undone.`,
      confirmLabel: "Delete tag",
      busyLabel: "Deleting…",
      tone: "destructive",
      onConfirm: async () => {
        setCreateError(null);
        setEditError(null);
        await api.deleteProjectTag(projectId, tag.id);
        setTags((prev) => (prev ?? []).filter((t) => t.id !== tag.id));
        if (editingId === tag.id) setEditingId(null);
      },
    });
  }

  return (
    <div className="rounded-xl bg-elevated p-4 space-y-4">
      {canManage && (
        <div>
          <form onSubmit={(e) => void addTag(e)} className="flex flex-wrap items-end gap-2">
            <FormField
              label="Tag name"
              labelClassName="mb-1 text-xs text-muted"
              invalid={Boolean(createError)}
              describedBy={createError ? createErrorId : undefined}
              className="min-w-44 flex-1"
            >
              {(control) => (
                <Input
                  {...control}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setCreateError(null);
                  }}
                  placeholder="e.g. Checkout, iOS"
                  aria-label="New tag name"
                  disabled={busy}
                />
              )}
            </FormField>
            <FormField
              label="Description (optional)"
              labelClassName="mb-1 text-xs text-muted"
              invalid={Boolean(createError)}
              describedBy={createError ? createErrorId : undefined}
              className="min-w-44 flex-1"
            >
              {(control) => (
                <Input
                  {...control}
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    setCreateError(null);
                  }}
                  placeholder="Optional description"
                  aria-label="New tag description"
                  disabled={busy}
                />
              )}
            </FormField>
            <Button type="submit" size="sm" disabled={busy || !name.trim()} className="h-10">
              <Plus className="size-3.5" /> Add tag
            </Button>
          </form>
          {createError && (
            <StatusBanner id={createErrorId} className="mt-2 text-xs">
              {createError}
            </StatusBanner>
          )}
        </div>
      )}

      {tags === null ? (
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
          <p className="text-xs text-muted">Loading tags…</p>
        )
      ) : tags.length === 0 ? (
        <p className="text-xs text-muted">
          {canManage
            ? "No project tags yet. Add one above to label reports consistently."
            : "No project tags yet. A team admin can add them."}
        </p>
      ) : (
        <ul className="space-y-2">
          {tags.map((tag) => (
            <li key={tag.id} className="rounded-lg bg-background px-3 py-2.5">
              {editingId === tag.id ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-end gap-2">
                    <FormField
                      label="Tag name"
                      labelClassName="mb-1 text-xs text-muted"
                      invalid={Boolean(editError)}
                      describedBy={editError ? editErrorId : undefined}
                      className="min-w-36 flex-1"
                    >
                      {(control) => (
                        <Input
                          {...control}
                          value={editName}
                          onChange={(e) => {
                            setEditName(e.target.value);
                            setEditError(null);
                          }}
                          aria-label="Edit tag name"
                          disabled={busy}
                        />
                      )}
                    </FormField>
                    <FormField
                      label="Description (optional)"
                      labelClassName="mb-1 text-xs text-muted"
                      invalid={Boolean(editError)}
                      describedBy={editError ? editErrorId : undefined}
                      className="min-w-36 flex-1"
                    >
                      {(control) => (
                        <Input
                          {...control}
                          value={editDescription}
                          onChange={(e) => {
                            setEditDescription(e.target.value);
                            setEditError(null);
                          }}
                          placeholder="Description"
                          aria-label="Edit tag description"
                          disabled={busy}
                        />
                      )}
                    </FormField>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !editName.trim()}
                      onClick={() => void saveEdit(tag.id)}
                      className="h-10"
                    >
                      <Check className="size-3.5" /> Save
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label="Cancel editing tag"
                      onClick={() => {
                        setEditingId(null);
                        setEditError(null);
                      }}
                      className="h-10"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                  {editError && (
                    <StatusBanner id={editErrorId} className="text-xs">
                      {editError}
                    </StatusBanner>
                  )}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Tag className="size-3.5 shrink-0 text-muted" aria-hidden />
                      <span className="truncate text-sm text-emphasis" title={tag.name}>
                        {tag.name}
                      </span>
                      <code className="text-xs text-muted">{tag.slug}</code>
                    </div>
                    {tag.description && (
                      <p className="mt-0.5 truncate text-xs text-muted" title={tag.description}>
                        {tag.description}
                      </p>
                    )}
                  </div>
                  {canManage && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setEditingId(tag.id);
                          setEditName(tag.name);
                          setEditDescription(tag.description ?? "");
                          setEditError(null);
                        }}
                        aria-label={`Rename tag ${tag.name}`}
                        className="rounded-md p-1.5 text-muted focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:text-muted disabled:opacity-60"
                      >
                        <Pencil className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => requestDeleteTag(tag)}
                        aria-label={`Delete tag ${tag.name}`}
                        className="rounded-md p-1.5 text-muted focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-error disabled:cursor-not-allowed disabled:text-muted disabled:opacity-60"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
