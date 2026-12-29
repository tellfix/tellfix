import { Fragment, useRef, useState, type ReactNode } from "react";
import type { ConnectionStatus, IntegrationConnection, IntegrationsState, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import { disconnectConfirmationText, pickConnectionId } from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { useDestinationDismiss } from "../lib/use-destination-dismiss";
import { useInstallCard, type InstallProvider } from "../lib/use-install-card";
import {
  DestinationStatusBadge,
  InertDimmedSection,
  InlineConfirm,
  OAuthConnectionHeader,
} from "./DestinationControls";
import { Button } from "./ui/button";
import { LoadError } from "./ui/load-error";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";

interface OAuthNotice {
  text: string;
  error: boolean;
}

interface OAuthEmptyRenderProps {
  connecting: boolean;
  onConnect: () => void;
  onDismiss?: () => void;
}

export interface OAuthSettingsRenderProps<P extends InstallProvider> {
  projectId: string;
  projectName: string;
  teamName: string;
  state: IntegrationsState;
  connectionId: string;
  connectionStatus?: ConnectionStatus;
  destination: Extract<ProjectDestination, { provider: P }> | null;
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
  runAndRefresh: (kind: DestinationAction, action: () => Promise<unknown>) => Promise<void>;
}

type OAuthEmptyProps =
  | {
      renderEmpty: (props: OAuthEmptyRenderProps) => ReactNode;
      emptyIcon?: ReactNode;
      emptyText?: string;
      buttonIcon?: ReactNode;
      connectLabel?: string;
    }
  | {
      renderEmpty?: undefined;
      emptyIcon: ReactNode;
      emptyText: string;
      buttonIcon: ReactNode;
      connectLabel: string;
    };

type OAuthReauthProps<P extends InstallProvider> =
  | {
      reauthMessage: (label: string, destination: Extract<ProjectDestination, { provider: P }> | null) => ReactNode;
      reauthLabel: string;
      reauthIcon?: ReactNode;
      onReconnect?: (connection: IntegrationConnection) => void;
    }
  | {
      reauthMessage?: undefined;
      reauthLabel?: undefined;
      reauthIcon?: undefined;
      onReconnect?: undefined;
    };

type OAuthDestinationCardProps<P extends InstallProvider, N> = {
  provider: P;
  projectId: string;
  projectName: string;
  teamId: string;
  teamName: string;
  result: (search: URLSearchParams) => N | null;
  start: (projectId: string) => Promise<{ url: string }>;
  resolveNotice: (notice: N) => OAuthNotice | null;
  isAvailable: (state: IntegrationsState) => boolean;
  unavailableText: string;
  headerIcon: ReactNode;
  headerWrap?: boolean;
  selectLabel: string;
  addLabel: string;
  showAdd?: boolean;
  showStatusBadge?: boolean;
  renderSettings: (props: OAuthSettingsRenderProps<P>) => ReactNode;
} & OAuthEmptyProps &
  OAuthReauthProps<P>;

/** Shared outer card and connection shell for OAuth-backed destination cards. */
export function OAuthDestinationCard<P extends InstallProvider, N>({
  provider,
  projectId,
  projectName,
  teamId,
  teamName,
  result,
  start,
  resolveNotice,
  isAvailable,
  unavailableText,
  renderEmpty,
  emptyIcon,
  emptyText,
  buttonIcon,
  connectLabel,
  headerIcon,
  headerWrap = true,
  selectLabel,
  addLabel,
  showAdd = true,
  showStatusBadge = false,
  reauthMessage,
  reauthLabel,
  reauthIcon,
  onReconnect,
  renderSettings,
}: OAuthDestinationCardProps<P, N>) {
  const onDismiss = useDestinationDismiss();
  const { notice, loaded, error, connecting, connectError, connect, changed, retry } = useInstallCard({
    provider,
    projectId,
    teamId,
    result,
    start,
  });
  const said = notice !== null ? resolveNotice(notice) : null;
  const loadedDestination: ProjectDestination | null = loaded?.destination ?? null;

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && (
        <StatusBanner variant={said.error ? "error" : "status"} className="mb-3 text-xs">
          {said.text}
        </StatusBanner>
      )}
      {error ? (
        <LoadError variant="inline" compact message={error} onRetry={retry} />
      ) : !loaded ? (
        <Loading />
      ) : !isAvailable(loaded.state) ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted">{unavailableText}</p>
          {onDismiss && (
            <Button type="button" variant="ghost" size="sm" data-dismiss-card onClick={onDismiss}>
              Cancel
            </Button>
          )}
        </div>
      ) : loaded.connections.length === 0 ? (
        renderEmpty ? (
          renderEmpty({ connecting, onConnect: connect, onDismiss })
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="flex items-center gap-2 text-sm text-default">
              {emptyIcon} {emptyText}
            </p>
            <div className="flex shrink-0 items-center gap-2">
              {onDismiss && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-dismiss-card
                  disabled={connecting}
                  onClick={onDismiss}
                >
                  Cancel
                </Button>
              )}
              <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
                {buttonIcon} {connecting ? "Connecting…" : connectLabel}
              </Button>
            </div>
          </div>
        )
      ) : (
        <OAuthConnectionShell
          key={loadedDestination?.id ?? "new"}
          provider={provider}
          projectId={projectId}
          projectName={projectName}
          teamName={teamName}
          state={loaded.state}
          connections={loaded.connections}
          destination={loaded.destination}
          connecting={connecting}
          onConnect={connect}
          onChanged={changed}
          headerIcon={headerIcon}
          headerWrap={headerWrap}
          selectLabel={selectLabel}
          addLabel={addLabel}
          showAdd={showAdd}
          showStatusBadge={showStatusBadge}
          reauthMessage={reauthMessage}
          reauthLabel={reauthLabel}
          reauthIcon={reauthIcon ?? buttonIcon}
          onReconnect={onReconnect}
          renderSettings={renderSettings}
        />
      )}
      {connectError && <StatusBanner className="mt-3 text-xs">{connectError}</StatusBanner>}
    </div>
  );
}

