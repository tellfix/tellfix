import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Check, Plus, Search, Settings2, Tag, X } from "lucide-react";
import type { Issue, IssueTriagePatch, ProjectTag, TeamMember } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { closeReasonLabel } from "../lib/triage";
import { cn } from "../lib/utils";
import { Eyebrow } from "./Eyebrow";
import { AssigneeMenu, PriorityMenu, StatusMenu } from "./TriageControls";
import { InlineRetryError } from "./ui/inline-retry-error";
import { StatusBanner } from "./ui/status-banner";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="shrink-0 text-xs text-muted">{label}</span>
      <div className="flex min-w-0 justify-end">{children}</div>
    </div>
  );
}

/**
 * Elevated right-rail Properties card for IssueDetailPane:
 * Status, Priority, Assignee, and governed Project Tags with searchable selector.
 */
export function IssuePropertiesCard({
  issue,
  projectId,
  members,
  membersLoading = false,
  membersError = null,
  onRetryMembers,
  projectTags,
  projectTagsLoading = false,
  projectTagsError = null,
  onRetryProjectTags,
  busy,
  collaborationOn,
  canManageTags,
  onTriage,
  onPickDuplicate,
  onProjectTagCreated,
}: {
  issue: Issue;
  projectId: string;
  members: readonly TeamMember[];
  membersLoading?: boolean;
  membersError?: string | null;
  onRetryMembers?: () => void;
  projectTags: readonly ProjectTag[];
  projectTagsLoading?: boolean;
  projectTagsError?: string | null;
  onRetryProjectTags?: () => void;
  busy: boolean;
  collaborationOn: boolean;
  /** Team owners and admins create project tags; members pick from them. */
  canManageTags: boolean;
  onTriage: (patch: IssueTriagePatch) => void;
  onPickDuplicate?: () => void;
  onProjectTagCreated: (tag: ProjectTag) => void;
}) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [tagError, setTagError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);

  const attached = useMemo(() => issue.tags ?? [], [issue.tags]);
  const attachedIds = useMemo(() => new Set(attached.map((t) => t.id)), [attached]);

  const filteredTags = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return projectTags;
    return projectTags.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.slug.toLowerCase().includes(q) ||
        (t.description?.toLowerCase().includes(q) ?? false),
    );
  }, [projectTags, search]);

  const exactMatch = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return projectTags.some((t) => t.name.toLowerCase() === q || t.slug === q);
  }, [projectTags, search]);

  function toggleTag(tagId: string) {
    const next = attachedIds.has(tagId)
      ? attached.filter((t) => t.id !== tagId).map((t) => t.id)
      : [...attached.map((t) => t.id), tagId];
    onTriage({ tagIds: next });
  }

  /** Retry goes away as it is pressed: without the search box taking the focus,
   *  what is typed next would reach the page's shortcuts. */
  function retryTags() {
    inputRef.current?.focus();
    onRetryProjectTags?.();
  }

  function closePicker() {
    setPopoverOpen(false);
    addRef.current?.focus();
  }

  /** `from` is the Create button when it was pressed by key: it goes away once
   *  the tag is made, so the search box takes its focus then. */
  async function createAndAttach(from?: HTMLElement) {
    const name = search.trim();
    if (!name || creating) return;
    setCreating(true);
    setTagError(null);
    try {
      const created = await api.createProjectTag(projectId, { name });
      onProjectTagCreated(created);
      if (from && document.activeElement === from) inputRef.current?.focus();
      onTriage({ tagIds: [...attached.map((t) => t.id), created.id] });
      setSearch("");
    } catch (e) {
      if (!isAuthRedirect(e)) setTagError((e as Error).message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <section aria-label="Properties" className="mb-6 rounded-xl bg-elevated p-4">
      <Eyebrow as="h2" className="mb-3 block">
        Properties
      </Eyebrow>
      <div className="space-y-2.5">
        <Row label="Status">
          <div className="flex items-center gap-1.5">
            <StatusMenu
              status={issue.status}
              closeReason={issue.closeReason ?? undefined}
              onChange={onTriage}
              onPickDuplicate={onPickDuplicate}
              disabled={busy}
              shortcut="s"
            />
          </div>
        </Row>
        {issue.status === "closed" && issue.closeReason && (
          <Row label="Close reason">
            <span className="text-xs text-default">{closeReasonLabel(issue.closeReason)}</span>
          </Row>
        )}
        <Row label="Priority">
          <PriorityMenu priority={issue.priority} onChange={onTriage} disabled={busy} shortcut="p" />
        </Row>
        <Row label="Assignee">
          <AssigneeMenu
            assigneeId={issue.assigneeId ?? null}
            members={members}
            membersLoading={membersLoading}
            membersError={membersError}
            onRetryMembers={onRetryMembers}
            onChange={onTriage}
            disabled={busy}
            shortcut="u"
            label={issue.assignee ? (issue.assignee.name ?? issue.assignee.email) : "Unassigned"}
          />
        </Row>
        {collaborationOn && (
          <div className="pt-1">
            <span className="mb-2 block text-xs text-muted">Tags</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {attached.map((tag) => (
                <span
                  key={tag.id}
                  className="inline-flex items-center gap-1 rounded-md bg-background px-2 py-1 text-xs text-emphasis"
                >
                  <Tag aria-hidden className="size-3 shrink-0 text-muted" />
                  <span className="max-w-32 truncate" title={tag.name}>
                    {tag.name}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => toggleTag(tag.id)}
                    aria-label={`Remove tag ${tag.name}`}
                    className="-my-1 -mr-2 -ml-1 inline-flex size-6 items-center rounded-sm pl-1 text-muted focus-ring focus-ring-inset enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:text-muted disabled:opacity-60"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {/* Stays enabled while a tag is saved: it takes the focus back then. */}
              <button
                ref={addRef}
                type="button"
                onClick={() => {
                  setPopoverOpen((v) => !v);
                  setTagError(null);
                }}
                aria-expanded={popoverOpen}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-interactive px-2 text-xs text-muted focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted disabled:opacity-60"
              >
                <Plus className="size-3" aria-hidden />
                {attached.length === 0 ? "Add tags" : "Add"}
              </button>
            </div>

            {popoverOpen && (
              <div
                role="region"
                aria-label="Manage issue tags"
                onKeyDown={(e) => {
                  if (e.key === "Escape") closePicker();
                }}
                className="mt-2 rounded-lg border border-default bg-background p-2.5 shadow-lg"
              >
                <label className="flex items-center gap-1.5 rounded-md border border-interactive px-2 py-1 text-muted focus-ring-within">
                  <Search className="size-3.5 shrink-0" aria-hidden />
                  <input
                    ref={inputRef}
                    autoFocus
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canManageTags && !exactMatch && search.trim()) {
                        e.preventDefault();
                        void createAndAttach();
                      }
                    }}
                    placeholder={canManageTags ? "Search or create tag…" : "Search tags…"}
                    aria-label={canManageTags ? "Search or create project tag" : "Search project tags"}
                    className="w-full min-w-0 bg-transparent text-xs text-emphasis focus-ring-none placeholder:text-muted"
                  />
                </label>

                {projectTagsLoading && projectTags.length === 0 ? (
                  <p className="mt-2 px-2 py-1.5 text-xs text-muted">Loading tags...</p>
                ) : projectTagsError && projectTags.length === 0 ? (
                  <InlineRetryError
                    message={`Couldn't load tags: ${projectTagsError}`}
                    onRetry={onRetryProjectTags && retryTags}
                    className="mt-2 px-1 py-1"
                  />
                ) : (
                  <>
                    <ul className="mt-2 max-h-44 space-y-0.5 overflow-y-auto">
                      {filteredTags.map((tag) => {
                        const active = attachedIds.has(tag.id);
                        return (
                          <li key={tag.id}>
                            <button
                              type="button"
                              disabled={busy}
                              aria-pressed={active}
                              onClick={(e) => {
                                toggleTag(tag.id);
                                // Picked by key: saving disables this button, and
                                // would leave the page's shortcuts to the next one.
                                if (e.detail === 0) inputRef.current?.focus();
                              }}
                              className={cn(
                                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs focus-ring focus-ring-inset hover:bg-interactive-hover",
                                active ? "text-emphasis" : "text-default",
                              )}
                            >
                              <Tag aria-hidden className="size-3 shrink-0 text-muted" />
                              <span className="min-w-0 flex-1 truncate" title={tag.name}>
                                {tag.name}
                              </span>
                              {active && <Check aria-hidden="true" className="size-3.5 shrink-0 text-emphasis" />}
                            </button>
                          </li>
                        );
                      })}
                      {filteredTags.length === 0 && !search.trim() && (
                        <li className="px-2 py-1.5 text-xs text-muted">No project tags yet.</li>
                      )}
                    </ul>
                    {projectTagsError && (
                      <InlineRetryError
                        message={`Couldn't load tags: ${projectTagsError}`}
                        onRetry={onRetryProjectTags && retryTags}
                        className="mt-1.5 px-1"
                      />
                    )}
                  </>
                )}

                {canManageTags && !exactMatch && search.trim() && (
                  <button
                    type="button"
                    disabled={busy}
                    // Not `disabled`, which would lose the focus if creating fails.
                    aria-disabled={creating}
                    onClick={(e) => void createAndAttach(e.detail === 0 ? e.currentTarget : undefined)}
                    className="mt-1.5 flex w-full items-center gap-1.5 rounded-md bg-elevated px-2 py-1.5 text-left text-xs text-emphasis focus-ring enabled:hover:bg-interactive-hover disabled:cursor-not-allowed disabled:bg-elevated disabled:text-muted aria-disabled:cursor-not-allowed aria-disabled:bg-elevated aria-disabled:text-muted aria-disabled:hover:bg-elevated"
                  >
                    <Plus className="size-3.5 shrink-0" aria-hidden />
                    {creating ? "Creating…" : `Create "${search.trim()}"`}
                  </button>
                )}

                {tagError && <StatusBanner className="mt-1.5 px-1 text-xs">{tagError}</StatusBanner>}

                <div className="mt-2 flex items-center justify-between px-1 pt-1">
                  <Link
                    to={`/projects/${projectId}/settings`}
                    className="hit-target-y inline-flex items-center gap-1 text-xs text-muted hover:text-emphasis"
                  >
                    <Settings2 className="size-3" aria-hidden />
                    Manage project tags
                  </Link>
                  <button
                    type="button"
                    onClick={closePicker}
                    className="hit-target-y rounded-sm text-xs text-muted focus-ring hover:text-emphasis"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
