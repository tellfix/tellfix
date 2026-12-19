import { useCallback, useEffect, useState } from "react";
import type { IntegrationsState, ProjectDestination } from "@tellfix/shared";

import { api, isAuthRedirect } from "./api";

export interface DestinationData {
  state: IntegrationsState;
  destinations: ProjectDestination[];
}

/** Loads team integrations and project destinations together with cancellation and reload. */
export function useDestinationData(teamId: string, projectId: string) {
  const [data, setData] = useState<DestinationData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.getIntegrations(teamId), api.listDestinations(projectId)])
      .then(([state, destinations]) => {
        if (cancelled) return;
        setData({ state, destinations });
        setError(null);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [teamId, projectId, version]);

  const reload = useCallback(() => setVersion((n) => n + 1), []);
  const retry = useCallback(() => {
    setError(null);
    setVersion((n) => n + 1);
  }, []);
  return { data, error, reload, retry };
}
