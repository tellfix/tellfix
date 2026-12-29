import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { ChevronUp, Lightbulb } from "lucide-react";
import type { FeatureStatus, PublicFeature, PublicPortal as PublicPortalData } from "@tellfix/shared";

import { EmptyState } from "../components/EmptyState";
import { FeatureStatusBadge } from "../components/FeatureStatusBadge";
import { FormField } from "../components/ui/form-field";
import { Input } from "../components/ui/input";
import { Loading } from "../components/ui/loading";
import { StatusBanner } from "../components/ui/status-banner";
import { FilterToggleGroup, FilterToggleItem } from "../components/ui/toggle-group";
import { ApiError, api } from "../lib/api";
import { FEATURE_FILTERS, type FeatureFilterKey, isOpen, ROADMAP_STATUSES } from "../lib/feature";
import { usePageTitle } from "../lib/page-title";
import { cn, timeAgo } from "../lib/utils";

const VOTER_STORAGE_KEY = "tellfix:portal-voter";
const EMAIL_STORAGE_KEY = "tellfix:portal-email";
const EMAIL_STORAGE_DEBOUNCE_MS = 300;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EMPTY_FEATURES: PublicFeature[] = [];

type PortalView = "voting" | "roadmap";
type SortMode = "demand" | "recent";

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
  error,
  onChange,
  onBlur,
}: {
  /** Read when this mounts, so a remount shows the address votes would send. */
  currentEmail: () => string;
  error: string | null;
  onChange: (next: string) => void;
  onBlur: () => void;
}) {
  const [email, setEmail] = useState(currentEmail);

  return (
    <section className="mt-6 rounded-xl bg-elevated px-4 py-3.5">
      <FormField
        id="portal-voter-email"
        layout="inline"
        label="Get notified when features ship"
        labelClassName="font-bold"
        hint="Optional. Add your email before upvoting to receive a one-time update when that feature ships."
        error={error}
      >
        {(control) => (
          <Input
            {...control}
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => {
              const next = e.target.value;
              setEmail(next);
              onChange(next);
            }}
            onBlur={onBlur}
            placeholder="you@example.com"
            className="w-full sm:w-64"
          />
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
  return (
    <div className="flex items-start gap-3 rounded-xl bg-elevated p-3.5">
      <UpvoteButton feature={feature} pending={pending} onVote={onVote} />
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-bold text-emphasis">{feature.title}</h3>
        {feature.description && (
          <p
            className="mt-1 line-clamp-3 wrap-anywhere text-xs leading-relaxed text-default"
            title={feature.description}
          >
            {feature.description}
          </p>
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
  const [voterId] = useState(getOrCreateVoterId);
  const [result, setResult] = useState<{
    slug: string;
    portal: PublicPortalData | null;
    unavailable: boolean;
    error: string | null;
  } | null>(null);
  const [view, setView] = useState<PortalView>("voting");
  const [filter, setFilter] = useState<FeatureFilterKey>("open");
  const [sort, setSort] = useState<SortMode>("demand");
  const [initialEmail] = useState(readStoredEmail);
  const emailRef = useRef(initialEmail);
  const emailTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasPendingEmailWriteRef = useRef(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [voteError, setVoteError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const current = slug && result?.slug === slug ? result : null;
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
        if (!cancelled) setResult({ slug, portal: loaded, unavailable: false, error: null });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          setResult({ slug, portal: null, unavailable: true, error: null });
          return;
        }
        const message =
          err instanceof ApiError && err.status === 429
            ? "Too many requests. Please wait a moment and try again."
            : "Could not load this roadmap right now.";
        setResult({ slug, portal: null, unavailable: false, error: message });
      });
    return () => {
      cancelled = true;
    };
  }, [slug, voterId]);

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
      if (portalNotifies) flushEmailWrite();
      const trimmedEmail = portalNotifies ? emailRef.current.trim().toLowerCase() : "";
      if (trimmedEmail && !EMAIL_PATTERN.test(trimmedEmail)) {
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
          action: "toggle",
        });
        setResult((prev) => {
          if (!prev || prev.slug !== slug || !prev.portal) return prev;
          return {
            ...prev,
            portal: {
              ...prev.portal,
              features: prev.portal.features.map((item) =>
                item.id === feature.id
                  ? {
                      ...item,
                      voted: updated.voted,
                      voteCount: updated.voteCount,
                      demandCount: updated.demandCount,
                    }
                  : item,
              ),
            },
          };
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 429 && err.body.code !== "vote_cap") {
          setVoteError("You are voting too quickly. Please wait a moment and try again.");
        } else {
          setVoteError((err as Error).message);
        }
      } finally {
        setPendingId(null);
      }
    },
    [slug, hasPortal, portalNotifies, voterId, flushEmailWrite],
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

  if (!portal) {
    return (
      <main id="main-content" tabIndex={-1} className="min-h-screen bg-background px-4 py-8 sm:px-6 focus-ring-none">
        <PortalHead />
        <div className="mx-auto max-w-5xl">
          <PortalBrand branded={branded} />
          {loadError ? <StatusBanner className="text-sm">{loadError}</StatusBanner> : <Loading />}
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
            error={emailError}
            onChange={handleEmailChange}
            onBlur={flushEmailWrite}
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
