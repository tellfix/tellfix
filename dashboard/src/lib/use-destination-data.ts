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

export const DestinationDataContext = createContext<DestinationDataContextValue | null>(null);

function useDestinationDataState(teamId: string, projectId: string, enabled: boolean): DestinationDataValue {
  const currentKey = `${teamId}:${projectId}`;
  const [state, setState] = useState<{
    key: string;
    data: DestinationData | null;
    error: string | null;
  }>({ key: currentKey, data: null, error: null });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    Promise.all([api.getIntegrations(teamId), api.listDestinations(projectId)])
      .then(([integrations, destinations]) => {
        if (cancelled) return;
        setState({ key: currentKey, data: { state: integrations, destinations }, error: null });
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) {
          setState((prev) => ({
            key: currentKey,
            data: prev.key === currentKey ? prev.data : null,
            error: e.message,
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [teamId, projectId, currentKey, version, enabled]);

  const reload = useCallback(() => setVersion((n) => n + 1), []);
  const retry = useCallback(() => {
    setState((prev) => ({
      key: currentKey,
      data: prev.key === currentKey ? prev.data : null,
      error: null,
    }));
    setVersion((n) => n + 1);
  }, [currentKey]);

  const data = state.key === currentKey ? state.data : null;
  const error = state.key === currentKey ? state.error : null;
  return { data, error, reload, retry };
}

/** Shares a single integrations + destinations fetch across all destination cards for a project. */
export function DestinationDataProvider({
  teamId,
  projectId,
  value: providedValue,
  children,
}: {
  teamId: string;
  projectId: string;
  value?: DestinationDataValue;
  children?: ReactNode;
}) {
  const fetched = useDestinationDataState(teamId, projectId, providedValue === undefined);
  const { data, error, reload, retry } = providedValue ?? fetched;
  const value = useMemo<DestinationDataContextValue>(
    () => ({ teamId, projectId, data, error, reload, retry }),
    [teamId, projectId, data, error, reload, retry],
  );
  return createElement(DestinationDataContext.Provider, { value }, children);
}

/** Loads team integrations and project destinations together with cancellation and reload. */
export function useDestinationData(teamId: string, projectId: string): DestinationDataValue {
  const ctx = useContext(DestinationDataContext);
  const matches = ctx !== null && ctx.teamId === teamId && ctx.projectId === projectId;
  const local = useDestinationDataState(teamId, projectId, !matches);
  return matches ? { data: ctx.data, error: ctx.error, reload: ctx.reload, retry: ctx.retry } : local;
}
