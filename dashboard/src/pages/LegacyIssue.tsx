import { useEffect, useState } from "react";
import { Navigate, useParams } from "react-router";

import { LoadError } from "../components/ui/load-error";
import { Loading } from "../components/ui/loading";
import { api, isAuthRedirect } from "../lib/api";

/** Old `/issues/:id` links resolve the issue's project, then land in the inbox. */
export function LegacyIssue() {
  const { id } = useParams<{ id: string }>();
  const [target, setTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    api
      .getIssue(id)
      .then((issue) => {
        if (!cancelled) setTarget(`/projects/${issue.projectId}/issues/${issue.id}`);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [id, attempt]);

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  if (target) return <Navigate to={target} replace />;
  if (error) {
    return (
      <main id="main-content" tabIndex={-1} className="focus-ring-none">
        <LoadError variant="page" message={error} onRetry={retry} backLink={{ to: "/", label: "Back to projects" }} />
      </main>
    );
  }

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-h-dvh place-items-center bg-background px-6 focus-ring-none"
    >
      <Loading />
    </main>
  );
}
