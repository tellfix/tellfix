import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useInRouterContext } from "react-router";
import {
  Check,
  CircleAlert,
  CircleCheck,
  MessageSquare,
  Pencil,
  RotateCcw,
  RotateCw,
  Send,
  Trash2,
} from "lucide-react";
import type {
  CommentVisibility,
  IntegrationProvider,
  Issue,
  IssueComment,
  IssueEvent,
  ProjectDestination,
  PublicReplyAudience,
  TeamMember,
} from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { PROVIDER_NAME, syncsComments } from "../lib/integrations";
import { mentionHandle, mentionsInBody } from "../lib/mentions";
import { describeEvent } from "../lib/triage";
import { cn, timeAgo } from "../lib/utils";
import { useConfirm } from "./confirm-context";
import { ProviderMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { InlineRetryError } from "./ui/inline-retry-error";
import { useLiveAnnouncer } from "./ui/live-announcer-context";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group";
import { StatusBanner } from "./ui/status-banner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";

function initials(name?: string, email?: string): string {
  const source = (name?.trim() || email?.trim() || "?").toUpperCase();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`;
  return source.slice(0, 2);
}

/** Renders comment body text with `@mention` tokens emphasized. */
function CommentBody({ body }: { body: string }) {
  const parts = body.split(/(@[a-zA-Z0-9._-]+)/g);
  return (
    <p className="whitespace-pre-wrap wrap-anywhere text-xs leading-relaxed text-default">
      {parts.map((part, idx) =>
        part.startsWith("@") && part.length > 1 ? (
          <span key={idx} className="rounded-sm bg-background px-1 font-bold text-emphasis">
            {part}
          </span>
        ) : (
          <span key={idx}>{part}</span>
        ),
      )}
    </p>
  );
}

/** Renders a link to project destination settings, falling back to a plain anchor outside a router (e.g. unit tests). */
function SettingsLink({ to, className, children }: { to: string; className: string; children: ReactNode }) {
  const inRouter = useInRouterContext();
  return inRouter ? (
    <Link to={to} className={className}>
      {children}
    </Link>
  ) : (
    <a href={to} className={className}>
      {children}
    </a>
  );
}

/** Inline failure notices for outbound tracker comment syncs, with reconnect and retry controls. */
function CommentSyncFailures({
  comment,
  projectId,
  destinations,
  retryingSyncKey,
  disabled,
  onRetry,
}: {
  comment: IssueComment;
  projectId: string;
  destinations: readonly ProjectDestination[];
  retryingSyncKey: string | null;
  disabled: boolean;
  onRetry: (commentId: string, destinationId: string, button: HTMLButtonElement) => void;
}) {
  // Once comment sync is turned off for the destination, a retry sends nothing.
  const failed =
    comment.outboundSyncs?.filter((s) => {
      const config = destinations.find((d) => d.id === s.destinationId)?.config;
      return s.status === "failed" && (!config || ("syncComments" in config && syncsComments(config)));
    }) ?? [];
  if (failed.length === 0) return null;
  const settingsPath = `/projects/${projectId}/settings?tab=destinations`;
  return (
    <div className="space-y-1 pt-0.5">
      {failed.map((sync) => {
        const dest = destinations.find((d) => d.id === sync.destinationId);
        const needsReauth = sync.errorCode === "needs_reauth" || dest?.connectionStatus === "needs_reauth";
        const providerName = PROVIDER_NAME[sync.provider];
        const key = `${comment.id}:${sync.destinationId}`;
        const retrying = retryingSyncKey === key;
        return (
          <div key={sync.destinationId} className="flex items-start justify-between gap-2 text-xs text-error">
            <span className="flex min-w-0 flex-1 items-start gap-1.5 wrap-anywhere">
              <CircleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
              <span className="min-w-0">
                Failed to sync to {providerName}
                {sync.error ? `: ${sync.error}` : ""}
                {needsReauth && (
                  <>
                    {" "}
                    <SettingsLink
                      to={settingsPath}
                      className="font-bold underline underline-offset-2 focus-ring hover:text-emphasis"
                    >
                      Reconnect {providerName}
                    </SettingsLink>
                  </>
                )}
              </span>
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || retryingSyncKey !== null}
              onClick={(e) => onRetry(comment.id, sync.destinationId, e.currentTarget)}
              aria-label={`Retry syncing comment to ${providerName}`}
              className="h-6 shrink-0 px-2 text-xs text-default hover:text-emphasis"
            >
              <RotateCw className="size-3" aria-hidden />
              {retrying ? "Retrying…" : "Retry"}
            </Button>
          </div>
        );
      })}
    </div>
  );
}

/** Finds an active `@query` token at the end of a draft string for mention autocomplete. */
function activeMentionQuery(text: string): string | null {
  const match = /(?:^|\s)@([a-zA-Z0-9._-]*)$/.exec(text);
  return match ? (match[1] ?? "") : null;
}

type MentionMenuState = {
  query: string | null;
  activeIndex: number;
  dismissed: boolean;
};

const INITIAL_MENTION_STATE: MentionMenuState = {
  query: null,
  activeIndex: 0,
  dismissed: false,
};

function filterMentionCandidates(query: string | null, members: readonly TeamMember[]): TeamMember[] {
  if (query === null) return [];
  const q = query.toLowerCase();
  return members
    .map((member) => ({ member, rank: mentionRank(member, q) }))
    .filter(({ rank }) => rank < NO_MATCH)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 5)
    .map(({ member }) => member);
}

const NO_MATCH = 3;

/** How well a teammate fits what was typed, best first: a handle typed in full
 *  must be the one Enter picks. The email's domain is most teammates' own, so
 *  it is left out. */
function mentionRank(member: TeamMember, q: string): number {
  const handle = mentionHandle(member).toLowerCase();
  const name = member.name?.toLowerCase() ?? "";
  if (handle === q) return 0;
  if (handle.startsWith(q) || name.split(/\s+/).some((word) => word.startsWith(q))) return 1;
  return handle.includes(q) || name.includes(q) ? 2 : NO_MATCH;
}

/** Whether an IME is still composing: Safari says so by key code only. */
function isComposing(e: React.KeyboardEvent): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229;
}

/** The text box of a comment being edited: focused as it opens, to type on
 *  from the end, and read-only while it saves so nothing typed then is lost. */
function CommentEditBox({
  label,
  value,
  busy,
  onChange,
  onKeyDown,
  className,
}: {
  label: string;
  value: string;
  busy: boolean;
  onChange: (next: string) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  className: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const box = ref.current;
    box?.focus();
    box?.setSelectionRange(box.value.length, box.value.length);
  }, []);
  return (
    <textarea
      ref={ref}
      aria-label={label}
      value={value}
      readOnly={busy}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      rows={2}
      className={cn("w-full rounded-lg border border-interactive p-2 text-xs text-emphasis focus-ring", className)}
    />
  );
}

function resolveMentionMenu(
  text: string,
  members: readonly TeamMember[],
  state: MentionMenuState,
  busy: boolean,
  enabled = true,
) {
  // Internal only: a handle is part of a teammate's email, not for outsiders.
  const query = enabled ? activeMentionQuery(text) : null;
  const candidates = filterMentionCandidates(query, members);
  const sameQuery = state.query === query;
  const dismissed = sameQuery ? state.dismissed : false;
  const open = !busy && !dismissed && candidates.length > 0;
  const rawIndex = sameQuery ? state.activeIndex : 0;
  const activeIndex = candidates.length > 0 ? Math.min(rawIndex, candidates.length - 1) : 0;
  const activeCandidate = open ? candidates[activeIndex] : undefined;
  return { query, candidates, dismissed, open, activeIndex, activeCandidate };
}

function mentionOptionId(listboxId: string, userId: string): string {
  return `${listboxId}-option-${userId}`;
}

function MentionListbox({
  id,
  candidates,
  activeIndex,
  onHover,
  onSelect,
}: {
  id: string;
  candidates: readonly TeamMember[];
  activeIndex: number;
  onHover: (index: number) => void;
  onSelect: (member: TeamMember) => void;
}) {
  return (
    <ul
      id={id}
      role="listbox"
      aria-label="Mention teammate"
      className="rounded-lg border border-default bg-background p-1"
    >
      {candidates.map((m, index) => {
        const active = index === activeIndex;
        return (
          <li
            key={m.userId}
            id={mentionOptionId(id, m.userId)}
            role="option"
            tabIndex={-1}
            aria-selected={active}
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={() => onHover(index)}
            onClick={() => onSelect(m)}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs text-emphasis hover:bg-interactive-hover focus-ring",
              active && "bg-interactive-hover",
            )}
          >
            <span className="truncate font-bold" title={m.name ?? m.email}>
              {m.name ?? m.email}
            </span>
            <span className="truncate text-muted" title={m.email}>
              {m.email}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function MentionPopover({
  id,
  menu,
  membersEmpty,
  membersLoading,
  membersError,
  onRetryMembers,
  onHover,
  onSelect,
}: {
  id: string;
  menu: ReturnType<typeof resolveMentionMenu>;
  membersEmpty: boolean;
  membersLoading: boolean;
  membersError: string | null;
  onRetryMembers?: () => void;
  onHover: (index: number) => void;
  onSelect: (member: TeamMember) => void;
}) {
  if (menu.query === null || menu.dismissed) return null;
  if (membersLoading && membersEmpty) {
    return (
      <StatusBanner
        variant="status"
        as="div"
        className="rounded-lg border border-default bg-background px-2.5 py-2 text-xs text-muted"
      >
        Loading teammates...
      </StatusBanner>
    );
  }
  if (membersError && membersEmpty) {
    return (
      <div className="rounded-lg border border-default bg-background px-2.5 py-2">
        <InlineRetryError message={`Couldn't load teammates: ${membersError}`} onRetry={onRetryMembers} />
      </div>
    );
  }
  if (!menu.open) return null;
  return (
    <MentionListbox
      id={id}
      candidates={menu.candidates}
      activeIndex={menu.activeIndex}
      onHover={onHover}
      onSelect={onSelect}
    />
  );
}

