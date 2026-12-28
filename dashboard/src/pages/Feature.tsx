import { useCallback, useEffect, useRef, useState } from "react";
import { type BlockerFunction, Link, Navigate, useBlocker, useLocation, useNavigate, useParams } from "react-router";
import { ArrowLeft, Globe, Lock } from "lucide-react";
import type { Feature, FeatureDetail, FeatureRequest, FeatureStatus, Project } from "@tellfix/shared";

import { ConfirmDialog } from "../components/ConfirmDialog";
import { Eyebrow } from "../components/Eyebrow";
import { Button } from "../components/ui/button";
import { FormField } from "../components/ui/form-field";
import { LoadError } from "../components/ui/load-error";
import { Select } from "../components/ui/select";
import { StatusBanner } from "../components/ui/status-banner";
import { Loading } from "../components/ui/loading";
import { api, isAuthRedirect } from "../lib/api";
import { byDemand, FEATURE_STATUSES, readFeaturesBack, syncDraft, totalDemand } from "../lib/feature";
import { importanceLabel } from "../lib/issue";
import { cleanIdentity, highlightLine } from "../lib/reporter";
import { canAdmin } from "../lib/team";
import { useProject } from "../lib/useProject";
import { usePageTitle } from "../lib/page-title";
import { timeAgo } from "../lib/utils";

const selectClass = "h-9 min-w-0 rounded-lg border border-interactive px-3 text-sm text-emphasis";

/** One end-user's request, as evidence: who asked, how much it matters, and
 *  what they said. Private to the dashboard. */
function RequestRow({
  request,
  projectId,
  busy,
  onRemove,
}: {
  request: FeatureRequest;
  projectId: string;
  busy: boolean;
  onRemove: () => void;
}) {
  const { name, email, phone } = cleanIdentity(request.metadata.identity);
  const who = name || email || phone || "Anonymous";
  const where = highlightLine(request.metadata.fields ?? []);
  const said = request.text?.trim() || request.audioTranscript?.trim() || request.videoTranscript?.trim();
  return (
    <div className="px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs">
        <span className="text-emphasis">{who}</span>
        {where && <span className="text-muted">{where}</span>}
        {request.importance && <span className="text-xs text-default">{importanceLabel(request.importance)}</span>}
        <span className="ml-auto text-xs text-muted">{timeAgo(request.createdAt)}</span>
      </div>
      {said ? (
        <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-default">{said}</p>
      ) : (
        <p className="mt-1.5 text-sm text-muted">{request.hasAudio ? "Voice note" : "No words"}</p>
      )}
      <div className="mt-2 flex gap-3 text-xs">
        <Link to={`/projects/${projectId}/issues/${request.id}`} className="text-emphasis underline underline-offset-4">
          Open request
        </Link>
        <button
          type="button"
          disabled={busy}
          onClick={onRemove}
          className="rounded-sm text-muted focus-ring enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:text-muted disabled:opacity-60"
        >
          Not this feature
        </button>
      </div>
    </div>
  );
}

export function FeaturePage() {
  const { project } = useProject();
  const { featureId } = useParams<{ featureId: string }>();
  if (!featureId) return null;
  if (!project) return <Navigate to="/projects/all" replace />;
  return <FeatureView key={featureId} featureId={featureId} project={project} />;
}