function OAuthConnectionShell<P extends InstallProvider>({
  provider,
  projectId,
  projectName,
  teamName,
  state,
  connections,
  destination,
  connecting,
  onConnect,
  onChanged,
  headerIcon,
  headerWrap,
  selectLabel,
  addLabel,
  showAdd,
  showStatusBadge,
  reauthMessage,
  reauthLabel,
  reauthIcon,
  onReconnect,
  renderSettings,
}: {
  provider: P;
  projectId: string;
  projectName: string;
  teamName: string;
  state: IntegrationsState;
  connections: IntegrationConnection[];
  destination: Extract<ProjectDestination, { provider: P }> | null;
  connecting: boolean;
  onConnect: () => void;
  onChanged: () => void;
  headerIcon: ReactNode;
  headerWrap: boolean;
  selectLabel: string;
  addLabel: string;
  showAdd: boolean;
  showStatusBadge: boolean;
  reauthMessage?: (label: string, destination: Extract<ProjectDestination, { provider: P }> | null) => ReactNode;
  reauthLabel?: string;
  reauthIcon?: ReactNode;
  onReconnect?: (connection: IntegrationConnection) => void;
  renderSettings: (props: OAuthSettingsRenderProps<P>) => ReactNode;
}) {
  const destinationRecord: ProjectDestination | null = destination;
  const [chosen, setConnectionId] = useState(destinationRecord?.connectionId ?? connections[0]?.id ?? "");
  // after a disconnect the picked id can be gone from the list
  const connectionId = pickConnectionId(chosen, connections, destinationRecord?.connectionId);
  const connection = connections.find((c) => c.id === connectionId);
  // One action for the whole card: a disconnect and a save or test below must
  // not run at once.
  const { busy, pending, setPending, error, run } = useDestinationAction();
  const [confirmAction, setConfirmAction] = useState<"disconnect" | "stop" | null>(null);
  const disconnectRef = useRef<HTMLButtonElement>(null);

  const rejected = Boolean(reauthMessage && connection?.status === "needs_reauth");
  const saved = destinationRecord?.connectionId === connectionId ? destination : null;
  const savedRecord: ProjectDestination | null = saved;

  const runAndRefresh = (kind: DestinationAction, action: () => Promise<unknown>) =>
    run(kind, async () => {
      await action();
      setConfirmAction(null);
      // A test report changes nothing saved: reloading would only flicker.
      if (kind !== "test") onChanged();
    });

  return (
    <div className="space-y-3">
      <OAuthConnectionHeader
        wrap={headerWrap}
        icon={headerIcon}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel={selectLabel}
        status={
          showStatusBadge ? (
            <DestinationStatusBadge
              errorLabel={rejected ? "Needs reconnecting" : null}
              active={Boolean(saved)}
              enabled={savedRecord?.enabled}
            />
          ) : undefined
        }
        addLabel={addLabel}
        showAdd={showAdd && !rejected}
        busy={busy}
        connecting={connecting}
        onConnect={onConnect}
        onDisconnect={() => setConfirmAction("disconnect")}
        disconnectArmed={confirmAction === "disconnect"}
        disconnectRef={disconnectRef}
      />

      {confirmAction === "disconnect" && connection && (
        <InlineConfirm
          message={disconnectConfirmationText({
            label: connection.label,
            teamName,
            provider,
            usedByProjects: connection.usedByProjects,
          })}
          confirmLabel="Disconnect from team"
          busyLabel="Disconnecting…"
          busy={pending === "disconnect"}
          onConfirm={() => void runAndRefresh("disconnect", () => api.deleteConnection(connectionId))}
          onCancel={() => setConfirmAction(null)}
          returnFocusRef={disconnectRef}
        />
      )}

      <InertDimmedSection inactive={confirmAction === "disconnect"}>
        {rejected && connection && reauthMessage ? (
          <div className="space-y-3">
            <p className="text-sm text-error">{reauthMessage(connection.label, saved)}</p>
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || connecting}
                onClick={() => {
                  onReconnect?.(connection);
                  onConnect();
                }}
              >
                {reauthIcon} {connecting ? "Connecting…" : reauthLabel}
              </Button>
            </div>
          </div>
        ) : (
          <Fragment key={connectionId}>
            {renderSettings({
              projectId,
              projectName,
              teamName,
              state,
              connectionId,
              connectionStatus: connection?.status,
              destination: saved,
              pending,
              setPending,
              confirmingStop: confirmAction === "stop",
              onRequestStop: () => setConfirmAction("stop"),
              onCancelStop: () => setConfirmAction(null),
              onChanged,
              runAndRefresh,
            })}
          </Fragment>
        )}
      </InertDimmedSection>
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
    </div>
  );
}