function commentAuthorLabel(comment: IssueComment): string {
  if (comment.externalAuthorName) return comment.externalAuthorName;
  if (comment.guestName) return comment.guestName;
  return comment.author?.name ?? comment.author?.email ?? "Teammate";
}

function commentTagLabel(comment: IssueComment): string {
  if (comment.guestName) return "Guest";
  return comment.visibility === "public" ? "Public reply" : "Internal only";
}

/** Who a public reply reaches, as the backend last answered: undefined until it
 *  has, null when it could not be asked. */
type Audience = PublicReplyAudience | null | undefined;

/** What sending a public reply will do. It says only what is known: a reply in
 *  a guest's thread emails nobody, and a share link shows it only when that
 *  link allows guest comments. */
function publicReplyHint(
  audience: Audience,
  guestThread: boolean,
  commentSyncProviders: readonly IntegrationProvider[],
): string {
  const trackerNote =
    commentSyncProviders.length > 0
      ? ` Also posts to ${commentSyncProviders.map((p) => PROVIDER_NAME[p]).join(", ")} (edits & deletions stay in Tellfix).`
      : "";
  if (audience === undefined) return `Public. Checking who it reaches…${trackerNote}`;
  if (audience === null) return `Public. Could not check who it reaches.${trackerNote}`;
  const email = guestThread
    ? "Emails neither the guest nor the reporter."
    : audience.reporterEmail
      ? `Emails ${audience.reporterEmail}.`
      : "Does not email the reporter.";
  const link = audience.onShareLink ? "Shown on the share link." : "Not shown on a share link yet.";
  return `Public. ${email} ${link}${trackerNote}`;
}

