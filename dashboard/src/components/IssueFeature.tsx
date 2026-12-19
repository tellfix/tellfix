import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { Feature, Issue } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { byDemand, titleFromRequest } from "../lib/feature";
import { Button } from "./ui/button";
import { Select } from "./ui/select";

const selectClass =
  "h-8 min-w-0 max-w-72 rounded-md border border-interactive px-2 text-xs text-emphasis outline-none focus-visible:ring-[3px] focus-visible:ring-focus disabled:opacity-50 data-[state=open]:ring-[3px] data-[state=open]:ring-focus";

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
  const [features, setFeatures] = useState<Feature[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listFeatures(projectId)
      .then((list) => {
        if (!cancelled) setFeatures(byDemand(list));
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  async function run(change: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await change();
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const current = features?.find((f) => f.id === issue.featureId);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted">
      <span>Feature</span>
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
      {error && <span className="text-error">{error}</span>}
    </div>
  );
}
