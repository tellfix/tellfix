import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useParams, useSearchParams } from "react-router";
import { CheckCircle2, ChevronUp, Lightbulb, MessageSquare, X } from "lucide-react";
import type {
  FeatureStatus,
  PublicFeature,
  PublicFeatureComment,
  PublicPortal as PublicPortalData,
  PublicVoteResult,
} from "@tellfix/shared";

import { EmptyState } from "../components/EmptyState";
import { FeatureStatusBadge } from "../components/FeatureStatusBadge";
import { Button } from "../components/ui/button";
import { FormField } from "../components/ui/form-field";
import { Input } from "../components/ui/input";
import { LoadError } from "../components/ui/load-error";
import { Loading } from "../components/ui/loading";
import { StatusBanner } from "../components/ui/status-banner";
import { FilterToggleGroup, FilterToggleItem } from "../components/ui/toggle-group";
import { ApiError, api } from "../lib/api";
import {
  FEATURE_FILTERS,
  type FeatureFilterKey,
  isOpen,
  parseFeatureFilter,
  ROADMAP_STATUSES,
  updateFeatureFilter,
} from "../lib/feature";
import { usePageTitle } from "../lib/page-title";
import { useMediaQuery } from "../lib/use-media-query";
import { useModalFocus } from "../lib/use-modal-focus";
import { cn, timeAgo } from "../lib/utils";

const VOTER_STORAGE_KEY = "tellfix:portal-voter";
const EMAIL_STORAGE_KEY = "tellfix:portal-email";
const NAME_STORAGE_KEY = "tellfix:portal-name";
const EMAIL_STORAGE_DEBOUNCE_MS = 300;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EMPTY_FEATURES: PublicFeature[] = [];
/** Where the voting list has room for a feature's comments beside it (Tailwind's `lg`). */
const WIDE = "(min-width: 1024px)";

type PortalView = "voting" | "roadmap";
type SortMode = "demand" | "recent";

function parsePortalView(params: URLSearchParams): PortalView {
  return params.get("view") === "roadmap" ? "roadmap" : "voting";
}

function parseSortMode(params: URLSearchParams): SortMode {
  return params.get("sort") === "recent" ? "recent" : "demand";
}

/** The address new upvotes carry, and the portal whose earlier upvotes Save
 *  has offered it to as well: only there may the page say so. */
interface SavedEmail {
  address: string;
  appliedTo: string | null;
}

function formatVoteError(err: unknown): string {
  if (err instanceof ApiError && err.status === 429 && err.body.code !== "vote_cap") {
    return "You are voting too quickly. Please wait a moment and try again.";
  }
  return (err as Error).message;
}

/** This browser's voter id. Where storage is blocked it is a new one, kept
 *  for as long as the page is open: never one other visitors share. */
function getOrCreateVoterId(): string {
  const created =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `v-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
  try {
    const existing = localStorage.getItem(VOTER_STORAGE_KEY);
    if (existing && existing.length >= 8) return existing;
    localStorage.setItem(VOTER_STORAGE_KEY, created);
  } catch {
    // Storage is blocked: this page keeps the id in memory.
  }
  return created;
}

function readStoredValue(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeStoredValue(key: string, value: string): void {
  try {
    if (value.trim()) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Ignore storage errors in private browsing modes.
  }
}

const NotificationEmailSection = memo(function NotificationEmailSection({
  currentEmail,
  savedEmail,
  applied,
  hasVotes,
  saving,
  voting,
  error,
  onChange,
  onBlur,
  onSave,
  onClear,
}: {
  /** Read when this mounts, so a remount shows the address votes would send. */
  currentEmail: () => string;
  savedEmail: SavedEmail | null;
  /** Save has offered `savedEmail` to this portal's earlier upvotes. */
  applied: boolean;
  hasVotes: boolean;
  saving: boolean;
  /** A vote is on its way: Save would send that feature's old state. */
  voting: boolean;
  error: string | null;
  onChange: (next: string) => void;
  onBlur: () => void;
  onSave: () => Promise<string | null>;
  onClear: () => void;
}) {
  const [email, setEmail] = useState(currentEmail);
  const inUse = savedEmail && email.trim().toLowerCase() === savedEmail.address ? savedEmail : null;

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const saved = await onSave();
    if (saved !== null) setEmail(saved);
  }

  function handleClear() {
    setEmail("");
    onClear();
  }

  return (
    <section className="mt-6 rounded-xl bg-elevated px-4 py-3.5">
      <FormField
        id="portal-voter-email"
        layout="inline"
        label="Get notified when features ship"
        labelClassName="font-bold"
        hint={
          inUse ? (
            // A vote keeps the first email it was given, and the server never
            // says which one that is, so nothing here may claim to know.
            <span role="status" className="text-default">
              {applied && hasVotes
                ? `Saved. We'll email ${inUse.address} when features you upvote ship. Upvotes that already had an email keep it.`
                : `New upvotes will use ${inUse.address}.${hasVotes ? " Save to add it to earlier ones too." : ""}`}
            </span>
          ) : (
            "Optional. Add your email to hear once when a feature you upvote ships. Removing an upvote removes its email."
          )
        }
        error={error}
      >
        {(control) => (
          <form
            onSubmit={handleSubmit}
            noValidate
            className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap"
          >
            <Input
              {...control}
              type="email"
              autoComplete="email"
              value={email}
              // Not disabled: that would drop the focus of whoever pressed Enter.
              readOnly={saving}
              onChange={(e) => {
                const next = e.target.value;
                setEmail(next);
                onChange(next);
              }}
              onBlur={onBlur}
              placeholder="you@example.com"
              className="w-full sm:w-64 bg-background"
            />
            <Button type="submit" disabled={saving || voting}>
              Save
            </Button>
            {(email.length > 0 || savedEmail !== null) && (
              <Button type="button" variant="ghost" disabled={saving} onClick={handleClear}>
                Clear
              </Button>
            )}
          </form>
        )}
      </FormField>
    </section>
  );
});

