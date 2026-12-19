import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Pencil, Trash2 } from "lucide-react";
import type { Issue, IssueComment, IssueEvent, TeamMember } from "@tellfix/shared";

import { describeEvent } from "../lib/triage";
import { extractMentionIds, memberHandle, memberInitials, memberLabel } from "../lib/use-team-members";
import { cn, timeAgo } from "../lib/utils";
import { Eyebrow } from "./Eyebrow";
import { Button } from "./ui/button";

const MAX_COMMENT_LENGTH = 4000;

type TimelineEntry =
  | { kind: "event"; id: string; createdAt: string; event: IssueEvent }
  | { kind: "comment"; id: string; createdAt: string; comment: IssueComment };

/** Render plain comment text with `@handle` tokens highlighted, never interpreting HTML. */
function CommentBody({ body, knownHandles }: { body: string; knownHandles: ReadonlySet<string> }) {
  const parts = body.split(/(@[a-zA-Z0-9][a-zA-Z0-9-]*)/g);
  return (
    <p className="whitespace-pre-wrap wrap-anywhere text-xs leading-relaxed text-default">
      {parts.map((part, i) => {
        if (part.startsWith("@") && part.length > 1) {
          const handle = part.slice(1).toLowerCase();
          if (knownHandles.size === 0 || knownHandles.has(handle)) {
            return (
              <span key={i} className="rounded bg-interactive-hover px-1 font-bold text-emphasis">
                {part}
              </span>
            );
          }
        }
        return <span key={i}>{part}</span>;
      })}
    </p>
  );
}

