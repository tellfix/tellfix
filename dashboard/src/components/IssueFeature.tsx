import { useCallback, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { Issue } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { byDemand, titleFromRequest } from "../lib/feature";
import { useLoaded } from "../lib/use-loaded";
import { Button } from "./ui/button";
import { InlineRetryError } from "./ui/inline-retry-error";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

const selectClass =
  "h-8 min-w-0 max-w-72 rounded-md border border-interactive px-2 text-xs text-emphasis focus-ring disabled:opacity-50 data-[state=open]:ring-[3px] data-[state=open]:ring-focus";

/** Which feature a feature request counts toward, and the way to change it. */
export function IssueFeature({
  issue,
  projectId,
  onChange,
}: {
  issue: Issue;
  projectId: string;
  onChange: (issue: Issue) => void;
}) {
  const navigate = useNavigate();
  const loadFeatures = useCallback(() => api.listFeatures(projectId).then(byDemand), [projectId]);
  const {
    data: features,
    loading: featuresLoading,
    error: loadError,
    reload: reloadFeatures,
  } = useLoaded(loadFeatures);
  const rowRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  /** Retry goes away as it is pressed; the row keeps its place for the keyboard. */
  function retryFeatures() {
    rowRef.current?.focus();
    reloadFeatures();
  }

  async function run(change: () => Promise<void>) {
    setBusy(true);
    setActionError(null);
    try {
      await change();
    } catch (e) {
      if (!isAuthRedirect(e)) setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const current = features?.find((f) => f.id === issue.featureId);
  return (
    <div ref={rowRef} tabIndex={-1} className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted focus-ring">
      <span>Feature</span>
      {featuresLoading && !features ? (
        <span className="text-muted">Loading features...</span>
      ) : loadError && !features ? (
        <InlineRetryError message={`Couldn't load features: ${loadError}`} onRetry={retryFeatures} />
      ) : (
        <Select
          value={issue.featureId ?? ""}
          disabled={busy || !features}
          aria-label="Feature"
          onValueChange={(id) => void run(async () => onChange(await api.setIssueFeature(issue.id, id || null)))}
          className={selectClass}
          placeholder="Waiting to be sorted"
          options={[
            { value: "", label: "Waiting to be sorted" },
            ...(features ?? []).map((f) => ({ value: f.id, label: `${f.title} (${f.requestCount})` })),
          ]}
        />
      )}
      {current ? (
        <Link
          to={`/projects/${projectId}/features/${current.id}`}
          className="text-emphasis underline underline-offset-4"
        >
          Open feature
        </Link>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const feature = await api.createFeature(projectId, {
                title: titleFromRequest(issue),
                requestIds: [issue.id],
              });
              navigate(`/projects/${projectId}/features/${feature.id}`);
            })
          }
        >
          New feature from this
        </Button>
      )}
      {loadError && features && (
        <InlineRetryError message={`Couldn't load features: ${loadError}`} onRetry={retryFeatures} />
      )}
      {actionError && <StatusBanner as="span">{actionError}</StatusBanner>}
    </div>
  );
}