/** Keeps search engines out, as on a shared report. React hoists it into
 *  <head> while the page is shown. */
function PortalHead() {
  return <meta name="robots" content="noindex, nofollow" />;
}

/** Without `branded` the project's name stands where Tellfix's would. */
function PortalBrand({ projectName, branded }: { projectName?: string; branded: boolean }) {
  return (
    <div className="mb-6 flex items-center justify-between gap-3">
      <div className="flex min-h-5 items-center gap-2">
        {branded ? (
          <>
            <img src="/assets/tellfix-logo.png" alt="" className="h-5 w-5 object-contain" width={20} height={20} />
            <span className="text-sm font-bold tracking-tight text-emphasis">tellfix</span>
            {projectName && <span className="text-xs text-muted">· {projectName}</span>}
          </>
        ) : (
          projectName && <span className="text-sm font-bold tracking-tight text-emphasis">{projectName}</span>
        )}
      </div>
      <span className="text-xs text-muted">Public roadmap</span>
    </div>
  );
}

function UpvoteButton({
  feature,
  pending,
  onVote,
}: {
  feature: PublicFeature;
  pending: boolean;
  onVote: (feature: PublicFeature) => void;
}) {
  const countLabel = feature.demandCount === 1 ? "vote" : "votes";
  return (
    <button
      type="button"
      disabled={pending}
      aria-pressed={feature.voted}
      aria-label={
        feature.voted
          ? `${feature.demandCount} ${countLabel}, remove vote for ${feature.title}`
          : `${feature.demandCount} ${countLabel}, upvote ${feature.title}`
      }
      onClick={() => onVote(feature)}
      className={cn(
        "flex w-14 shrink-0 flex-col items-center justify-center rounded-lg py-1.5 text-xs focus-ring disabled:cursor-not-allowed disabled:inset-ring disabled:inset-ring-(--border-default) disabled:bg-elevated disabled:text-muted",
        feature.voted
          ? "bg-brand font-bold text-on-brand"
          : "bg-background text-emphasis enabled:hover:bg-interactive-hover",
      )}
    >
      <ChevronUp className="h-3.5 w-3.5" aria-hidden />
      <span className="tabular-nums text-sm font-bold leading-tight">{feature.demandCount}</span>
    </button>
  );
}