/** Find an active `@query` token ending at `caret` in `text`. */
function activeMentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(?:^|[\s(])@([a-zA-Z0-9._-]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? "";
  const start = caret - query.length - 1;
  return { start, query };
}

export function IssueActivity({
  issue,
  events,
  comments,
  members,
  membersById,
  currentUserId,
  canModerate,
  triageOn,
  onCreateComment,
  onUpdateComment,
  onDeleteComment,
}: {
  issue: Issue;
  events: readonly IssueEvent[];
  comments: readonly IssueComment[];
  members: readonly TeamMember[];
  membersById: ReadonlyMap<string, TeamMember>;
  currentUserId: string | null;
  canModerate: boolean;
  triageOn: boolean;
  onCreateComment: (body: string, mentions: string[]) => Promise<void>;
  onUpdateComment: (commentId: string, body: string, mentions: string[]) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [caret, setCaret] = useState(0);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [busyCommentId, setBusyCommentId] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const knownHandles = useMemo(() => new Set(members.map((m) => memberHandle(m).toLowerCase())), [members]);

  const timeline = useMemo<TimelineEntry[]>(() => {
    const merged: TimelineEntry[] = [
      ...events.map((event): TimelineEntry => ({ kind: "event", id: `e:${event.id}`, createdAt: event.createdAt, event })),
      ...comments.map((comment): TimelineEntry => ({
        kind: "comment",
        id: `c:${comment.id}`,
        createdAt: comment.createdAt,
        comment,
      })),
    ];
    merged.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return merged;
  }, [events, comments]);

  const mentionTrigger = activeMentionQuery(draft, caret);
  const mentionMatches = useMemo(() => {
    if (!mentionTrigger || members.length === 0) return [];
    const q = mentionTrigger.query.toLowerCase();
    return members
      .filter((m) => {
        if (!q) return true;
        return (
          memberLabel(m).toLowerCase().includes(q) ||
          m.email.toLowerCase().includes(q) ||
          memberHandle(m).includes(q)
        );
      })
      .slice(0, 6);
  }, [mentionTrigger, members]);

  function insertMention(member: TeamMember) {
    if (!mentionTrigger) return;
    const handle = memberHandle(member);
    const before = draft.slice(0, mentionTrigger.start);
    const after = draft.slice(caret);
    const inserted = `@${handle} `;
    const next = `${before}${inserted}${after}`;
    const nextCaret = before.length + inserted.length;
    setDraft(next);
    setCaret(nextCaret);
    setMentionIdx(0);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  async function submitComment() {
    const trimmed = draft.trim();
    if (!trimmed || submitting) return;
    if (trimmed.length > MAX_COMMENT_LENGTH) {
      setComposerError(`Comments can be at most ${MAX_COMMENT_LENGTH} characters`);
      return;
    }
    setSubmitting(true);
    setComposerError(null);
    try {
      await onCreateComment(trimmed, extractMentionIds(trimmed, members));
      setDraft("");
      setCaret(0);
    } catch (e) {
      setComposerError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  function onComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (mentionMatches.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionMatches.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIdx((i) => (i - 1 + mentionMatches.length) % mentionMatches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const picked = mentionMatches[mentionIdx] ?? mentionMatches[0];
        if (picked) insertMention(picked);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setCaret(0);
        return;
      }
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void submitComment();
    }
  }

  async function saveEdit(commentId: string) {
    const trimmed = editBody.trim();
    if (!trimmed || busyCommentId) return;
    setBusyCommentId(commentId);
    setComposerError(null);
    try {
      await onUpdateComment(commentId, trimmed, extractMentionIds(trimmed, members));
      setEditingId(null);
      setEditBody("");
    } catch (e) {
      setComposerError((e as Error).message);
    } finally {
      setBusyCommentId(null);
    }
  }

  async function removeComment(commentId: string) {
    if (busyCommentId) return;
    setBusyCommentId(commentId);
    setComposerError(null);
    try {
      await onDeleteComment(commentId);
      if (editingId === commentId) {
        setEditingId(null);
        setEditBody("");
      }
    } catch (e) {
      setComposerError((e as Error).message);
    } finally {
      setBusyCommentId(null);
    }
  }

  return (
    <div className="mb-6">
      <Eyebrow className="block px-1 pb-2">Activity</Eyebrow>
      <ol className="space-y-2.5 px-1 text-xs">
        <li className="flex items-baseline justify-between gap-3">
          <span className="text-default">Reported</span>
          <span className="shrink-0 text-xs text-muted">{timeAgo(issue.createdAt)}</span>
        </li>
        {timeline.map((entry) => {
          if (entry.kind === "event") {
            return (
              <li key={entry.id} className="flex items-baseline justify-between gap-3">
                <span className="text-default">{describeEvent(entry.event, membersById)}</span>
                <span className="shrink-0 text-xs text-muted">{timeAgo(entry.event.createdAt)}</span>
              </li>
            );
          }
          const c = entry.comment;
          const authorMember = c.author ? membersById.get(c.author.id) : undefined;
          const authorName = c.author?.name ?? (authorMember ? memberLabel(authorMember) : "Someone");
          const initials = authorMember
            ? memberInitials(authorMember)
            : authorName.slice(0, 2).toUpperCase();
          const isAuthor = Boolean(currentUserId && c.author?.id === currentUserId);
          const canDelete = isAuthor || canModerate;
          const isEditing = editingId === c.id;
          const isBusy = busyCommentId === c.id;

          return (
            <li key={entry.id} className="rounded-lg bg-elevated p-3">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden
                    className="grid size-5 shrink-0 place-items-center rounded-full bg-interactive-hover text-xs font-bold text-emphasis"
                  >
                    {initials}
                  </span>
                  <span className="truncate text-xs font-bold text-emphasis">{authorName}</span>
                  <span className="shrink-0 text-xs text-muted">
                    {timeAgo(c.createdAt)}
                    {c.editedAt ? " · edited" : ""}
                  </span>
                </div>
                {!isEditing && (isAuthor || canDelete) && (
                  <div className="flex shrink-0 items-center gap-1">
                    {isAuthor && (
                      <button
                        type="button"
                        aria-label="Edit comment"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingId(c.id);
                          setEditBody(c.body);
                        }}
                        className="rounded p-1 text-muted hover:bg-interactive-hover hover:text-emphasis disabled:opacity-50"
                      >
                        <Pencil className="size-3" />
                      </button>
                    )}
                    {canDelete && (
                      <button
                        type="button"
                        aria-label="Delete comment"
                        disabled={isBusy}
                        onClick={() => void removeComment(c.id)}
                        className="rounded p-1 text-muted hover:bg-interactive-hover hover:text-error disabled:opacity-50"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {isEditing ? (
                <div className="space-y-2">
                  <textarea
                    value={editBody}
                    onChange={(e) => setEditBody(e.target.value)}
                    maxLength={MAX_COMMENT_LENGTH}
                    rows={3}
                    aria-label="Edit comment text"
                    className="w-full resize-y rounded-md border border-interactive bg-background p-2 text-xs text-emphasis outline-none focus:ring-[3px] focus:ring-focus"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => {
                        setEditingId(null);
                        setEditBody("");
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={isBusy || !editBody.trim()}
                      onClick={() => void saveEdit(c.id)}
                    >
                      Save
                    </Button>
                  </div>
                </div>
              ) : (
                <CommentBody body={c.body} knownHandles={knownHandles} />
              )}
            </li>
          );
        })}
      </ol>

      {triageOn && (
        <div className="relative mt-3 px-1">
          {mentionMatches.length > 0 && (
            <div
              role="listbox"
              aria-label="Mention a teammate"
              className="absolute bottom-full left-1 right-1 z-20 mb-1 overflow-hidden rounded-lg bg-elevated p-1 shadow-3xl"
            >
              {mentionMatches.map((m, idx) => (
                <button
                  key={m.userId}
                  type="button"
                  role="option"
                  aria-selected={idx === mentionIdx}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertMention(m);
                  }}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs",
                    idx === mentionIdx ? "bg-interactive-hover text-emphasis" : "text-default hover:bg-interactive-hover",
                  )}
                >
                  <span
                    aria-hidden
                    className="grid size-5 shrink-0 place-items-center rounded-full bg-background text-xs font-bold text-emphasis"
                  >
                    {memberInitials(m)}
                  </span>
                  <span className="truncate font-bold text-emphasis">{memberLabel(m)}</span>
                  <span className="ml-auto truncate text-xs text-muted">@{memberHandle(m)}</span>
                </button>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
              setMentionIdx(0);
            }}
            onClick={(e) => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onKeyUp={(e) => setCaret(e.currentTarget.selectionStart ?? draft.length)}
            onKeyDown={onComposerKeyDown}
            rows={2}
            maxLength={MAX_COMMENT_LENGTH}
            placeholder="Write a comment... Use @ to mention"
            aria-label="Add a comment"
            className="w-full resize-y rounded-md border border-interactive bg-background p-2.5 text-xs text-emphasis outline-none placeholder:text-muted focus:ring-[3px] focus:ring-focus"
          />
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <span className="text-xs text-muted">
              {composerError ? (
                <span className="text-error">{composerError}</span>
              ) : draft.length > MAX_COMMENT_LENGTH - 400 ? (
                `${draft.length}/${MAX_COMMENT_LENGTH}`
              ) : (
                "Cmd+Enter to post"
              )}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={submitting || !draft.trim()}
              onClick={() => void submitComment()}
            >
              Comment
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
