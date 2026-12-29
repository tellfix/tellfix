import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useParams, useSearchParams } from "react-router";
import { ChevronUp, Lightbulb } from "lucide-react";
import type { FeatureStatus, PublicFeature, PublicPortal as PublicPortalData, PublicVoteResult } from "@tellfix/shared";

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
import { cn, timeAgo } from "../lib/utils";

const VOTER_STORAGE_KEY = "tellfix:portal-voter";
const EMAIL_STORAGE_KEY = "tellfix:portal-email";
const EMAIL_STORAGE_DEBOUNCE_MS = 300;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ROADMAP_DESCRIPTION_CLAMP_LENGTH = 75;
const EMPTY_FEATURES: PublicFeature[] = [];

type PortalView = "voting" | "roadmap";
type SortMode = "demand" | "recent";

function parsePortalView(params: URLSearchParams): PortalView {
  return params.get("view") === "roadmap" ? "roadmap" : "voting";
}

function parseSortMode(params: URLSearchParams): SortMode {
  return params.get("sort") === "recent" ? "recent" : "demand";
}

function isLongDescription(description: string): boolean {
  return description.length > ROADMAP_DESCRIPTION_CLAMP_LENGTH || description.includes("\n");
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

function readStoredEmail(): string {
  try {
    return localStorage.getItem(EMAIL_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function persistStoredEmail(value: string): void {
  try {
    if (value.trim()) localStorage.setItem(EMAIL_STORAGE_KEY, value);
    else localStorage.removeItem(EMAIL_STORAGE_KEY);
  } catch {
    // Ignore storage errors in private browsing modes.
  }
}

const NotificationEmailSection = memo(function NotificationEmailSection({
  currentEmail,
  savedEmail,
  votedCount,
  saving,
  error,
  onChange,
  onBlur,
  onSave,
  onClear,
}: {
  /** Read when this mounts, so a remount shows the address votes would send. */
  currentEmail: () => string;
  savedEmail: string;
  votedCount: number;
  saving: boolean;
  error: string | null;
  onChange: (next: string) => void;
  onBlur: () => void;
  onSave: () => Promise<string | null>;
  onClear: () => void;
}) {
  const [email, setEmail] = useState(currentEmail);
  const hasSavedEmail = Boolean(savedEmail) && email.trim().toLowerCase() === savedEmail;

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
          hasSavedEmail ? (
            <span role="status" className="text-default">
              Notifications enabled for {savedEmail} ·{" "}
              {votedCount > 0
                ? `Applied to your ${votedCount} upvoted ${votedCount === 1 ? "feature" : "features"}`
                : "We will email you when features you upvote ship."}
            </span>
          ) : (
            "Optional. Add your email before upvoting or save to receive a one-time update when upvoted features ship."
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
              disabled={saving}
              onChange={(e) => {
                const next = e.target.value;
                setEmail(next);
                onChange(next);
              }}
              onBlur={onBlur}
              placeholder="you@example.com"
              className="w-full sm:w-64 bg-background"
            />
            <Button type="submit" disabled={saving}>
              Save
            </Button>
            {(email.length > 0 || savedEmail.length > 0) && (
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
  return (
    <button
      type="button"
      disabled={pending}
      aria-pressed={feature.voted}
      aria-label={feature.voted ? `Remove vote for ${feature.title}` : `Upvote ${feature.title}`}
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
  onVote,
}: {
  feature: PublicFeature;
  pending: boolean;
  onVote: (feature: PublicFeature) => void;
}) {
  return (
    <div className="flex items-start gap-4 px-4 py-3.5">
      <UpvoteButton feature={feature} pending={pending} onVote={onVote} />
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-bold text-emphasis">{feature.title}</h3>
          <FeatureStatusBadge status={feature.status} />
        </div>
        {feature.description && (
          <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-default">
            {feature.description}
          </p>
        )}
        <p className="mt-1.5 text-xs text-muted">Updated {timeAgo(feature.updatedAt)}</p>
      </div>
    </div>
  );
});

const RoadmapCard = memo(function RoadmapCard({
  feature,
  pending,
  onVote,
}: {
  feature: PublicFeature;
  pending: boolean;
  onVote: (feature: PublicFeature) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = Boolean(feature.description && isLongDescription(feature.description));

  return (
    <div className="flex items-start gap-3 rounded-xl bg-elevated p-3.5">
      <UpvoteButton feature={feature} pending={pending} onVote={onVote} />
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-bold text-emphasis">{feature.title}</h3>
        {feature.description && (
          <p
            className={cn(
              "mt-1 wrap-anywhere text-xs leading-relaxed text-default",
              expanded ? "whitespace-pre-wrap" : "line-clamp-3",
            )}
            title={expanded ? undefined : feature.description}
          >
            {feature.description}
          </p>
        )}
        {collapsible && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="mt-1.5 text-xs text-emphasis underline underline-offset-4 hover:text-default focus-ring"
          >
            {expanded ? "Show less" : "Show more"}
          </button>
        )}
      </div>
    </div>
  );
});

/**
 * Unauthenticated guest voting portal and roadmap mounted at `/p/:slug/features`
 * outside `ProtectedRoute`. Reads only customer-authored public feature fields
 * from `GET /api/portal/:slug/features` and submits votes to
 * `POST /api/portal/:slug/features/:id/vote`.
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
  const [initialEmail] = useState(readStoredEmail);
  const emailRef = useRef(initialEmail);
  const emailTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasPendingEmailWriteRef = useRef(false);
  const [savedEmail, setSavedEmail] = useState(() => {
    const initial = initialEmail.trim().toLowerCase();
    return EMAIL_PATTERN.test(initial) ? initial : "";
  });
  const [savingEmail, setSavingEmail] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [voteError, setVoteError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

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
      persistStoredEmail(emailRef.current);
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
      persistStoredEmail(emailRef.current);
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
          setSavedEmail(trimmedEmail);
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

  const votedCount = useMemo(() => features.reduce((count, f) => count + (f.voted ? 1 : 0), 0), [features]);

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
    cancelPendingEmailWrite();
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
      persistStoredEmail(trimmed);
      setSavedEmail(trimmed);
      return trimmed;
    } catch (err) {
      setVoteError(formatVoteError(err));
      return null;
    } finally {
      setSavingEmail(false);
    }
  }, [slug, hasPortal, portalNotifies, features, voterId, cancelPendingEmailWrite, applyVoteUpdates]);

  const handleClearEmail = useCallback(() => {
    cancelPendingEmailWrite();
    emailRef.current = "";
    persistStoredEmail("");
    setSavedEmail("");
    setEmailError(null);
    setVoteError(null);
  }, [cancelPendingEmailWrite]);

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

  if (!portal) {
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

  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen bg-background px-4 py-8 sm:px-6 focus-ring-none">
      <PortalHead />
      <div className="mx-auto max-w-5xl">
        <PortalBrand projectName={portal.projectName} branded={branded} />

        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-emphasis">{portal.projectName}</h1>
            <p className="mt-1 text-sm text-muted">
              Upvote features you want next and follow what is planned, in progress, and shipped.
            </p>
          </div>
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
        </header>

        {portal.notifies && (
          <NotificationEmailSection
            currentEmail={currentEmail}
            savedEmail={savedEmail}
            votedCount={votedCount}
            saving={savingEmail}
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
              <ul className="overflow-hidden rounded-xl bg-elevated">
                {sortedFeatures.map((feature) => (
                  <li key={feature.id}>
                    <VotingRow feature={feature} pending={pendingId === feature.id} onVote={handleVote} />
                  </li>
                ))}
              </ul>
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
                          <RoadmapCard feature={feature} pending={pendingId === feature.id} onVote={handleVote} />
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
          </section>
        )}
      </div>
    </main>
  );
}