/** A browser drops focus from a control disabled while it saves. Name the
 *  control as the save starts and it gets focus back once `busy` clears,
 *  unless the person has gone on to something else. */
function useRefocusAfterSave(busy: boolean) {
  const controlRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (busy) return;
    const control = controlRef.current;
    controlRef.current = null;
    if (control?.isConnected && document.activeElement === document.body) control.focus();
  }, [busy]);
  return useCallback((control: HTMLElement | null | undefined) => {
    controlRef.current = control ?? null;
  }, []);
}

/**
 * Lower right-rail tabbed panel for IssueDetailPane:
 * - Discussion tab: 1-level threaded comments, internal/public visibility, @mention autocomplete, resolve/reopen, edit/delete.
 * - Activity tab: triage events and discussion comments in chronological order.
 */
export function IssueDiscussionPanel({
  issue,
  comments,
  commentsLoading = false,
  commentsError = null,
  onRetryComments,
  events,
  eventsLoading = false,
  eventsError = null,
  onRetryEvents,
  members,
  membersLoading = false,
  membersError = null,
  onRetryMembers,
  currentUserId,
  teamAdmin,
  collaborationOn,
  commentSyncProviders = [],
  destinations = [],
  onCommentsChange,
  onSyncRetried,
}: {
  issue: Issue;
  comments: readonly IssueComment[];
  commentsLoading?: boolean;
  commentsError?: string | null;
  onRetryComments?: () => void;
  events: readonly IssueEvent[];
  eventsLoading?: boolean;
  eventsError?: string | null;
  onRetryEvents?: () => void;
  members: readonly TeamMember[];
  membersLoading?: boolean;
  membersError?: string | null;
  onRetryMembers?: () => void;
  currentUserId?: string;
  /** Owners and admins may delete anyone's comment; others only their own. */
  teamAdmin: boolean;
  collaborationOn: boolean;
  /** Trackers linked to this report with comment sync enabled. */
  commentSyncProviders?: readonly IntegrationProvider[];
  /** Project destinations with connection status, used to surface reconnect links on failed syncs. */
  destinations?: readonly ProjectDestination[];
  onCommentsChange: (next: IssueComment[]) => void;
  /** Called after an inline comment sync retry completes so destination health can refresh. */
  onSyncRetried?: () => void;
}) {
  const confirm = useConfirm();
  const { announce } = useLiveAnnouncer();
  const baseId = useId();
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const replyInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [manualTab, setManualTab] = useState<"discussion" | "activity" | null>(null);
  const commentsReady = !commentsLoading && !commentsError;
  const activityCountReady =
    !eventsLoading && (!eventsError || events.length > 0) && (!collaborationOn || commentsReady);
  const defaultTab = collaborationOn && commentsReady && comments.length > 0 ? "discussion" : "activity";
  const effectiveTab = collaborationOn ? (manualTab ?? defaultTab) : "activity";
  const [draft, setDraft] = useState("");
  const [visibility, setVisibility] = useState<CommentVisibility>("internal");
  const [mentionedIds, setMentionedIds] = useState<string[]>([]);
  const [composerMentionState, setComposerMentionState] = useState<MentionMenuState>(INITIAL_MENTION_STATE);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyMentionedIds, setReplyMentionedIds] = useState<Record<string, string[]>>({});
  const [replyMentionState, setReplyMentionState] = useState<Record<string, MentionMenuState>>({});
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const returnToEditButton = useRef(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [retryingSyncKey, setRetryingSyncKey] = useState<string | null>(null);
  const refocusAfterSave = useRefocusAfterSave(busy);
  const refocusAfterRetry = useRefocusAfterSave(retryingSyncKey !== null);
  // A sync retry waits on the tracker while people go on commenting, so what
  // comes back is applied to the comments as they are then.
  const latestComments = useRef(comments);
  useEffect(() => {
    latestComments.current = comments;
  }, [comments]);
  const [error, setError] = useState<string | null>(null);

  const [audience, setAudience] = useState<Audience>(undefined);
  const hintId = useId();

  const composesPublic = visibility === "public" || comments.some((c) => c.visibility === "public");

  /** Asked again as a public box is opened: the share link's settings change
   *  beside this panel, and the reporter may unsubscribe. */
  function loadAudience() {
    api.getPublicReplyAudience(issue.id).then(setAudience, () => setAudience(null));
  }

  useEffect(() => {
    if (!collaborationOn || !composesPublic) return;
    let current = true;
    api.getPublicReplyAudience(issue.id).then(
      (next) => current && setAudience(next),
      () => current && setAudience(null),
    );
    return () => {
      current = false;
    };
  }, [issue.id, collaborationOn, composesPublic]);

  const threads = useMemo(() => {
    const roots = comments.filter((c) => !c.parentCommentId);
    const repliesByParent = new Map<string, IssueComment[]>();
    for (const c of comments) {
      if (!c.parentCommentId) continue;
      const list = repliesByParent.get(c.parentCommentId) ?? [];
      list.push(c);
      repliesByParent.set(c.parentCommentId, list);
    }
    return roots.map((root) => ({
      root,
      replies: repliesByParent.get(root.id) ?? [],
    }));
  }, [comments]);

  const unresolvedCount = useMemo(() => threads.filter((t) => !t.root.resolvedAt).length, [threads]);

  const timeline = useMemo(() => {
    const entries: (IssueEvent | IssueComment)[] = [...events];
    if (collaborationOn) entries.push(...comments);
    return entries.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }, [events, comments, collaborationOn]);

  const composerMention = useMemo(
    () => resolveMentionMenu(draft, members, composerMentionState, busy, visibility === "internal"),
    [draft, members, composerMentionState, busy, visibility],
  );
  const composerListboxId = `${baseId}-composer-mentions`;

  /** Retry goes away as it is pressed. The focus goes to the open tab, or to
   *  the box being typed in, where the next key would otherwise be a shortcut. */
  function retryFrom(retry: (() => void) | undefined, focusNext: () => HTMLElement | null | undefined) {
    return (
      retry &&
      (() => {
        focusNext()?.focus();
        retry();
      })
    );
  }
  const openTab = () => tabsRef.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]');

  function handleDraftChange(next: string) {
    setDraft(next);
    const nextQuery = visibility === "internal" ? activeMentionQuery(next) : null;
    if (nextQuery !== composerMention.query) {
      setComposerMentionState({ query: nextQuery, activeIndex: 0, dismissed: false });
    }
  }

  function insertMention(member: TeamMember) {
    const handle = mentionHandle(member);
    setDraft((prev) => prev.replace(/@([a-zA-Z0-9._-]*)$/, `@${handle} `));
    setMentionedIds((prev) => (prev.includes(member.userId) ? prev : [...prev, member.userId]));
    setComposerMentionState(INITIAL_MENTION_STATE);
    composerRef.current?.focus();
  }

  function handleReplyDraftChange(parentId: string, next: string, isPublic: boolean) {
    const prevQuery = isPublic ? null : activeMentionQuery(replyDrafts[parentId] ?? "");
    setReplyDrafts((prev) => ({ ...prev, [parentId]: next }));
    const nextQuery = isPublic ? null : activeMentionQuery(next);
    if (nextQuery !== prevQuery) {
      setReplyMentionState((prev) => ({
        ...prev,
        [parentId]: { query: nextQuery, activeIndex: 0, dismissed: false },
      }));
    }
  }

  function insertReplyMention(parentId: string, member: TeamMember) {
    const handle = mentionHandle(member);
    setReplyDrafts((prev) => ({
      ...prev,
      [parentId]: (prev[parentId] ?? "").replace(/@([a-zA-Z0-9._-]*)$/, `@${handle} `),
    }));
    setReplyMentionedIds((prev) => {
      const current = prev[parentId] ?? [];
      if (current.includes(member.userId)) return prev;
      return { ...prev, [parentId]: [...current, member.userId] };
    });
    setReplyMentionState((prev) => ({ ...prev, [parentId]: INITIAL_MENTION_STATE }));
    replyInputRefs.current[parentId]?.focus();
  }

  function handleMentionKeyDown(
    e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>,
    draftValue: string,
    menu: ReturnType<typeof resolveMentionMenu>,
    setMenuState: (next: MentionMenuState) => void,
    onSelect: (member: TeamMember) => void,
  ): boolean {
    // With no teammates to pick from, the box says why; Escape puts it away.
    if (
      e.key === "Escape" &&
      menu.query !== null &&
      !menu.dismissed &&
      members.length === 0 &&
      (membersLoading || membersError) &&
      !isComposing(e)
    ) {
      e.preventDefault();
      setMenuState({ query: menu.query, activeIndex: 0, dismissed: true });
      return true;
    }
    // The picker completes the end of the draft, so its keys are the
    // text's own while the caret is elsewhere, with a modifier, or
    // while an IME is composing.
    if (
      !menu.open ||
      e.currentTarget.selectionStart !== draftValue.length ||
      e.currentTarget.selectionEnd !== draftValue.length ||
      e.shiftKey ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      isComposing(e)
    ) {
      return false;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setMenuState({
        query: menu.query,
        activeIndex: (menu.activeIndex + 1) % menu.candidates.length,
        dismissed: false,
      });
      return true;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setMenuState({
        query: menu.query,
        activeIndex: (menu.activeIndex - 1 + menu.candidates.length) % menu.candidates.length,
        dismissed: false,
      });
      return true;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      if (!menu.activeCandidate) return false;
      e.preventDefault();
      onSelect(menu.activeCandidate);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setMenuState({ query: menu.query, activeIndex: 0, dismissed: true });
      return true;
    }
    return false;
  }

  // The Edit button is disabled until the save is through.
  useEffect(() => {
    if (editingId !== null || busy || !returnToEditButton.current) return;
    returnToEditButton.current = false;
    editButtonRef.current?.focus();
  }, [editingId, busy]);

  function startEdit(comment: IssueComment, button: HTMLButtonElement) {
    editButtonRef.current = button;
    setEditingId(comment.id);
    setEditBody(comment.body);
  }

  function closeEdit() {
    returnToEditButton.current = true;
    setEditingId(null);
    setEditBody("");
  }

  async function escapeEdit(commentId: string) {
    const saved = comments.find((c) => c.id === commentId)?.body ?? "";
    const discard =
      editBody.trim() === saved.trim() ||
      (await confirm({
        title: "Discard your changes?",
        description: "This edit hasn't been saved.",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
        tone: "destructive",
      }));
    if (discard) closeEdit();
  }

  function handleEditKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>, commentId: string) {
    if (isComposing(e)) return;
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      if (editBody.trim() && !busy) void saveEdit(commentId);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (!busy) void escapeEdit(commentId);
    }
  }

  async function postRootComment() {
    const body = draft.trim();
    if (!body || busy) return;
    // The first comment changes the default tab. Keep the tab we posted from.
    setManualTab(effectiveTab);
    refocusAfterSave(composerRef.current);
    setBusy(true);
    setError(null);
    try {
      const mentioned = visibility === "internal" ? mentionsInBody(body, mentionedIds, members) : [];
      const created = await api.createIssueComment(issue.id, {
        body,
        visibility,
        mentionedUserIds: mentioned.length > 0 ? mentioned : undefined,
      });
      onCommentsChange([...latestComments.current, created]);
      setDraft("");
      setMentionedIds([]);
      setComposerMentionState(INITIAL_MENTION_STATE);
      setVisibility("internal");
      announce(visibility === "public" ? "Public reply posted" : "Comment posted", "polite");
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function postReply(parentId: string) {
    const body = (replyDrafts[parentId] ?? "").trim();
    if (!body || busy) return;
    refocusAfterSave(replyInputRefs.current[parentId]);
    setBusy(true);
    setError(null);
    try {
      const mentioned = mentionsInBody(body, replyMentionedIds[parentId] ?? [], members);
      const created = await api.createIssueComment(issue.id, {
        body,
        parentCommentId: parentId,
        mentionedUserIds: mentioned.length > 0 ? mentioned : undefined,
      });
      onCommentsChange([...latestComments.current, created]);
      setReplyDrafts((prev) => ({ ...prev, [parentId]: "" }));
      setReplyMentionedIds((prev) => ({ ...prev, [parentId]: [] }));
      setReplyMentionState((prev) => ({ ...prev, [parentId]: INITIAL_MENTION_STATE }));
      announce(created.visibility === "public" ? "Public reply posted" : "Reply posted", "polite");
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleResolve(comment: IssueComment, button: HTMLButtonElement) {
    if (busy) return;
    refocusAfterSave(button);
    setBusy(true);
    setError(null);
    try {
      const nextResolved = !comment.resolvedAt;
      const updated = await api.resolveIssueComment(issue.id, comment.id, nextResolved);
      onCommentsChange(comments.map((c) => (c.id === updated.id ? updated : c)));
      announce(nextResolved ? "Thread resolved" : "Thread reopened", "polite");
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(commentId: string) {
    const body = editBody.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updateIssueComment(issue.id, commentId, { body });
      onCommentsChange(comments.map((c) => (c.id === updated.id ? updated : c)));
      const isReply = Boolean(updated.parentCommentId ?? comments.find((c) => c.id === commentId)?.parentCommentId);
      announce(isReply ? "Reply updated" : "Comment updated", "polite");
      // Unless they have gone on to something else while it saved.
      const stayed = document.activeElement === document.body || editorRef.current?.contains(document.activeElement);
      closeEdit();
      returnToEditButton.current = Boolean(stayed);
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function retryCommentSync(commentId: string, destinationId: string, button: HTMLButtonElement) {
    if (busy || retryingSyncKey !== null) return;
    const key = `${commentId}:${destinationId}`;
    refocusAfterRetry(button);
    setRetryingSyncKey(key);
    setError(null);
    try {
      const updated = await api.retryIssueCommentSync(issue.id, commentId, destinationId);
      const sync = updated.outboundSyncs?.find((s) => s.destinationId === destinationId);
      // The notice and its button are about to go: the focus moves to the tab.
      if (sync?.status !== "failed") refocusAfterRetry(openTab());
      onCommentsChange(latestComments.current.map((c) => (c.id === updated.id ? updated : c)));
      onSyncRetried?.();
      if (sync && sync.status !== "pending") {
        const name = PROVIDER_NAME[sync.provider];
        announce(
          sync.status === "synced" ? `Comment synced to ${name}` : `Comment failed to sync to ${name}`,
          "polite",
        );
      }
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setRetryingSyncKey(null);
    }
  }

  function requestDeleteComment(comment: IssueComment, replyCount = 0) {
    if (busy) return;
    const isReply = Boolean(comment.parentCommentId);
    const title = isReply ? "Delete this reply?" : replyCount > 0 ? "Delete this thread?" : "Delete this comment?";
    const description = isReply
      ? "This permanently deletes this reply. This cannot be undone."
      : replyCount > 0
        ? `This permanently deletes this comment and its ${replyCount === 1 ? "1 reply" : `${replyCount} replies`}. This cannot be undone.`
        : "This permanently deletes this comment. This cannot be undone.";
    const confirmLabel = isReply ? "Delete reply" : replyCount > 0 ? "Delete thread" : "Delete comment";
    void confirm({
      title,
      description,
      confirmLabel,
      busyLabel: "Deleting…",
      tone: "destructive",
      onConfirm: async () => {
        setError(null);
        await api.deleteIssueComment(issue.id, comment.id);
        onCommentsChange(comments.filter((c) => c.id !== comment.id && c.parentCommentId !== comment.id));
        if (editingId === comment.id || comments.some((c) => c.id === editingId && c.parentCommentId === comment.id)) {
          setEditingId(null);
          setEditBody("");
        }
        announce(isReply ? "Reply deleted" : replyCount > 0 ? "Thread deleted" : "Comment deleted", "polite");
      },
    });
  }

  return (
    <section aria-label="Discussion and activity" className="mb-6">
      <Tabs value={effectiveTab} onValueChange={(next) => setManualTab(next as "discussion" | "activity")}>
        <div className="mb-3 flex items-center gap-1">
          <TabsList ref={tabsRef} aria-label="Discussion and activity" className="flex-nowrap gap-1">
            {collaborationOn && (
              <TabsTrigger
                value="discussion"
                className="h-auto rounded-none border-b-2 border-transparent px-2.5 py-1.5 text-sm text-muted hover:bg-transparent hover:text-emphasis data-[state=active]:border-current data-[state=active]:bg-transparent data-[state=active]:font-normal data-[state=active]:text-emphasis"
              >
                Discussion {commentsReady && <span className="text-xs tabular-nums">{comments.length}</span>}
              </TabsTrigger>
            )}
            <TabsTrigger
              value="activity"
              className="h-auto rounded-none border-b-2 border-transparent px-2.5 py-1.5 text-sm text-muted hover:bg-transparent hover:text-emphasis data-[state=active]:border-current data-[state=active]:bg-transparent data-[state=active]:font-normal data-[state=active]:text-emphasis"
            >
              Activity {activityCountReady && <span className="text-xs tabular-nums">{timeline.length + 1}</span>}
            </TabsTrigger>
          </TabsList>
          {collaborationOn && effectiveTab === "discussion" && commentsReady && unresolvedCount > 0 && (
            <span className="ml-auto text-xs text-muted tabular-nums">{unresolvedCount} open</span>
          )}
        </div>

        {collaborationOn && (
          <TabsContent value="discussion" className="space-y-3">
            {commentsLoading && comments.length === 0 ? (
              <StatusBanner variant="status" className="px-1 py-2 text-xs text-muted">
                Loading discussion...
              </StatusBanner>
            ) : commentsError && comments.length === 0 ? (
              <div className="rounded-xl bg-elevated px-4 py-3">
                <InlineRetryError
                  message={`Couldn't load discussion: ${commentsError}`}
                  onRetry={retryFrom(onRetryComments, openTab)}
                />
              </div>
            ) : threads.length === 0 ? (
              <div className="rounded-xl bg-elevated px-4 py-5 text-center">
                <MessageSquare className="mx-auto mb-1.5 size-4 text-muted" aria-hidden />
                <p className="text-xs text-muted">No discussion yet. Mention a teammate with @ to loop them in.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {threads.map(({ root, replies }) => {
                  const resolved = Boolean(root.resolvedAt);
                  const authorLabel = commentAuthorLabel(root);
                  const isGuest = Boolean(root.guestName);
                  const isPublic = root.visibility === "public";
                  const isAuthor = currentUserId !== undefined && root.authorId === currentUserId;
                  const replyDraft = replyDrafts[root.id] ?? "";
                  const replyMention = resolveMentionMenu(
                    replyDraft,
                    members,
                    replyMentionState[root.id] ?? INITIAL_MENTION_STATE,
                    busy,
                    !isPublic,
                  );
                  const replyListboxId = `${baseId}-reply-mentions-${root.id}`;
                  return (
                    <div
                      key={root.id}
                      className={cn("rounded-xl bg-elevated p-3.5 space-y-2.5", resolved && "opacity-75")}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            aria-hidden
                            className="grid size-6 shrink-0 place-items-center rounded-md bg-background text-xs font-bold text-emphasis"
                          >
                            {initials(
                              root.externalAuthorName ?? root.guestName ?? root.author?.name,
                              root.guestEmail ?? root.author?.email,
                            )}
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-xs font-bold text-emphasis" title={authorLabel}>
                                {authorLabel}
                              </span>
                              {root.externalProvider && (
                                <span
                                  title={`Synced from ${PROVIDER_NAME[root.externalProvider]}`}
                                  className="inline-flex items-center gap-1 rounded-sm bg-background px-1.5 py-0.5 text-xs text-muted"
                                >
                                  <ProviderMark provider={root.externalProvider} className="size-3 shrink-0" />
                                  <span>{PROVIDER_NAME[root.externalProvider]}</span>
                                </span>
                              )}
                              {isGuest ? (
                                <span className="rounded-sm bg-background px-1.5 py-0.5 text-xs text-emphasis">
                                  Guest
                                </span>
                              ) : isPublic ? (
                                <span className="rounded-sm bg-background px-1.5 py-0.5 text-xs text-emphasis">
                                  Public reply
                                </span>
                              ) : null}
                            </div>
                            <span className="block text-xs text-muted">
                              {isGuest && root.guestEmail ? `${root.guestEmail} · ` : ""}
                              {timeAgo(root.createdAt)}
                            </span>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={(e) => void toggleResolve(root, e.currentTarget)}
                            aria-label={resolved ? "Reopen thread" : "Resolve thread"}
                            className="inline-flex min-h-6 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:text-muted disabled:opacity-60"
                          >
                            {resolved ? (
                              <>
                                <RotateCcw className="size-3" aria-hidden />
                                Reopen
                              </>
                            ) : (
                              <>
                                <CircleCheck className="size-3" aria-hidden />
                                Resolve
                              </>
                            )}
                          </button>
                          {isAuthor && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              disabled={busy}
                              onClick={(e) => startEdit(root, e.currentTarget)}
                              aria-label="Edit comment"
                              className="rounded-md text-muted"
                            >
                              <Pencil className="size-3" />
                            </Button>
                          )}
                          {(isAuthor || teamAdmin) && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              disabled={busy}
                              onClick={() => requestDeleteComment(root, replies.length)}
                              aria-label="Delete thread"
                              className="rounded-md text-muted hover:text-error"
                            >
                              <Trash2 className="size-3" />
                            </Button>
                          )}
                        </div>
                      </div>

                      {editingId === root.id ? (
                        <div ref={editorRef} className="space-y-2">
                          <CommentEditBox
                            label="Edit comment"
                            value={editBody}
                            busy={busy}
                            onChange={setEditBody}
                            onKeyDown={(e) => handleEditKeyDown(e, root.id)}
                            className="bg-background"
                          />
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              disabled={busy || !editBody.trim()}
                              onClick={() => void saveEdit(root.id)}
                            >
                              <Check className="size-3" /> Save
                            </Button>
                            <Button size="sm" variant="ghost" disabled={busy} onClick={closeEdit}>
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <CommentBody body={root.body} />
                          <CommentSyncFailures
                            comment={root}
                            projectId={issue.projectId}
                            destinations={destinations}
                            retryingSyncKey={retryingSyncKey}
                            disabled={busy}
                            onRetry={(...args) => void retryCommentSync(...args)}
                          />
                        </>
                      )}

                      {resolved && (
                        <p className="text-xs text-muted">
                          Resolved{root.resolvedByUser?.name ? ` by ${root.resolvedByUser.name}` : ""}
                        </p>
                      )}

                      {replies.length > 0 && (
                        <div className="space-y-2 pl-3">
                          {replies.map((reply) => {
                            const replyAuthor = commentAuthorLabel(reply);
                            const isReplyGuest = Boolean(reply.guestName);
                            const isReplyAuthor = currentUserId !== undefined && reply.authorId === currentUserId;
                            return (
                              <div key={reply.id} className="rounded-lg bg-background p-2.5 space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs font-bold text-emphasis">
                                    <span className="truncate" title={replyAuthor}>
                                      {replyAuthor}
                                    </span>
                                    {isReplyGuest ? (
                                      <span className="rounded-sm bg-elevated px-1.5 py-0.5 text-xs font-normal text-emphasis">
                                        Guest
                                      </span>
                                    ) : reply.visibility === "public" ? (
                                      <span className="rounded-sm bg-elevated px-1.5 py-0.5 text-xs font-normal text-emphasis">
                                        Public reply
                                      </span>
                                    ) : null}
                                    <span className="font-normal text-muted">{timeAgo(reply.createdAt)}</span>
                                  </span>
                                  <div className="flex shrink-0 items-center gap-1">
                                    {isReplyAuthor && (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        disabled={busy}
                                        onClick={(e) => startEdit(reply, e.currentTarget)}
                                        aria-label="Edit reply"
                                        className="rounded-md text-muted"
                                      >
                                        <Pencil className="size-3" />
                                      </Button>
                                    )}
                                    {(isReplyAuthor || teamAdmin) && (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        disabled={busy}
                                        onClick={() => requestDeleteComment(reply)}
                                        aria-label="Delete reply"
                                        className="rounded-md text-muted hover:text-error"
                                      >
                                        <Trash2 className="size-3" />
                                      </Button>
                                    )}
                                  </div>
                                </div>
                                {editingId === reply.id ? (
                                  <div ref={editorRef} className="space-y-2">
                                    <CommentEditBox
                                      label="Edit reply"
                                      value={editBody}
                                      busy={busy}
                                      onChange={setEditBody}
                                      onKeyDown={(e) => handleEditKeyDown(e, reply.id)}
                                      className="bg-elevated"
                                    />
                                    <div className="flex items-center gap-1.5">
                                      <Button
                                        size="sm"
                                        disabled={busy || !editBody.trim()}
                                        onClick={() => void saveEdit(reply.id)}
                                      >
                                        Save
                                      </Button>
                                      <Button size="sm" variant="ghost" disabled={busy} onClick={closeEdit}>
                                        Cancel
                                      </Button>
                                    </div>
                                  </div>
                                ) : (
                                  <>
                                    <CommentBody body={reply.body} />
                                    <CommentSyncFailures
                                      comment={reply}
                                      projectId={issue.projectId}
                                      destinations={destinations}
                                      retryingSyncKey={retryingSyncKey}
                                      disabled={busy}
                                      onRetry={(...args) => void retryCommentSync(...args)}
                                    />
                                  </>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void postReply(root.id);
                        }}
                        className={isPublic ? "space-y-2 pl-3" : "space-y-1.5 pl-3"}
                      >
                        {isPublic ? (
                          <>
                            <input
                              ref={(el) => {
                                replyInputRefs.current[root.id] = el;
                              }}
                              value={replyDraft}
                              onChange={(e) => handleReplyDraftChange(root.id, e.target.value, true)}
                              placeholder="Reply publicly…"
                              aria-label="Reply publicly to thread"
                              aria-describedby={`${hintId}-${root.id}`}
                              onFocus={loadAudience}
                              disabled={busy}
                              className="w-full min-w-0 flex-1 rounded-md border border-interactive bg-background px-2.5 py-1 text-xs text-emphasis focus-ring placeholder:text-muted"
                            />
                            <div className="flex items-center justify-between gap-2">
                              <span id={`${hintId}-${root.id}`} className="min-w-0 wrap-anywhere text-xs text-muted">
                                {publicReplyHint(audience, isGuest, isGuest ? [] : commentSyncProviders)}
                              </span>
                              <Button type="submit" size="sm" disabled={busy || !replyDraft.trim()}>
                                Send reply
                              </Button>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="flex items-center gap-1.5">
                              <input
                                ref={(el) => {
                                  replyInputRefs.current[root.id] = el;
                                }}
                                value={replyDraft}
                                onChange={(e) => handleReplyDraftChange(root.id, e.target.value, false)}
                                onKeyDown={(e) => {
                                  const picked = handleMentionKeyDown(
                                    e,
                                    replyDraft,
                                    replyMention,
                                    (next) => setReplyMentionState((prev) => ({ ...prev, [root.id]: next })),
                                    (member) => insertReplyMention(root.id, member),
                                  );
                                  // Enter would send the half-typed mention.
                                  if (!picked && e.key === "Enter" && replyMention.open && !isComposing(e)) {
                                    e.preventDefault();
                                  }
                                }}
                                placeholder="Reply to thread…"
                                aria-label="Reply to thread"
                                aria-autocomplete="list"
                                aria-controls={replyMention.open ? replyListboxId : undefined}
                                aria-activedescendant={
                                  replyMention.activeCandidate
                                    ? mentionOptionId(replyListboxId, replyMention.activeCandidate.userId)
                                    : undefined
                                }
                                disabled={busy}
                                className="min-w-0 flex-1 rounded-md border border-interactive bg-background px-2.5 py-1 text-xs text-emphasis focus-ring placeholder:text-muted"
                              />
                              <button
                                type="submit"
                                disabled={busy || !replyDraft.trim()}
                                aria-label="Send reply"
                                className="grid size-7 shrink-0 place-items-center rounded-md border border-interactive text-muted focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted disabled:opacity-60"
                              >
                                <Send className="size-3" />
                              </button>
                            </div>
                            <MentionPopover
                              id={replyListboxId}
                              menu={replyMention}
                              membersEmpty={members.length === 0}
                              membersLoading={membersLoading}
                              membersError={membersError}
                              onRetryMembers={retryFrom(onRetryMembers, () => replyInputRefs.current[root.id])}
                              onHover={(index) =>
                                setReplyMentionState((prev) => ({
                                  ...prev,
                                  [root.id]: { query: replyMention.query, activeIndex: index, dismissed: false },
                                }))
                              }
                              onSelect={(member) => insertReplyMention(root.id, member)}
                            />
                          </>
                        )}
                      </form>
                    </div>
                  );
                })}
              </div>
            )}
            {commentsError && comments.length > 0 && (
              <InlineRetryError
                message={`Couldn't load discussion: ${commentsError}`}
                onRetry={retryFrom(onRetryComments, openTab)}
              />
            )}
          </TabsContent>
        )}

        <TabsContent value="activity" className="space-y-2">
          <ol aria-label="Report activity" className="space-y-2 px-1 text-xs">
            <li className="flex items-baseline justify-between gap-3">
              <span className="text-default">Reported</span>
              <span className="shrink-0 text-xs text-muted">{timeAgo(issue.createdAt)}</span>
            </li>
            {timeline.map((entry) =>
              "kind" in entry ? (
                <li key={`event-${entry.id}`} className="flex items-baseline justify-between gap-3">
                  <span className="text-default">{describeEvent(entry)}</span>
                  <time dateTime={entry.createdAt} className="shrink-0 text-xs text-muted">
                    {timeAgo(entry.createdAt)}
                  </time>
                </li>
              ) : (
                <li key={`comment-${entry.id}`} className="space-y-1 rounded-lg bg-elevated p-2.5">
                  <div className="flex items-baseline justify-between gap-3 text-muted">
                    <span className="inline-flex flex-wrap items-center gap-1.5 wrap-anywhere">
                      {entry.externalProvider ? (
                        <>
                          <ProviderMark provider={entry.externalProvider} className="size-3 shrink-0" />
                          <span>
                            {PROVIDER_NAME[entry.externalProvider]} · {entry.externalAuthorName ?? "External user"}
                          </span>
                        </>
                      ) : (
                        <span>
                          {commentTagLabel(entry)} · {commentAuthorLabel(entry)}
                        </span>
                      )}
                    </span>
                    <time dateTime={entry.createdAt} className="shrink-0">
                      {timeAgo(entry.createdAt)}
                    </time>
                  </div>
                  <CommentBody body={entry.body} />
                </li>
              ),
            )}
          </ol>
          {eventsLoading && events.length === 0 && (
            <StatusBanner variant="status" className="px-1 text-xs text-muted">
              Loading activity...
            </StatusBanner>
          )}
          {eventsError && (
            <InlineRetryError
              message={`Couldn't load activity: ${eventsError}`}
              onRetry={retryFrom(onRetryEvents, openTab)}
              className="px-1"
            />
          )}
          {collaborationOn && commentsLoading && comments.length === 0 && (
            <StatusBanner variant="status" className="px-1 text-xs text-muted">
              Loading discussion...
            </StatusBanner>
          )}
          {collaborationOn && commentsError && (
            <InlineRetryError
              message={`Couldn't load discussion: ${commentsError}`}
              onRetry={retryFrom(onRetryComments, openTab)}
              className="px-1"
            />
          )}
        </TabsContent>
      </Tabs>

      {collaborationOn && (
        <div className="mt-3 space-y-2">
          {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void postRootComment();
            }}
            className="rounded-xl bg-elevated p-3 space-y-2"
          >
            <RadioGroup
              aria-label="Comment visibility"
              value={visibility}
              busy={busy}
              onValueChange={(next) => {
                setVisibility(next);
                // the first time, the effect above asks
                if (next === "public" && audience !== undefined) loadAudience();
              }}
              className="flex gap-1"
            >
              {(["internal", "public"] as const).map((option) => (
                <RadioGroupItem
                  key={option}
                  value={option}
                  data-label={option === "internal" ? "Internal" : "Public reply"}
                  className="bold-width rounded-md px-2 py-1 text-xs text-muted hover:bg-interactive-hover hover:text-emphasis data-[state=checked]:bg-background data-[state=checked]:font-bold data-[state=checked]:text-emphasis"
                >
                  {option === "internal" ? "Internal" : "Public reply"}
                </RadioGroupItem>
              ))}
            </RadioGroup>
            <textarea
              ref={composerRef}
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value)}
              onFocus={visibility === "public" ? loadAudience : undefined}
              aria-describedby={hintId}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  if (draft.trim() && !busy) {
                    e.preventDefault();
                    void postRootComment();
                  }
                  return;
                }
                handleMentionKeyDown(e, draft, composerMention, setComposerMentionState, insertMention);
              }}
              // no role="combobox" or aria-expanded: a textarea may not take them
              aria-autocomplete="list"
              aria-controls={composerMention.open ? composerListboxId : undefined}
              aria-activedescendant={
                composerMention.activeCandidate
                  ? mentionOptionId(composerListboxId, composerMention.activeCandidate.userId)
                  : undefined
              }
              rows={2}
              disabled={busy}
              placeholder={
                visibility === "public" ? "Write a public reply…" : "New comment… Use @ to mention teammates"
              }
              aria-label={visibility === "public" ? "Public reply" : "New comment"}
              className="w-full resize-none rounded-lg border border-interactive bg-background p-2 text-xs text-emphasis focus-ring placeholder:text-muted"
            />
            <MentionPopover
              id={composerListboxId}
              menu={composerMention}
              membersEmpty={members.length === 0}
              membersLoading={membersLoading}
              membersError={membersError}
              onRetryMembers={retryFrom(onRetryMembers, () => composerRef.current)}
              onHover={(index) =>
                setComposerMentionState({ query: composerMention.query, activeIndex: index, dismissed: false })
              }
              onSelect={insertMention}
            />
            <div className="flex items-center justify-between gap-2">
              <span id={hintId} className="min-w-0 wrap-anywhere text-xs text-muted">
                {visibility === "public"
                  ? publicReplyHint(audience, false, commentSyncProviders)
                  : "Internal only · Cmd/Ctrl + Enter to post"}
              </span>
              <Button type="submit" size="sm" disabled={busy || !draft.trim()}>
                {visibility === "public" ? "Send reply" : "Post"}
              </Button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
