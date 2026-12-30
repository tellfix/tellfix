import { Fragment, useRef, useState, type ReactNode } from "react";
import type { IntegrationConnection, IntegrationsState, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import { disconnectConfirmationText } from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { useDestinationData } from "../lib/use-destination-data";
import { useDestinationDismiss } from "../lib/use-destination-dismiss";
import { DestinationStatusBadge, DisconnectButton, InertDimmedSection, InlineConfirm } from "./DestinationControls";
import { Button } from "./ui/button";
import { LoadError } from "./ui/load-error";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";

type TokenDestinationProvider = "shortcut" | "azure-devops";

interface TokenDestinationSettingsProps<P extends TokenDestinationProvider> {
  connection: IntegrationConnection;
  destination: Extract<ProjectDestination, { provider: P }> | null;
  /** The card's: shared with its Change token and Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}

/** Shared card shell for token-authenticated destinations (Shortcut, Azure DevOps). */
export function TokenDestinationCard<P extends TokenDestinationProvider>({
  provider,
  icon,
  name,
  projectId,
  teamId,
  teamName,
  isAvailable,
  unavailableMessage,
  reauthMessage,
  renderTokenForm,
  renderSettings,
}: {
  provider: P;
  icon: ReactNode;
  name: string;
  projectId: string;
  teamId: string;
  teamName: string;
  isAvailable: (state: IntegrationsState) => boolean;
  unavailableMessage: string;
  reauthMessage: (label: string) => ReactNode;
  renderTokenForm: (args: {
    connection: IntegrationConnection | undefined;
    onConnected: () => void;
    onBusyChange: (busy: boolean) => void;
  }) => ReactNode;
  renderSettings: (props: TokenDestinationSettingsProps<P>) => ReactNode;
}) {
  const onDismiss = useDestinationDismiss();
  const { data, error, reload, retry } = useDestinationData(teamId, projectId);
  const [changingToken, setChangingToken] = useState(false);
  // A token being checked connects even if its card is gone: no Cancel meanwhile.
  const [checkingToken, setCheckingToken] = useState(false);
  // One action for the whole card: a disconnect and a save or test below must
  // not run at once.
  const { busy, pending, setPending, error: disconnectError, run } = useDestinationAction();
  const [confirmAction, setConfirmAction] = useState<"disconnect" | "stop" | null>(null);
  const disconnectRef = useRef<HTMLButtonElement>(null);

  const destination =
    data?.destinations.find((d): d is Extract<ProjectDestination, { provider: P }> => d.provider === provider) ?? null;
  const connections = data?.state.connections.filter((c) => c.provider === provider) ?? [];
  const connection = connections.find((c) => c.id === destination?.connectionId) ?? connections[0];

  const onConnected = () => {
    setChangingToken(false);
    reload();
  };

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {icon}
          <span className="text-sm text-emphasis">{name}</span>
          <DestinationStatusBadge
            errorLabel={connection?.status === "needs_reauth" ? "Needs a new token" : null}
            active={Boolean(destination)}
            enabled={destination?.enabled ?? true}
          />
        </div>
        {connection ? (
          <div className="flex items-center gap-1">
            <span className="mr-1 text-xs text-muted">{connection.label} · token</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setConfirmAction(null);
                setChangingToken((v) => !v);
              }}
            >
              {changingToken ? "Cancel" : "Change token"}
            </Button>
            <DisconnectButton
              ref={disconnectRef}
              disabled={busy}
              armed={confirmAction === "disconnect"}
              onDisconnect={() => {
                setChangingToken(false);
                setConfirmAction("disconnect");
              }}
            />
          </div>
        ) : (
          onDismiss && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-dismiss-card
              disabled={checkingToken}
              onClick={onDismiss}
            >
              Cancel
            </Button>
          )
        )}
      </div>

      {confirmAction === "disconnect" && connection && (
        <div className="mt-3">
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
            onConfirm={() =>
              void run("disconnect", async () => {
                await api.deleteConnection(connection.id);
                setConfirmAction(null);
                setChangingToken(false);
                reload();
              })
            }
            onCancel={() => setConfirmAction(null)}
            returnFocusRef={disconnectRef}
          />
        </div>
      )}

      {disconnectError && <StatusBanner className="mt-2 text-xs">{disconnectError}</StatusBanner>}

      <InertDimmedSection inactive={confirmAction === "disconnect"} className="mt-3">
        {error ? (
          <LoadError variant="inline" compact message={error} onRetry={retry} />
        ) : !data ? (
          <Loading />
        ) : !isAvailable(data.state) ? (
          <p className="text-sm text-muted">{unavailableMessage}</p>
        ) : !connection || changingToken ? (
          renderTokenForm({ connection, onConnected, onBusyChange: setCheckingToken })
        ) : connection.status === "needs_reauth" ? (
          <>
            <p className="text-sm text-error">{reauthMessage(connection.label)}</p>
            {renderTokenForm({ connection, onConnected, onBusyChange: setCheckingToken })}
          </>
        ) : (
          <Fragment key={`${connection.id}:${destination?.id ?? "new"}`}>
            {renderSettings({
              connection,
              destination,
              pending,
              setPending,
              confirmingStop: confirmAction === "stop",
              onRequestStop: () => setConfirmAction("stop"),
              onCancelStop: () => setConfirmAction(null),
              onChanged: reload,
            })}
          </Fragment>
        )}
      </InertDimmedSection>
    </div>
  );
}
