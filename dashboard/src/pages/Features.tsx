import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router";
import { Download, ExternalLink, Globe, Lightbulb, Lock, Plus } from "lucide-react";
import { toast } from "sonner";
import type { Feature, IssueListItem, Project } from "@tellfix/shared";

import { EmptyFilteredState } from "../components/EmptyFilteredState";
import { EmptyState } from "../components/EmptyState";
import { FeatureStatusBadge } from "../components/FeatureStatusBadge";
import { Button } from "../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { FilterToggleGroup, FilterToggleItem } from "../components/ui/toggle-group";
import { FormField } from "../components/ui/form-field";
import { Input } from "../components/ui/input";
import { LoadError } from "../components/ui/load-error";
import { Loading } from "../components/ui/loading";
import { StatusBanner } from "../components/ui/status-banner";
import { api, isAuthRedirect } from "../lib/api";
import { triggerCsvDownload } from "../lib/csv-download";
import {
  byDemand,
  FEATURE_FILTERS,
  type FeatureFilterKey,
  parseFeatureFilter,
  titleFromRequest,
  totalDemand,
  updateFeatureFilter,
  waitingRequests,
} from "../lib/feature";
import { importanceLabel } from "../lib/issue";
import { usePageTitle } from "../lib/page-title";
import { cleanIdentity } from "../lib/reporter";
import { canAdmin } from "../lib/team";
import { useProject } from "../lib/useProject";
import { timeAgo } from "../lib/utils";

function GroupLabel({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-2 mt-8 px-0.5 text-xs text-muted first:mt-0">{children}</h2>;
}

/** How many asked, as the number a voting board would show. */
function Demand({ requestCount, voteCount }: { requestCount: number; voteCount: number }) {
  const count = requestCount + voteCount;
  const label = voteCount > 0 ? "demand" : count === 1 ? "request" : "requests";
  return (
    <span className="flex w-14 shrink-0 flex-col items-center py-1">
      <span className="text-sm font-bold leading-tight tabular-nums text-emphasis">{count}</span>
      <span className="text-xs text-muted">{label}</span>
    </span>
  );
}

function FeatureRow({ feature, projectId, back }: { feature: Feature; projectId: string; back: string }) {
  return (
    <Link
      to={`/projects/${projectId}/features/${feature.id}`}
      state={{ back }}
      // inset focus ring: the list's rounded box would clip one drawn outside
      className="flex min-w-0 flex-1 items-center gap-4 px-4 py-3 focus-ring-inset hover:bg-interactive-hover"
    >
      <Demand requestCount={feature.requestCount} voteCount={feature.voteCount} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-emphasis" title={feature.title}>
          {feature.title}
        </span>
        {feature.description && (
          <span className="block truncate text-xs text-muted" title={feature.description}>
            {feature.description}
          </span>
        )}
      </span>
      <FeatureStatusBadge status={feature.status} />
      <span className="hidden w-14 shrink-0 text-right text-xs text-muted sm:block">{timeAgo(feature.updatedAt)}</span>
    </Link>
  );
}

/** Whether a feature is on the project's public portal, and the way to change
 *  it: for admins, whom alone the API lets. */
function PublishToggle({
  feature,
  portalEnabled,
  busy,
  onToggle,
}: {
  feature: Feature;
  portalEnabled: boolean;
  busy: boolean;
  onToggle: () => void;
}) {
  const label = feature.isPublic ? (portalEnabled ? "Public" : "Public (portal off)") : "Private";
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={busy}
      aria-pressed={feature.isPublic}
      aria-label={`${label}: ${feature.isPublic ? `hide ${feature.title} from` : `publish ${feature.title} on`} portal`}
      onClick={onToggle}
    >
      {feature.isPublic ? <Globe /> : <Lock />}
      {label}
    </Button>
  );
}