const VotingRow = memo(function VotingRow({
  feature,
  pending,
  allowComments,
  selected,
  onVote,
  onSelect,
}: {
  feature: PublicFeature;
  pending: boolean;
  allowComments: boolean;
  selected: boolean;
  onVote: (feature: PublicFeature) => void;
  onSelect: (feature: PublicFeature) => void;
}) {
  const commentLabel = `${feature.commentCount} ${feature.commentCount === 1 ? "comment" : "comments"}`;
  return (
    <div
      className={cn("flex items-start gap-4 rounded-xl px-4 py-3.5", selected ? "bg-interactive-hover" : "bg-elevated")}
    >
      <UpvoteButton feature={feature} pending={pending} onVote={onVote} />
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {allowComments ? (
            <button
              type="button"
              onClick={() => onSelect(feature)}
              aria-expanded={selected}
              className="min-w-0 text-left focus-ring rounded-sm"
            >
              <h3 className="text-sm font-bold text-emphasis hover:underline underline-offset-4">{feature.title}</h3>
            </button>
          ) : (
            <h3 className="text-sm font-bold text-emphasis">{feature.title}</h3>
          )}
          <FeatureStatusBadge status={feature.status} />
        </div>
        {feature.description && (
          <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-default">
            {feature.description}
          </p>
        )}
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>Updated {timeAgo(feature.updatedAt)}</span>
          {allowComments && (
            <>
              <span aria-hidden>·</span>
              <button
                type="button"
                onClick={() => onSelect(feature)}
                className="inline-flex items-center gap-1 rounded-sm text-muted focus-ring hover:text-emphasis"
              >
                <MessageSquare className="h-3 w-3" aria-hidden />
                <span className="tabular-nums">{commentLabel}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
});

const RoadmapCard = memo(function RoadmapCard({
  feature,
  pending,
  allowComments,
  selected,
  onVote,
  onSelect,
}: {
  feature: PublicFeature;
  pending: boolean;
  allowComments: boolean;
  selected: boolean;
  onVote: (feature: PublicFeature) => void;
  onSelect: (feature: PublicFeature) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const descriptionRef = useRef<HTMLParagraphElement>(null);
  // Line breaks only show once it is expanded, so they count as cut off too.
  const collapsible = expanded || clamped || Boolean(feature.description?.includes("\n"));

  // What fits in three lines depends on the column, so it is measured.
  useLayoutEffect(() => {
    const el = descriptionRef.current;
    if (!el || expanded) return;
    const measure = () => setClamped(el.scrollHeight > el.clientHeight);
    measure();
    const size = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    size?.observe(el);
    return () => size?.disconnect();
  }, [expanded, feature.description]);

  const commentLabel = `${feature.commentCount} ${feature.commentCount === 1 ? "comment" : "comments"}`;
  return (
    <div className={cn("flex items-start gap-3 rounded-xl p-3.5", selected ? "bg-interactive-hover" : "bg-elevated")}>
      <UpvoteButton feature={feature} pending={pending} onVote={onVote} />
      <div className="min-w-0 flex-1">
        {allowComments ? (
          <button
            type="button"
            onClick={() => onSelect(feature)}
            aria-expanded={selected}
            className="min-w-0 text-left focus-ring rounded-sm"
          >
            <h3 className="text-sm font-bold text-emphasis hover:underline underline-offset-4">{feature.title}</h3>
          </button>
        ) : (
          <h3 className="text-sm font-bold text-emphasis">{feature.title}</h3>
        )}
        {feature.description && (
          <p
            ref={descriptionRef}
            className={cn(
              "mt-1 wrap-anywhere text-xs leading-relaxed text-default",
              expanded ? "whitespace-pre-wrap" : "line-clamp-3",
            )}
            title={expanded ? undefined : feature.description}
          >
            {feature.description}
          </p>
        )}
        {(collapsible || allowComments) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            {collapsible && (
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded((prev) => !prev)}
                className="text-xs text-emphasis underline underline-offset-4 hover:text-default focus-ring"
              >
                {expanded ? "Show less" : "Show more"}
              </button>
            )}
            {allowComments && (
              <button
                type="button"
                onClick={() => onSelect(feature)}
                className="inline-flex items-center gap-1 rounded-sm text-xs text-muted focus-ring hover:text-emphasis"
              >
                <MessageSquare className="h-3 w-3" aria-hidden />
                <span className="tabular-nums">{commentLabel}</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

function SuggestIdeaModal({
  slug,
  projectName,
  initialEmail,
  onClose,
}: {
  slug: string;
  projectName: string;
  initialEmail: () => string;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [guestName, setGuestName] = useState(() => readStoredValue(NAME_STORAGE_KEY));
  const [guestEmail, setGuestEmail] = useState(initialEmail);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  useModalFocus({
    dialogRef,
    initialRef: titleInputRef,
    onEscape: () => {
      if (!submitting) onClose();
    },
  });

  async function handleSubmit(e: React.SubmitEvent) {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError("Please enter a title for your idea.");
      return;
    }
    const cleanEmail = guestEmail.trim().toLowerCase();
    if (cleanEmail && !EMAIL_PATTERN.test(cleanEmail)) {
      setError("Enter a valid email address or leave it blank.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.submitPortalIdea(slug, {
        title: cleanTitle,
        description: description.trim() || null,
        guestName: guestName.trim() || null,
        guestEmail: cleanEmail || null,
      });
      if (guestName.trim()) writeStoredValue(NAME_STORAGE_KEY, guestName.trim());
      setSubmitted(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError("Too many submissions right now. Please wait a moment and try again.");
      } else {
        setError((err as Error).message);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="w-full max-w-lg rounded-xl bg-elevated p-6 shadow-3xl focus-ring-none"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id={titleId} className="text-lg font-bold tracking-tight text-emphasis">
              Suggest an idea
            </h2>
            <p className="mt-1 text-xs text-muted">Share a feature request with the {projectName} team.</p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1 text-muted focus-ring hover:bg-interactive-hover hover:text-emphasis disabled:opacity-60"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {submitted ? (
          <div className="mt-5 space-y-4">
            <div className="flex items-start gap-3 rounded-lg bg-background p-4">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emphasis" aria-hidden />
              <div>
                <p className="text-sm font-bold text-emphasis">Thanks for your suggestion</p>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  Your idea has been sent to the {projectName} team. They will review it before publishing to the public
                  roadmap.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setSubmitted(false);
                  setTitle("");
                  setDescription("");
                  setError(null);
                  setTimeout(() => titleInputRef.current?.focus(), 0);
                }}
              >
                Suggest another
              </Button>
              <Button type="button" size="sm" onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
            <div>
              <label htmlFor="portal-idea-title" className="block text-xs font-bold text-emphasis">
                Title
              </label>
              <Input
                ref={titleInputRef}
                id="portal-idea-title"
                required
                maxLength={200}
                value={title}
                disabled={submitting}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setError(null);
                }}
                placeholder="Short summary of your idea"
                className="mt-1.5 w-full"
              />
            </div>
            <div>
              <label htmlFor="portal-idea-description" className="block text-xs font-bold text-emphasis">
                Description <span className="font-normal text-muted">(optional)</span>
              </label>
              <textarea
                id="portal-idea-description"
                rows={4}
                maxLength={4000}
                value={description}
                disabled={submitting}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe the problem you're trying to solve and how it would help..."
                className="mt-1.5 w-full resize-y rounded-lg border border-default bg-background p-2.5 text-sm text-default forced-focus-ring placeholder:text-muted focus:border-interactive"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="portal-idea-name" className="block text-xs font-bold text-emphasis">
                  Your name <span className="font-normal text-muted">(optional)</span>
                </label>
                <Input
                  id="portal-idea-name"
                  maxLength={80}
                  value={guestName}
                  disabled={submitting}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder="Alex"
                  className="mt-1.5 w-full"
                />
              </div>
              <div>
                <label htmlFor="portal-idea-email" className="block text-xs font-bold text-emphasis">
                  Email <span className="font-normal text-muted">(optional)</span>
                </label>
                <Input
                  id="portal-idea-email"
                  type="email"
                  maxLength={254}
                  value={guestEmail}
                  disabled={submitting}
                  onChange={(e) => {
                    setGuestEmail(e.target.value);
                    setError(null);
                  }}
                  placeholder="you@example.com"
                  className="mt-1.5 w-full"
                />
              </div>
            </div>
            <p className="text-xs text-muted">
              New ideas are reviewed privately by the team before appearing on the public board.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="ghost" size="sm" disabled={submitting} onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={submitting || !title.trim()}>
                {submitting ? "Submitting…" : "Submit idea"}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function FeatureDetailDrawer({
  slug,
  feature,
  pendingVote,
  onVote,
  onClose,
  onCommentAdded,
  asDialog,
}: {
  slug: string;
  feature: PublicFeature;
  pendingVote: boolean;
  onVote: (feature: PublicFeature) => void;
  onClose: () => void;
  onCommentAdded: (featureId: string) => void;
  asDialog: boolean;
}) {
  const titleId = useId();
  const [comments, setComments] = useState<PublicFeatureComment[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [guestName, setGuestName] = useState(() => readStoredValue(NAME_STORAGE_KEY));
  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<PublicFeatureComment | null>(null);
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const bodyInputRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useModalFocus({ active: asDialog, dialogRef: panelRef, initialRef: closeRef, onEscape: onClose });

  useEffect(() => {
    let cancelled = false;
    api
      .listPublicFeatureComments(slug, feature.id)
      .then((loaded) => {
        if (!cancelled) setComments(loaded);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(
          err instanceof ApiError && err.status === 429
            ? "Too many requests. Please wait a moment and try again."
            : "Could not load comments right now.",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [slug, feature.id]);

  // Beside the list it is no modal: Escape closes it, and Tab goes on past it.
  useEffect(() => {
    if (asDialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [asDialog, onClose]);

  async function handleSubmit(e: React.SubmitEvent) {
    e.preventDefault();
    const cleanName = guestName.trim();
    const cleanBody = body.trim();
    if (!cleanName) {
      setPostError("Please enter your name.");
      return;
    }
    if (!cleanBody) {
      setPostError("Please enter a comment.");
      return;
    }
    setPosting(true);
    setPostError(null);
    try {
      const created = await api.createPublicFeatureComment(slug, feature.id, {
        guestName: cleanName,
        body: cleanBody,
        parentCommentId: replyTo?.id ?? null,
      });
      writeStoredValue(NAME_STORAGE_KEY, cleanName);
      setComments((prev) => [...(prev ?? []), created]);
      setBody("");
      setReplyTo(null);
      onCommentAdded(feature.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setPostError("You are commenting too quickly. Please wait a moment and try again.");
      } else {
        setPostError((err as Error).message);
      }
    } finally {
      setPosting(false);
    }
  }

  const topLevel = (comments ?? []).filter((c) => !c.parentCommentId);
  const count = comments ? comments.length : feature.commentCount;

  const content = (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      role={asDialog ? "dialog" : "region"}
      aria-modal={asDialog ? true : undefined}
      className={cn(
        "flex flex-col rounded-xl bg-elevated p-5 focus-ring-none",
        asDialog ? "w-full max-w-[440px] max-h-[90vh] overflow-y-auto shadow-3xl" : "lg:sticky lg:top-6",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <FeatureStatusBadge status={feature.status} />
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close feature details"
              className="ml-auto rounded-md p-1 text-muted focus-ring hover:bg-interactive-hover hover:text-emphasis"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
          <h2 id={titleId} className="mt-2.5 text-lg font-bold tracking-tight text-emphasis">
            {feature.title}
          </h2>
        </div>
        <UpvoteButton feature={feature} pending={pendingVote} onVote={onVote} />
      </div>

      {feature.description && (
        <p className="mt-3 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-default">
          {feature.description}
        </p>
      )}

      <div className="mt-6">
        <h3 className="text-sm font-bold text-emphasis">
          Comments (<span className="tabular-nums">{count}</span>)
        </h3>

        {loadError ? (
          <StatusBanner className="mt-3 text-xs">{loadError}</StatusBanner>
        ) : comments === null ? (
          <div className="py-6">
            <Loading />
          </div>
        ) : topLevel.length === 0 ? (
          <p className="mt-3 text-xs text-muted">No comments yet. Share how you would use this feature.</p>
        ) : (
          <ul className="mt-4 space-y-4">
            {topLevel.map((parent) => {
              const replies = comments.filter((r) => r.parentCommentId === parent.id);
              return (
                <li key={parent.id} className="space-y-3">
                  <div className={parent.authorKind === "team" ? "rounded-lg bg-background p-3" : undefined}>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-bold text-emphasis">{parent.authorName}</span>
                      {parent.authorKind === "team" && (
                        <span className="rounded-md bg-brand px-1.5 py-0.5 text-xs font-bold text-on-brand">Team</span>
                      )}
                      <span className="text-muted">· {timeAgo(parent.createdAt)}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setReplyTo(parent);
                          bodyInputRef.current?.focus();
                        }}
                        className="ml-auto rounded-sm text-xs text-muted focus-ring hover:text-emphasis"
                      >
                        Reply
                      </button>
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-default">
                      {parent.body}
                    </p>
                  </div>

                  {replies.length > 0 && (
                    <ul className="ml-3 space-y-2.5 pl-3">
                      {replies.map((reply) => (
                        <li
                          key={reply.id}
                          className={reply.authorKind === "team" ? "rounded-lg bg-background p-3" : undefined}
                        >
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-bold text-emphasis">{reply.authorName}</span>
                            {reply.authorKind === "team" && (
                              <span className="rounded-md bg-brand px-1.5 py-0.5 text-xs font-bold text-on-brand">
                                Team
                              </span>
                            )}
                            <span className="text-muted">· {timeAgo(reply.createdAt)}</span>
                          </div>
                          <p className="mt-1.5 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-default">
                            {reply.body}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-2.5">
          {postError && <StatusBanner className="text-xs">{postError}</StatusBanner>}
          {replyTo && (
            <div className="flex items-center justify-between text-xs text-muted">
              <span>Replying to {replyTo.authorName}</span>
              <button
                type="button"
                onClick={() => setReplyTo(null)}
                className="rounded-sm text-emphasis underline underline-offset-4 focus-ring"
              >
                Cancel
              </button>
            </div>
          )}
          <Input
            aria-label="Your name"
            maxLength={80}
            value={guestName}
            disabled={posting}
            onChange={(e) => {
              setGuestName(e.target.value);
              setPostError(null);
            }}
            placeholder="Your name"
            className="w-full"
          />
          <textarea
            ref={bodyInputRef}
            aria-label="Comment"
            rows={3}
            maxLength={4000}
            value={body}
            disabled={posting}
            onChange={(e) => {
              setBody(e.target.value);
              setPostError(null);
            }}
            placeholder={replyTo ? `Reply to ${replyTo.authorName}...` : "Share your use case..."}
            className="w-full resize-y rounded-lg border border-default bg-background p-2.5 text-sm text-default forced-focus-ring placeholder:text-muted focus:border-interactive"
          />
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={posting || !guestName.trim() || !body.trim()}>
              {posting ? "Posting…" : "Post comment"}
            </Button>
          </div>
        </form>
      </div>
    </aside>
  );

  if (!asDialog) return content;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-end bg-background/80 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {content}
    </div>
  );
}

/**
 * Unauthenticated guest voting portal and roadmap mounted at `/p/:slug/features`
 * outside `ProtectedRoute`. Reads only customer-authored public feature fields
 * from `GET /api/portal/:slug/features` and submits votes, optional idea
 * submissions, and optional comments when enabled by a project admin.
 */
export function PublicPortal() {
  const { slug } = useParams<{ slug: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const [voterId] = useState(getOrCreateVoterId);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    slug: string;
    attempt: number;
    portal: PublicPortalData | null;
    unavailable: boolean;
    error: string | null;
  } | null>(null);
  const view = parsePortalView(searchParams);
  const filter = parseFeatureFilter(searchParams);
  const sort = parseSortMode(searchParams);
  const setView = useCallback(
    (nextView: PortalView) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (nextView !== "voting") next.set("view", nextView);
          else next.delete("view");
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const setFilter = useCallback(
    (nextFilter: FeatureFilterKey) => {
      setSearchParams((prev) => updateFeatureFilter(prev, nextFilter), { replace: true });
    },
    [setSearchParams],
  );
  const setSort = useCallback(
    (nextSort: SortMode) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (nextSort !== "demand") next.set("sort", nextSort);
          else next.delete("sort");
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const [initialEmail] = useState(() => readStoredValue(EMAIL_STORAGE_KEY));
  const emailRef = useRef(initialEmail);
  const emailTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasPendingEmailWriteRef = useRef(false);
  const [savedEmail, setSavedEmail] = useState<SavedEmail | null>(() => {
    const initial = initialEmail.trim().toLowerCase();
    return EMAIL_PATTERN.test(initial) ? { address: initial, appliedTo: null } : null;
  });
  const [savingEmail, setSavingEmail] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [voteError, setVoteError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const wide = useMediaQuery(WIDE);

  const current = slug && result?.slug === slug && result.attempt === attempt ? result : null;
  const portal = current?.portal ?? null;
  const hasPortal = portal !== null;
  const features = portal?.features ?? EMPTY_FEATURES;
  const showDeclined = portal?.showDeclined ?? false;
  const portalNotifies = portal?.notifies ?? false;
  const unavailable = !slug || (current?.unavailable ?? false);
  const loadError = current?.error ?? null;

  // Until the portal answers, nothing says whether it may carry Tellfix's
  // name, so it doesn't. A link that leads nowhere belongs to no plan.
  const branded = portal ? !portal.whiteLabel : unavailable;

  usePageTitle(portal ? `${portal.projectName} · Roadmap` : unavailable ? "Portal unavailable" : "Roadmap", {
    branded,
  });

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    api
      .getPublicPortal(slug, voterId)
      .then((loaded) => {
        if (!cancelled) setResult({ slug, attempt, portal: loaded, unavailable: false, error: null });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          setResult({ slug, attempt, portal: null, unavailable: true, error: null });
          return;
        }
        const message =
          err instanceof ApiError && err.status === 429
            ? "Too many requests. Please wait a moment and try again."
            : "Could not load this roadmap right now.";
        setResult({ slug, attempt, portal: null, unavailable: false, error: message });
      });
    return () => {
      cancelled = true;
    };
  }, [slug, voterId, attempt]);

  /** The button goes away with the error: focus moves to the page, not nowhere. */
  const retry = () => {
    document.querySelector<HTMLElement>("#main-content")?.focus();
    setAttempt((n) => n + 1);
  };

  const applyVoteUpdates = useCallback((targetSlug: string, updates: ReadonlyMap<string, PublicVoteResult>) => {
    setResult((prev) => {
      if (!prev || prev.slug !== targetSlug || !prev.portal) return prev;
      return {
        ...prev,
        portal: {
          ...prev.portal,
          features: prev.portal.features.map((item) => {
            const updated = updates.get(item.id);
            if (!updated) return item;
            return {
              ...item,
              voted: updated.voted,
              voteCount: updated.voteCount,
              demandCount: updated.demandCount,
            };
          }),
        },
      };
    });
  }, []);

  const cancelPendingEmailWrite = useCallback(() => {
    if (emailTimerRef.current !== null) {
      clearTimeout(emailTimerRef.current);
      emailTimerRef.current = null;
    }
    hasPendingEmailWriteRef.current = false;
  }, []);

  const flushEmailWrite = useCallback(() => {
    if (emailTimerRef.current !== null) {
      clearTimeout(emailTimerRef.current);
      emailTimerRef.current = null;
    }
    if (hasPendingEmailWriteRef.current) {
      hasPendingEmailWriteRef.current = false;
      writeStoredValue(EMAIL_STORAGE_KEY, emailRef.current);
    }
  }, []);

  const handleEmailChange = useCallback((next: string) => {
    emailRef.current = next;
    hasPendingEmailWriteRef.current = true;
    setEmailError((prev) => (prev === null ? prev : null));
    setVoteError((prev) => (prev === null ? prev : null));
    if (emailTimerRef.current !== null) {
      clearTimeout(emailTimerRef.current);
    }
    emailTimerRef.current = setTimeout(() => {
      emailTimerRef.current = null;
      hasPendingEmailWriteRef.current = false;
      writeStoredValue(EMAIL_STORAGE_KEY, emailRef.current);
    }, EMAIL_STORAGE_DEBOUNCE_MS);
  }, []);

  const currentEmail = useCallback(() => emailRef.current, []);

  // A reload or a closed tab unmounts nothing, so it flushes on pagehide.
  useEffect(() => {
    window.addEventListener("pagehide", flushEmailWrite);
    return () => {
      window.removeEventListener("pagehide", flushEmailWrite);
      flushEmailWrite();
    };
  }, [flushEmailWrite]);

  const handleVote = useCallback(
    async (feature: PublicFeature) => {
      if (!slug || !hasPortal) return;
      const action = feature.voted ? "unvote" : "vote";
      if (action === "vote" && portalNotifies) flushEmailWrite();
      const trimmedEmail = action === "vote" && portalNotifies ? emailRef.current.trim().toLowerCase() : "";
      if (action === "vote" && trimmedEmail && !EMAIL_PATTERN.test(trimmedEmail)) {
        setEmailError("Enter a valid email address or leave it blank to vote anonymously.");
        setVoteError(null);
        return;
      }
      setPendingId(feature.id);
      setEmailError(null);
      setVoteError(null);
      try {
        const updated = await api.votePublicFeature(slug, feature.id, {
          voterId,
          ...(trimmedEmail ? { email: trimmedEmail } : {}),
          action,
        });
        applyVoteUpdates(slug, new Map([[feature.id, updated]]));
        if (action === "vote" && trimmedEmail) {
          setSavedEmail((prev) => (prev?.address === trimmedEmail ? prev : { address: trimmedEmail, appliedTo: null }));
        }
      } catch (err) {
        setVoteError(formatVoteError(err));
      } finally {
        setPendingId(null);
      }
    },
    [slug, hasPortal, portalNotifies, voterId, flushEmailWrite, applyVoteUpdates],
  );

  const availableFilters = useMemo(
    () => FEATURE_FILTERS.filter((f) => showDeclined || f.key !== "declined"),
    [showDeclined],
  );
  const activeFilter = availableFilters.find((f) => f.key === filter) ?? FEATURE_FILTERS[0];

  const filterCounts = useMemo(() => {
    const counts: Record<FeatureFilterKey, number> = {
      open: 0,
      all: features.length,
      under_review: 0,
      planned: 0,
      in_progress: 0,
      shipped: 0,
      declined: 0,
    };
    if (view !== "voting") return counts;
    for (const feature of features) {
      counts[feature.status] += 1;
      if (isOpen(feature)) counts.open += 1;
    }
    return counts;
  }, [features, view]);

  const hasVotes = useMemo(() => features.some((f) => f.voted), [features]);

  const sortedFeatures = useMemo(() => {
    if (view !== "voting") return EMPTY_FEATURES;
    return features
      .filter(activeFilter.match)
      .sort((a, b) =>
        sort === "demand"
          ? b.demandCount - a.demandCount || b.updatedAt.localeCompare(a.updatedAt)
          : b.updatedAt.localeCompare(a.updatedAt) || b.demandCount - a.demandCount,
      );
  }, [features, activeFilter, sort, view]);

  const roadmapStages = useMemo<ReadonlyArray<{ value: FeatureStatus; label: string }>>(
    () => (showDeclined ? [...ROADMAP_STATUSES, { value: "declined", label: "Declined" }] : ROADMAP_STATUSES),
    [showDeclined],
  );

  const roadmapBuckets = useMemo(() => {
    if (view !== "roadmap") return null;
    const buckets = new Map<FeatureStatus, PublicFeature[]>();
    for (const stage of roadmapStages) {
      buckets.set(stage.value, []);
    }
    for (const feature of features) {
      buckets.get(feature.status)?.push(feature);
    }
    for (const items of buckets.values()) {
      items.sort((a, b) => b.demandCount - a.demandCount || b.updatedAt.localeCompare(a.updatedAt));
    }
    return buckets;
  }, [features, roadmapStages, view]);

  const handleSaveEmail = useCallback(async (): Promise<string | null> => {
    if (!slug || !hasPortal || !portalNotifies) return null;
    flushEmailWrite();
    const trimmed = emailRef.current.trim().toLowerCase();
    if (!trimmed || !EMAIL_PATTERN.test(trimmed)) {
      setEmailError("Enter a valid email address.");
      setVoteError(null);
      return null;
    }
    setSavingEmail(true);
    setEmailError(null);
    setVoteError(null);
    try {
      const votedFeatures = features.filter((f) => f.voted);
      const updates = new Map<string, PublicVoteResult>();
      for (const feature of votedFeatures) {
        const updated = await api.votePublicFeature(slug, feature.id, {
          voterId,
          email: trimmed,
          action: "vote",
        });
        updates.set(feature.id, updated);
      }
      if (updates.size > 0) applyVoteUpdates(slug, updates);
      emailRef.current = trimmed;
      writeStoredValue(EMAIL_STORAGE_KEY, trimmed);
      setSavedEmail({ address: trimmed, appliedTo: slug });
      return trimmed;
    } catch (err) {
      setVoteError(formatVoteError(err));
      return null;
    } finally {
      setSavingEmail(false);
    }
  }, [slug, hasPortal, portalNotifies, features, voterId, flushEmailWrite, applyVoteUpdates]);

  const handleClearEmail = useCallback(() => {
    cancelPendingEmailWrite();
    emailRef.current = "";
    writeStoredValue(EMAIL_STORAGE_KEY, "");
    setSavedEmail(null);
    setEmailError(null);
    setVoteError(null);
  }, [cancelPendingEmailWrite]);

  const handleSelectFeature = useCallback((item: PublicFeature) => {
    setSelectedFeatureId((prev) => (prev === item.id ? null : item.id));
  }, []);

  function handleCommentAdded(featureId: string) {
    setResult((prev) => {
      if (!prev || prev.slug !== slug || !prev.portal) return prev;
      return {
        ...prev,
        portal: {
          ...prev.portal,
          features: prev.portal.features.map((item) =>
            item.id === featureId ? { ...item, commentCount: item.commentCount + 1 } : item,
          ),
        },
      };
    });
  }

  if (unavailable) {
    return (
      <main id="main-content" tabIndex={-1} className="min-h-screen bg-background px-4 py-12 sm:px-6 focus-ring-none">
        <PortalHead />
        <div className="mx-auto max-w-lg rounded-xl bg-elevated p-6">
          <PortalBrand branded={branded} />
          <h1 className="text-lg font-bold tracking-tight text-emphasis">Portal unavailable</h1>
          <p className="mt-2 text-sm text-default">
            This public roadmap is either disabled or does not exist. Check the link and try again.
          </p>
        </div>
      </main>
    );
  }

  if (loadError) {
    return (
      <main id="main-content" tabIndex={-1} className="min-h-screen bg-background px-4 py-12 sm:px-6 focus-ring-none">
        <PortalHead />
        <div className="mx-auto max-w-lg rounded-xl bg-elevated p-6">
          <PortalBrand branded={branded} />
          <LoadError variant="section" message={loadError} onRetry={retry} />
        </div>
      </main>
    );
  }

  if (!portal || !slug) {
    return (
      <main id="main-content" tabIndex={-1} className="min-h-screen bg-background px-4 py-8 sm:px-6 focus-ring-none">
        <PortalHead />
        <div className="mx-auto max-w-5xl">
          <PortalBrand branded={branded} />
          <Loading />
        </div>
      </main>
    );
  }

  const selectedFeature = portal.allowComments
    ? (portal.features.find((f) => f.id === selectedFeatureId) ?? null)
    : null;
  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen bg-background px-4 py-8 sm:px-6 focus-ring-none">
      <PortalHead />
      <div className="mx-auto max-w-6xl">
        <PortalBrand projectName={portal.projectName} branded={branded} />

        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-emphasis">{portal.projectName}</h1>
            <p className="mt-1 text-sm text-muted">
              Upvote features you want next and follow what is planned, in progress, and shipped.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <nav aria-label="Portal views" className="flex items-center gap-1">
              {(
                [
                  { key: "voting", label: "Voting" },
                  { key: "roadmap", label: "Roadmap" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  aria-current={view === tab.key ? "page" : undefined}
                  onClick={() => setView(tab.key)}
                  data-label={tab.label}
                  className={cn(
                    "bold-width border-b-2 px-3 py-2 text-sm focus-ring",
                    view === tab.key
                      ? "border-current font-bold text-emphasis"
                      : "border-transparent text-muted hover:text-emphasis",
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </nav>
            {portal.allowSubmissions && (
              <Button type="button" size="sm" onClick={() => setSuggestOpen(true)}>
                Suggest an idea
              </Button>
            )}
          </div>
        </header>

        {portal.notifies && (
          <NotificationEmailSection
            currentEmail={currentEmail}
            savedEmail={savedEmail}
            applied={savedEmail?.appliedTo === slug}
            hasVotes={hasVotes}
            saving={savingEmail}
            voting={pendingId !== null}
            error={emailError}
            onChange={handleEmailChange}
            onBlur={flushEmailWrite}
            onSave={handleSaveEmail}
            onClear={handleClearEmail}
          />
        )}

        {voteError && <StatusBanner className="mt-4 text-sm">{voteError}</StatusBanner>}

        {portal.features.length === 0 ? (
          <div className="py-16">
            <EmptyState icon={<Lightbulb />} title="No public features yet">
              <p className="mt-1 max-w-sm text-sm text-muted">
                The {portal.projectName} team has not published any roadmap items yet. Check back soon.
              </p>
              {portal.allowSubmissions && (
                <div className="mt-4">
                  <Button type="button" size="sm" onClick={() => setSuggestOpen(true)}>
                    Suggest an idea
                  </Button>
                </div>
              )}
            </EmptyState>
          </div>
        ) : view === "voting" ? (
          <section className="mt-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <FilterToggleGroup
                aria-label="Filter features by status"
                value={activeFilter.key}
                onValueChange={setFilter}
              >
                {availableFilters.map((f) => {
                  const count = filterCounts[f.key];
                  if (f.key !== "open" && f.key !== "all" && count === 0) return null;
                  return (
                    <FilterToggleItem key={f.key} value={f.key}>
                      {f.label} <span className="tabular-nums">{count}</span>
                    </FilterToggleItem>
                  );
                })}
              </FilterToggleGroup>

              <FilterToggleGroup
                aria-label="Sort features"
                value={sort}
                onValueChange={(next) => setSort(next as SortMode)}
              >
                <FilterToggleItem value="demand">Most requested</FilterToggleItem>
                <FilterToggleItem value="recent">Recently updated</FilterToggleItem>
              </FilterToggleGroup>
            </div>

            {sortedFeatures.length > 0 ? (
              <div
                className={cn(
                  selectedFeature && "grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_440px] lg:items-start",
                )}
              >
                <ul className="space-y-3">
                  {sortedFeatures.map((feature) => (
                    <li key={feature.id}>
                      <VotingRow
                        feature={feature}
                        pending={savingEmail || pendingId === feature.id}
                        allowComments={portal.allowComments}
                        selected={selectedFeature?.id === feature.id}
                        onVote={handleVote}
                        onSelect={handleSelectFeature}
                      />
                    </li>
                  ))}
                </ul>
                {selectedFeature && (
                  <FeatureDetailDrawer
                    key={selectedFeature.id}
                    slug={slug}
                    feature={selectedFeature}
                    pendingVote={savingEmail || pendingId === selectedFeature.id}
                    onVote={handleVote}
                    onClose={() => setSelectedFeatureId(null)}
                    onCommentAdded={handleCommentAdded}
                    asDialog={!wide}
                  />
                )}
              </div>
            ) : (
              <p className="pb-4 pt-10 text-center text-sm text-muted">
                No {activeFilter.label.toLowerCase()} features yet.
              </p>
            )}
          </section>
        ) : (
          <section aria-label="Roadmap stages" className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-4">
            {roadmapStages.map((stage) => {
              const items = roadmapBuckets?.get(stage.value) ?? EMPTY_FEATURES;
              return (
                <div key={stage.value} className="space-y-3">
                  <div className="flex items-baseline justify-between px-1">
                    <h2 className="text-sm font-bold text-emphasis">{stage.label}</h2>
                    <span className="tabular-nums text-xs text-muted">{items.length}</span>
                  </div>
                  {items.length > 0 ? (
                    <ul className="space-y-2.5">
                      {items.map((feature) => (
                        <li key={feature.id}>
                          <RoadmapCard
                            feature={feature}
                            pending={savingEmail || pendingId === feature.id}
                            allowComments={portal.allowComments}
                            selected={selectedFeature?.id === feature.id}
                            onVote={handleVote}
                            onSelect={handleSelectFeature}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="rounded-xl bg-elevated px-3.5 py-5 text-center text-xs text-muted">
                      Nothing here yet.
                    </p>
                  )}
                </div>
              );
            })}
            {selectedFeature && (
              <FeatureDetailDrawer
                key={selectedFeature.id}
                slug={slug}
                feature={selectedFeature}
                pendingVote={savingEmail || pendingId === selectedFeature.id}
                onVote={handleVote}
                onClose={() => setSelectedFeatureId(null)}
                onCommentAdded={handleCommentAdded}
                asDialog
              />
            )}
          </section>
        )}
      </div>

      {portal.allowSubmissions && suggestOpen && (
        <SuggestIdeaModal
          slug={slug}
          projectName={portal.projectName}
          initialEmail={currentEmail}
          onClose={() => setSuggestOpen(false)}
        />
      )}
    </main>
  );
}
