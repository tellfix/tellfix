import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Copy, GitMerge } from "lucide-react";
import type { Issue, SimilarIssue } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { issueTitle } from "../lib/issue";
import { reasonsLabel } from "../lib/similar";
import { Eyebrow } from "./Eyebrow";
import { Button } from "./ui/button";

const path = (issue: Pick<Issue, "id" | "projectId">) => `/projects/${issue.projectId}/issues/${issue.id}`;

/**
 * Where this report stands among its look-alikes: the report it was merged
 * into, the open reports that look like the same problem (a suggestion,
 * never acted on by itself), and the ones already merged into it. With
 * `canMerge`, each look-alike can be merged here, or this one into it.
 */
export function SimilarReports({
  issue,
  canMerge,
  busy,
  onMergeInto,
}: {
  issue: Issue;
  canMerge: boolean;
  busy: boolean;
  /** Merge this report into `id`: the pane's own triage change. */
  onMergeInto: (id: string) => void;
}) {
  const [similar, setSimilar] = useState<SimilarIssue[]>([]);
  const [merged, setMerged] = useState<Issue[]>([]);
  const [merging, setMerging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { id, projectId } = issue;

  useEffect(() => {
    let cancelled = false;
    // both are extras: the report reads the same without them
    api
      .getSimilarIssues(id)
      .then((found) => {
        if (!cancelled) setSimilar(found);
      })
      .catch(() => undefined);
    api
      .listMergedIssues(projectId, id)
      .then((found) => {
        if (!cancelled) setMerged(found);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [id, projectId]);

  async function mergeHere(other: Issue) {
    setMerging(true);
    setError(null);
    try {
      const saved = await api.triageIssue(other.id, { duplicateOf: id });
      setSimilar((list) => list.filter((s) => s.issue.id !== other.id));
      setMerged((list) => [saved, ...list]);
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setMerging(false);
    }
  }

  if (!issue.duplicateOf && similar.length === 0 && merged.length === 0) return null;
  const disabled = busy || merging;
  return (
    <section className="mt-4 rounded-xl bg-elevated p-3" aria-label="Similar reports">
      {issue.duplicateOf && (
        <p className="flex items-center gap-1.5 px-1 text-xs text-default">
          <GitMerge className="h-3.5 w-3.5 text-muted" aria-hidden />
          Merged into{" "}
          <Link to={path({ id: issue.duplicateOf, projectId })} className="text-emphasis underline underline-offset-4">
            another report
          </Link>
        </p>
      )}

      {similar.length > 0 && (
        <div className={issue.duplicateOf ? "mt-3" : undefined}>
          <Eyebrow className="flex items-center gap-1.5 px-1 pb-2">
            <Copy className="h-3 w-3" aria-hidden />
            {similar.length} similar {similar.length === 1 ? "report" : "reports"}
          </Eyebrow>
          <ul className="space-y-1">
            {similar.map(({ issue: other, score, reasons }) => (
              <li key={other.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-1 py-1.5">
                <Link to={path(other)} className="min-w-0 flex-1 truncate text-sm text-emphasis hover:underline">
                  {issueTitle(other)}
                </Link>
                <span className="shrink-0 text-xs text-muted" title={`${Math.round(score * 100)}% alike`}>
                  {reasonsLabel(reasons)}
                </span>
                {canMerge && (
                  <span className="flex shrink-0 gap-1">
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => void mergeHere(other)}>
                      Merge here
                    </Button>
                    {!issue.duplicateOf && (
                      <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onMergeInto(other.id)}>
                        <GitMerge /> Merge into it
                      </Button>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <p className="px-1 pt-1 text-xs text-muted">
            Found by page, element, console errors and wording. Nothing is merged until you choose.
          </p>
        </div>
      )}

      {merged.length > 0 && (
        <div className={issue.duplicateOf || similar.length > 0 ? "mt-3" : undefined}>
          <Eyebrow className="block px-1 pb-2">Merged here · {merged.length}</Eyebrow>
          <ul className="space-y-1 px-1">
            {merged.map((other) => (
              <li key={other.id} className="truncate text-xs">
                <Link to={path(other)} className="text-default hover:text-emphasis hover:underline">
                  {issueTitle(other)}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <p className="px-1 pt-2 text-xs text-error">{error}</p>}
    </section>
  );
}