function FeatureView({ featureId, project }: { featureId: string; project: Project }) {
  const projectId = project.id;
  const projectName = project.name;
  const navigate = useNavigate();
  const location = useLocation();
  const backUrl = readFeaturesBack(location.state, projectId);
  const [feature, setFeature] = useState<FeatureDetail | null>(null);
  usePageTitle(feature ? `${feature.title} · ${projectName}` : `Feature · ${projectName}`);
  const [others, setOthers] = useState<Feature[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [mergeInto, setMergeInto] = useState("");
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The saved title and description the drafts were last synced to, so a
  // reload can tell an edited draft (kept) from an untouched one (updated).
  const synced = useRef({ title: "", description: "" });
  const allowNavigationRef = useRef(false);
  const descriptionDirty = feature !== null && description.trim() !== (feature.description ?? "");

  const shouldBlock = useCallback<BlockerFunction>(
    ({ currentLocation, nextLocation }) =>
      descriptionDirty &&
      !allowNavigationRef.current &&
      (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search),
    [descriptionDirty],
  );
  const blocker = useBlocker(shouldBlock);

  // A save that lands while the dialog is up leaves nothing to discard: carry on.
  useEffect(() => {
    if (blocker.state === "blocked" && !descriptionDirty) blocker.proceed();
  }, [blocker, descriptionDirty]);

  useEffect(() => {
    if (!descriptionDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [descriptionDirty]);

  const fetchAll = useCallback(
    () => Promise.all([api.getFeature(featureId), api.listFeatures(projectId)]),
    [featureId, projectId],
  );
  const show = useCallback(
    ([detail, all]: [FeatureDetail, Feature[]]) => {
      const before = synced.current;
      const after = { title: detail.title, description: detail.description ?? "" };
      synced.current = after;
      setFeature(detail);
      setTitle((draft) => syncDraft(draft, before.title, after.title));
      setDescription((draft) => syncDraft(draft, before.description, after.description));
      setOthers(byDemand(all.filter((f) => f.id !== featureId)));
    },
    [featureId],
  );

  useEffect(() => {
    let cancelled = false;
    fetchAll()
      .then((data) => {
        if (!cancelled) show(data);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchAll, show, attempt]);

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  async function saveFeature(patch: {
    title?: string;
    description?: string | null;
    status?: FeatureStatus;
    isPublic?: boolean;
  }) {
    if (!feature) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updateFeature(feature.id, patch);
      const before = synced.current;
      const after = { title: updated.title, description: updated.description ?? "" };
      synced.current = after;
      // Not spread over `prev`: the API leaves out a cleared description, and
      // the old one would show through.
      setFeature((prev) => prev && { ...updated, requests: prev.requests, nextCursor: prev.nextCursor });
      setTitle((draft) => syncDraft(draft, before.title, after.title));
      setDescription((draft) => syncDraft(draft, before.description, after.description));
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function detachRequest(requestId: string) {
    setBusy(true);
    setError(null);
    try {
      await api.setIssueFeature(requestId, null);
      setFeature((prev) => {
        if (!prev) return prev;
        const nextRequests = prev.requests.filter((r) => r.id !== requestId);
        const removed = nextRequests.length !== prev.requests.length;
        return {
          ...prev,
          requests: nextRequests,
          requestCount: removed ? Math.max(0, prev.requestCount - 1) : prev.requestCount,
        };
      });
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function loadMore() {
    if (!feature?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await api.getFeature(featureId, { cursor: feature.nextCursor });
      setFeature((prev) => {
        if (!prev) return prev;
        const seen = new Set(prev.requests.map((r) => r.id));
        const added = page.requests.filter((r) => !seen.has(r.id));
        const nextRequests = [...prev.requests, ...added];
        return {
          ...prev,
          requestCount: Math.max(page.requestCount, nextRequests.length),
          voteCount: page.voteCount,
          updatedAt: page.updatedAt,
          requests: nextRequests,
          nextCursor: page.nextCursor,
        };
      });
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }

  async function deleteFeature() {
    if (!feature) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteFeature(feature.id);
      allowNavigationRef.current = true;
      navigate(backUrl);
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const back = (
    <Link to={backUrl} className="mb-3 flex w-fit items-center gap-1 text-xs text-muted hover:text-emphasis">
      <ArrowLeft className="h-3.5 w-3.5" /> Features
    </Link>
  );

  if (!feature) {
    return (
      <div className="mx-auto w-full max-w-4xl p-4 sm:p-6">
        {back}
        {error ? <LoadError variant="section" message={error} onRetry={retry} /> : <Loading />}
      </div>
    );
  }

  const saveTitle = () => {
    const next = title.trim();
    if (!next) return setTitle(feature.title);
    if (next !== feature.title) void saveFeature({ title: next });
  };
  const mergeTarget = others.find((f) => f.id === mergeInto) ?? null;

  async function handleConfirmMerge() {
    if (!feature || !mergeTarget) return;
    setBusy(true);
    setMergeError(null);
    try {
      await api.mergeFeature(feature.id, mergeTarget.id);
      setConfirmMerge(false);
      allowNavigationRef.current = true;
      navigate(`/projects/${projectId}/features/${mergeTarget.id}`, { state: { back: backUrl } });
    } catch (e) {
      if (!isAuthRedirect(e)) setMergeError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-0 flex-1 lg:overflow-y-auto">
      <article className="mx-auto w-full max-w-4xl p-4 sm:p-6">
        {back}
        <div className="flex flex-wrap items-start gap-4">
          <div className="flex w-16 shrink-0 flex-col items-center py-2">
            <span className="text-lg font-bold leading-tight text-emphasis">{totalDemand(feature)}</span>
            <span className="text-xs text-muted">
              {feature.voteCount > 0 ? "demand" : feature.requestCount === 1 ? "request" : "requests"}
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="sr-only">{title || feature.title}</h1>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={saveTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              maxLength={200}
              aria-label="Title"
              className="w-full rounded-md bg-transparent text-lg font-bold tracking-tight text-emphasis focus-ring"
            />
            <p className="mt-1 text-xs text-muted">
              Started {timeAgo(feature.createdAt)} · updated {timeAgo(feature.updatedAt)}
              {feature.voteCount > 0 &&
                ` · ${feature.requestCount} ${feature.requestCount === 1 ? "request" : "requests"} · ${feature.voteCount} ${feature.voteCount === 1 ? "vote" : "votes"}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {/* Admins can publish or stage features before enabling the portal;
                non-admin members see a read-only indicator on public features. */}
            {canAdmin(project.team.role) ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-pressed={feature.isPublic}
                onClick={() => void saveFeature({ isPublic: !feature.isPublic })}
              >
                {feature.isPublic ? <Globe /> : <Lock />}
                {feature.isPublic ? (project.portalEnabled ? "Public on portal" : "Public (portal off)") : "Private"}
              </Button>
            ) : (
              feature.isPublic && (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted">
                  <Globe className="h-3.5 w-3.5" aria-hidden />
                  {project.portalEnabled ? "Public" : "Public (portal off)"}
                </span>
              )
            )}
            <label className="flex items-center gap-2 text-xs text-muted">
              Status
              <Select
                aria-label="Status"
                value={feature.status}
                disabled={busy}
                align="end"
                onValueChange={(v) => {
                  const status = FEATURE_STATUSES.find((s) => s.value === v)?.value;
                  if (status) void saveFeature({ status });
                }}
                className={selectClass}
                options={FEATURE_STATUSES}
              />
            </label>
          </div>
        </div>
        {feature.isPublic && project.portalEnabled && (
          <p className="mt-3 text-xs text-muted">
            Visible on the public portal. Edits to the title, description, or status appear publicly, and marking it
            Shipped emails voters.
          </p>
        )}
        {feature.isPublic && !project.portalEnabled && (
          <p className="mt-3 text-xs text-muted">
            Marked public, but the project's public portal is currently off.
            {canAdmin(project.team.role) ? (
              <>
                {" "}
                Enable it in{" "}
                <Link to={`/projects/${projectId}/settings`} className="text-emphasis underline underline-offset-4">
                  Settings
                </Link>
                .
              </>
            ) : (
              " A team admin can enable it in Settings."
            )}
          </p>
        )}

        {error && <StatusBanner className="mt-4 text-sm">{error}</StatusBanner>}

        <section className="mt-6">
          <FormField label="Description" labelClassName="block px-1 pb-2 text-xs text-muted">
            {(control) => (
              <textarea
                {...control}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={5000}
                placeholder="What it does and why, in your words. One day your users will read this."
                className="h-28 w-full resize-y rounded-lg border border-default bg-elevated p-3 text-sm text-default forced-focus-ring placeholder:text-muted focus:border-interactive aria-invalid:border-error"
              />
            )}
          </FormField>
          {descriptionDirty && (
            <div className="mt-2 flex gap-2">
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void saveFeature({ description: description.trim() || null })}
              >
                Save description
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setDescription(feature.description ?? "")}
              >
                Cancel
              </Button>
            </div>
          )}
        </section>

        <section className="mt-8">
          <Eyebrow as="h2" className="block px-1 pb-2">
            Requests · {feature.requestCount}
          </Eyebrow>
          {feature.requests.length === 0 && !feature.nextCursor ? (
            <p className="rounded-xl bg-elevated px-4 py-6 text-center text-sm text-muted">
              No requests yet. Add them from the Features page as they come in.
            </p>
          ) : (
            feature.requests.length > 0 && (
              <ul className="overflow-hidden rounded-xl bg-elevated">
                {feature.requests.map((request) => (
                  <li key={request.id}>
                    <RequestRow
                      request={request}
                      projectId={projectId}
                      busy={busy}
                      onRemove={() => void detachRequest(request.id)}
                    />
                  </li>
                ))}
              </ul>
            )
          )}
          {feature.nextCursor && (
            <div className="mt-3 flex items-center justify-between px-0.5">
              <p className="text-xs text-muted" role="status">
                Showing {feature.requests.length} of {feature.requestCount} requests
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

        <section className="mt-8 space-y-3 rounded-xl bg-elevated px-4 py-3.5">
          {others.length > 0 && (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!mergeTarget) return;
                setMergeError(null);
                setConfirmMerge(true);
              }}
            >
              <span className="text-sm text-default">Same as another feature?</span>
              <Select
                value={mergeInto}
                onValueChange={setMergeInto}
                disabled={busy}
                aria-label="Merge into"
                className={`${selectClass} min-w-48 flex-1`}
                placeholder="Merge into…"
                options={others.map((f) => ({ value: f.id, label: `${f.title} (${totalDemand(f)})` }))}
              />
              <Button type="submit" size="sm" variant="outline" disabled={busy || !mergeInto}>
                Merge
              </Button>
            </form>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-default">
              {confirmDelete
                ? "Delete it? Its requests go back to waiting."
                : "Delete this feature. Its requests are kept."}
            </span>
            <div className="flex gap-2">
              {confirmDelete && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(false)}>
                  Cancel
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="text-error hover:text-error"
                disabled={busy}
                onClick={() => (confirmDelete ? void deleteFeature() : setConfirmDelete(true))}
              >
                {confirmDelete ? "Delete feature" : "Delete"}
              </Button>
            </div>
          </div>
        </section>
      </article>
      <ConfirmDialog
        open={confirmMerge && mergeTarget !== null}
        title={mergeTarget ? `Merge into "${mergeTarget.title}"?` : ""}
        description={
          mergeTarget
            ? `"${feature.title}" and its description will be deleted permanently, and its requests and votes will move into "${mergeTarget.title}". This cannot be undone.`
            : ""
        }
        confirmLabel="Merge feature"
        busyLabel="Merging…"
        busy={busy}
        error={mergeError}
        onCancel={() => {
          setConfirmMerge(false);
          setMergeError(null);
        }}
        onConfirm={() => void handleConfirmMerge()}
      />
      <ConfirmDialog
        open={blocker.state === "blocked"}
        title="Discard unsaved description?"
        description="Your edits to the feature description have not been saved. Leaving this page will discard them."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        tone="destructive"
        busy={false}
        onCancel={() => {
          if (blocker.state === "blocked") blocker.reset();
        }}
        onConfirm={() => {
          if (blocker.state === "blocked") blocker.proceed();
        }}
      />
    </div>
  );
}
