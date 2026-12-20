import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { IntegrationsState, ProjectDestination } from "@tellfix/shared";

import { api, isAuthRedirect } from "./api";

export interface DestinationData {
  state: IntegrationsState;
  destinations: ProjectDestination[];
}

export interface DestinationDataValue {
  data: DestinationData | null;
  error: string | null;
  reload: () => void;
  retry: () => void;
}

interface DestinationDataContextValue extends DestinationDataValue {
  teamId: string;
  projectId: string;
}

const DestinationDataContext = createContext<DestinationDataContextValue | null>(null);

/** Shares one team-integrations + project-destinations fetch with nested destination cards. */
export function DestinationDataProvider({
  teamId,
  projectId,
  value,
  children,
}: {
  teamId: string;
  projectId: string;
  value: DestinationDataValue;
  children?: ReactNode;
}) {
  const { data, error, reload, retry } = value;
  const ctx = useMemo(
    () => ({ teamId, projectId, data, error, reload, retry }),
    [teamId, projectId, data, error, reload, retry],
  );
  return createElement(DestinationDataContext.Provider, { value: ctx }, children);
}

/** Loads team integrations and project destinations together with cancellation and reload. */
export function useDestinationData(teamId: string, projectId: string): DestinationDataValue {
  const shared = useContext(DestinationDataContext);
  const useShared = shared !== null && shared.teamId === teamId && shared.projectId === projectId;

  const [data, setData] = useState<DestinationData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (useShared) return;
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
  }, [useShared, teamId, projectId, version]);

  const reload = useCallback(() => setVersion((n) => n + 1), []);
  const retry = useCallback(() => {
    setError(null);
    setVersion((n) => n + 1);
  }, []);

  if (useShared) {
    return {
      data: shared.data,
      error: shared.error,
      reload: shared.reload,
      retry: shared.retry,
    };
  }
  return { data, error, reload, retry };
}