/** A feature request no feature has taken in yet, and the two ways to sort it. */
function WaitingRow({
  request,
  projectId,
  back,
  features,
  busy,
  onStart,
  onAdd,
}: {
  request: IssueListItem;
  projectId: string;
  back: string;
  features: Feature[];
  busy: boolean;
  onStart: (request: IssueListItem) => void;
  onAdd: (request: IssueListItem, feature: Feature) => void;
}) {
  const { name, email, phone } = cleanIdentity(request.metadata.identity);
  const meta = [
    name || email || phone,
    request.importance && importanceLabel(request.importance),
    timeAgo(request.createdAt),
  ].filter(Boolean);
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
      <Link to={`/projects/${projectId}/issues/${request.id}`} state={{ back }} className="min-w-0 flex-1 basis-64">
        <span className="block truncate text-sm text-emphasis hover:underline" title={titleFromRequest(request)}>
          {titleFromRequest(request)}
        </span>
        <span className="block truncate text-xs text-muted" title={meta.join(" · ")}>
          {meta.join(" · ")}
        </span>
      </Link>
      <div className="flex shrink-0 items-center gap-2">
        {features.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" disabled={busy}>
                Add to…
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
              {features.map((feature) => (
                <DropdownMenuItem key={feature.id} onSelect={() => onAdd(request, feature)}>
                  <span className="truncate" title={feature.title}>
                    {feature.title}
                  </span>
                  <span className="ml-auto pl-3 text-xs tabular-nums text-muted">{totalDemand(feature)}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <Button variant="outline" size="sm" disabled={busy} onClick={() => onStart(request)}>
          New feature
        </Button>
      </div>
    </div>
  );
}

export function Features() {
  const { project } = useProject();
  usePageTitle(project ? `Features · ${project.name}` : null);
  // Features belong to one project; there is no all-projects board.
  if (!project) return <Navigate to="/projects/all" replace />;
  return <FeaturesBoard key={project.id} project={project} />;
}

interface BoardData {
  features: Feature[];
  waiting: IssueListItem[];
  waitingNext: string | null;
  waitingTotal: number | null;
}

function FeaturesBoard({ project }: { project: Project }) {
  const projectId = project.id;
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = parseFeatureFilter(searchParams);
  const setFilter = useCallback(
    (next: FeatureFilterKey) => {
      setSearchParams((prev) => updateFeatureFilter(prev, next), { replace: true });
    },
    [setSearchParams],
  );
  const currentUrl = `${location.pathname}${location.search}`;
  const [data, setData] = useState<BoardData | null>(null);
  // A failed read of the board, which Try again repeats; a failed change
  // goes to `error` instead, since reading the board again wouldn't redo it.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const newFeatureButtonRef = useRef<HTMLButtonElement>(null);
  const newTitleRef = useRef<HTMLInputElement>(null);
  const returnToNewFeatureButton = useRef(false);

  useEffect(() => {
    if (newTitle !== null || busy || !returnToNewFeatureButton.current) return;
    returnToNewFeatureButton.current = false;
    newFeatureButtonRef.current?.focus();
  }, [newTitle, busy]);

  // Disabling the field while it saves drops the focus: give it back when the
  // save fails, so the title can be fixed or Escape can close the form. Only a
  // lost focus, since by now someone may be typing elsewhere.
  useEffect(() => {
    if (titleError === null || busy) return;
    if (document.activeElement === document.body) newTitleRef.current?.focus();
  }, [titleError, busy]);

  function closeNewFeature() {
    if (busy) return;
    returnToNewFeatureButton.current = true;
    setTitleError(null);
    setNewTitle(null);
  }

  const load = useCallback(
    () =>
      Promise.all([
        api.listFeatures(projectId),
        api.listIssuesPage(projectId, { kind: "feature", unattached: true, view: "summary" }),
      ]).then(
        ([features, page]): BoardData => ({
          features: byDemand(features),
          waiting: waitingRequests(page.issues),
          waitingNext: page.next,
          waitingTotal: page.total,
        }),
      ),
    [projectId],
  );

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    load()
      .then((next) => {
        if (!cancelled) setData(next);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setLoadError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [load, attempt]);

  const retry = () => {
    setLoadError(null);
    setAttempt((n) => n + 1);
  };

  /** Attach a waiting request to a feature and update local board state without re-fetching issues. */
  async function assignToFeature(request: IssueListItem, target: Feature) {
    setBusy(true);
    setError(null);
    try {
      await api.setIssueFeature(request.id, target.id);
      setData((prev) => {
        if (!prev) return prev;
        const nextWaiting = prev.waiting.filter((i) => i.id !== request.id);
        const removed = nextWaiting.length !== prev.waiting.length;
        const nextTotal =
          prev.waitingTotal !== null && removed
            ? Math.max(nextWaiting.length, prev.waitingTotal - 1)
            : prev.waitingTotal;
        // Its updatedAt stays: the server doesn't touch a feature a request joins.
        const nextFeatures = byDemand(
          prev.features.map((f) => (f.id === target.id ? { ...f, requestCount: f.requestCount + 1 } : f)),
        );
        return {
          ...prev,
          features: nextFeatures,
          waiting: nextWaiting,
          waitingTotal: nextTotal,
        };
      });
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** Put a feature on the public portal or take it off, and update its row. */
  async function setPublic(feature: Feature, isPublic: boolean) {
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updateFeature(feature.id, { isPublic });
      setData(
        (prev) =>
          prev && { ...prev, features: byDemand(prev.features.map((f) => (f.id === updated.id ? updated : f))) },
      );
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function loadMore() {
    if (!data?.waitingNext || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await api.listIssuesPage(projectId, {
        kind: "feature",
        unattached: true,
        view: "summary",
        cursor: data.waitingNext,
      });
      setData((prev) => {
        if (!prev) return prev;
        const seen = new Set(prev.waiting.map((i) => i.id));
        const added = waitingRequests(page.issues).filter((i) => !seen.has(i.id));
        const nextWaiting = [...prev.waiting, ...added];
        return {
          ...prev,
          waiting: nextWaiting,
          waitingNext: page.next,
          waitingTotal:
            prev.waitingTotal !== null ? Math.max(prev.waitingTotal, nextWaiting.length) : prev.waitingTotal,
        };
      });
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }

  async function start(title: string, requestIds: string[] = []) {
    setBusy(true);
    const reportError = requestIds.length === 0 ? setTitleError : setError;
    reportError(null);
    try {
      const feature = await api.createFeature(projectId, { title, requestIds });
      navigate(`/projects/${projectId}/features/${feature.id}`, { state: { back: currentUrl } });
    } catch (e) {
      if (!isAuthRedirect(e)) reportError((e as Error).message);
      setBusy(false);
    }
  }

  const hasRequests =
    data !== null &&
    !loadError &&
    (data.waiting.length > 0 || data.waitingNext !== null || data.features.some((f) => f.requestCount > 0));

  /** The requests themselves, not the features they are grouped into. */
  async function exportRequests() {
    if (exporting || !hasRequests) return;
    setExporting(true);
    try {
      const file = await api.exportIssuesCsv(projectId, { kind: "feature" });
      if (!file) {
        toast("No feature requests to export");
        return;
      }
      triggerCsvDownload(file.blob, file.filename);
      toast("Exported CSV");
    } catch (e) {
      if (!isAuthRedirect(e)) toast.error("Couldn't export", { description: (e as Error).message });
    } finally {
      setExporting(false);
    }
  }

  const active = FEATURE_FILTERS.find((f) => f.key === filter) ?? FEATURE_FILTERS[0];
  const shown = data?.features.filter(active.match) ?? [];
  const admin = canAdmin(project.team.role);

  return (
    <div className="relative min-h-0 flex-1 lg:overflow-y-auto lg:scrollbar-gutter-stable">
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-baseline gap-3">
            <h1 className="text-lg font-bold tracking-tight text-emphasis">Features</h1>
            <span className="text-xs text-muted">{data ? data.features.length : "…"}</span>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {project.portalEnabled && project.portalSlug && (
              <Button asChild size="sm" variant="ghost">
                <a href={`/p/${encodeURIComponent(project.portalSlug)}/features`} target="_blank" rel="noreferrer">
                  Public portal <ExternalLink />
                </a>
              </Button>
            )}
            {!project.portalEnabled && admin && (
              <Button asChild size="sm" variant="ghost">
                <Link to={`/projects/${projectId}/settings`}>Portal settings</Link>
              </Button>
            )}
            {hasRequests && (
              <Button
                size="sm"
                variant="ghost"
                aria-disabled={exporting}
                title="Export all feature requests across all statuses as CSV"
                onClick={() => void exportRequests()}
              >
                <Download /> {exporting ? "Exporting…" : "Export all requests"}
              </Button>
            )}
            <Button
              ref={newFeatureButtonRef}
              size="sm"
              variant="secondary"
              // closing mid-create would hide the form the error belongs to
              disabled={busy}
              aria-expanded={newTitle !== null}
              onClick={() => {
                if (newTitle !== null) {
                  closeNewFeature();
                } else {
                  setTitleError(null);
                  setNewTitle("");
                }
              }}
            >
              <Plus /> New feature
            </Button>
          </div>
        </div>
        <p className="mt-1 text-sm text-muted">
          What your users want built. Sort each new request into a feature; the most asked for rise to the top.
        </p>

        {newTitle !== null && (
          <form
            className="mt-4"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") {
                e.preventDefault();
                if (!busy) closeNewFeature();
              }
            }}
            onSubmit={(e) => {
              e.preventDefault();
              if (newTitle.trim()) void start(newTitle.trim());
            }}
          >
            <FormField label="New feature title" hideLabel error={titleError} errorClassName="mt-4 text-sm text-error">
              {(control) => (
                <div className="flex gap-2">
                  <Input
                    {...control}
                    ref={newTitleRef}
                    autoFocus
                    value={newTitle}
                    onChange={(e) => {
                      setTitleError(null);
                      setNewTitle(e.target.value);
                    }}
                    placeholder="What should it do? e.g. Export invoices to CSV"
                    maxLength={200}
                    disabled={busy}
                  />
                  <Button type="submit" disabled={busy || !newTitle.trim()}>
                    Create
                  </Button>
                  <Button type="button" variant="ghost" disabled={busy} onClick={closeNewFeature}>
                    Cancel
                  </Button>
                </div>
              )}
            </FormField>
          </form>
        )}

        {loadError && <LoadError message={loadError} onRetry={retry} className="mt-4" />}

        {error && <StatusBanner className="mt-4 text-sm">{error}</StatusBanner>}

        {!data && !loadError && <Loading className="mt-6 block" />}

        {data && (data.waiting.length > 0 || data.waitingNext !== null) && (
          <section className="mt-6">
            <GroupLabel>Waiting to be sorted · {data.waitingTotal ?? data.waiting.length}</GroupLabel>
            {data.waiting.length > 0 && (
              <ul className="overflow-hidden rounded-xl bg-elevated">
                {data.waiting.map((request) => (
                  <li key={request.id}>
                    <WaitingRow
                      request={request}
                      back={currentUrl}
                      projectId={projectId}
                      features={data.features}
                      busy={busy}
                      onStart={(r) => void start(titleFromRequest(r), [r.id])}
                      onAdd={(r, feature) => void assignToFeature(r, feature)}
                    />
                  </li>
                ))}
              </ul>
            )}
            {data.waitingNext && (
              <div className="mt-3 flex items-center justify-between px-0.5">
                <p className="text-xs text-muted" role="status">
                  Showing {data.waiting.length}
                  {data.waitingTotal !== null ? ` of ${data.waitingTotal}` : ""} waiting requests
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy || loadingMore}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? "Loading…" : "Load more"}
                </Button>
              </div>
            )}
          </section>
        )}

        {data && data.features.length === 0 && data.waiting.length === 0 && data.waitingNext === null && (
          <div className="py-16">
            <EmptyState icon={<Lightbulb />} title="No feature requests yet">
              <p className="mt-1 max-w-sm text-sm text-muted">
                Requests from the widget land here. Add a "Request a feature" button to your app from{" "}
                <Link to={`/projects/${projectId}/settings`} className="text-emphasis underline underline-offset-4">
                  Settings
                </Link>
                , or start a feature yourself.
              </p>
            </EmptyState>
          </div>
        )}

        {data && data.features.length > 0 && (
          <section className="mt-6">
            <FilterToggleGroup
              aria-label="Filter features by status"
              value={filter}
              onValueChange={setFilter}
              className="mb-2"
            >
              {FEATURE_FILTERS.map((f) => {
                const count = data.features.filter(f.match).length;
                if (f.key !== "open" && f.key !== "all" && f.key !== filter && count === 0) return null;
                return (
                  <FilterToggleItem key={f.key} value={f.key}>
                    {f.label} <span className="tabular-nums">{count}</span>
                  </FilterToggleItem>
                );
              })}
            </FilterToggleGroup>
            {shown.length > 0 ? (
              <ul className="overflow-hidden rounded-xl bg-elevated">
                {shown.map((feature) => (
                  <li
                    key={feature.id}
                    className={admin || feature.isPublic ? "flex items-center gap-2 pr-3" : undefined}
                  >
                    <FeatureRow feature={feature} projectId={projectId} back={currentUrl} />
                    {admin ? (
                      <PublishToggle
                        feature={feature}
                        portalEnabled={project.portalEnabled}
                        busy={busy}
                        onToggle={() => void setPublic(feature, !feature.isPublic)}
                      />
                    ) : (
                      feature.isPublic && (
                        <span className="inline-flex shrink-0 items-center gap-1.5 px-2 text-xs text-muted">
                          <Globe className="h-3.5 w-3.5" aria-hidden />
                          {project.portalEnabled ? "Public" : "Public (portal off)"}
                        </span>
                      )
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyFilteredState
                message={`No ${active.label.toLowerCase()} features.`}
                onReset={filter !== "all" ? () => setFilter("all") : undefined}
                resetLabel="Show all features"
              />
            )}
          </section>
        )}
      </div>
    </div>
  );
}
