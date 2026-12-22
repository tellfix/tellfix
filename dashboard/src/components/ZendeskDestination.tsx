import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { DestinationInputs, IntegrationConnection, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  ZENDESK_INSTALL_NOTICE,
  disconnectConfirmationText,
  pickConnectionId,
  stopSendingConfirmationText,
  syncsStatus,
  zendeskInstallResult,
  zendeskSubdomain,
  zendeskTags,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { useInstallCard } from "../lib/use-install-card";
import { usePick } from "../lib/use-pick";
import {
  Checkbox,
  DESTINATION_SELECT_CLASS,
  DestinationStatusBadge,
  InlineConfirm,
  OAuthConnectionHeader,
  SendTest,
  StopSending,
  TestReportLink,
} from "./DestinationControls";
import { ZendeskMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type ZendeskDestinationRecord = Extract<ProjectDestination, { provider: "zendesk" }>;

/** No group: Zendesk's default routing. */
const NO_GROUP = "";

/** Settings → Destinations → Zendesk: name the account, allow our app on its
 *  own Zendesk sign-in, then pick the group tickets go to. Saved means every
 *  new report becomes a ticket. */
export function ZendeskDestination({
  projectId,
  projectName,
  teamId,
  teamName,
}: {
  projectId: string;
  projectName: string;
  teamId: string;
  teamName: string;
}) {
  // The account the next sign-in is for: typed in, or a connection's own.
  const target = useRef("");
  const { notice, loaded, error, connecting, connectError, connect, changed } = useInstallCard({
    provider: "zendesk",
    projectId,
    teamId,
    result: zendeskInstallResult,
    start: (id) => api.startZendeskInstall(id, target.current),
  });
  const said = notice && ZENDESK_INSTALL_NOTICE[notice];
  const connectTo = (subdomain: string) => {
    target.current = subdomain;
    connect();
  };

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && (
        <StatusBanner variant={said.error ? "error" : "status"} className="mb-3 text-xs">
          {said.text}
        </StatusBanner>
      )}
      {error ? (
        <StatusBanner className="text-xs">{error}</StatusBanner>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.zendesk?.available ? (
        <p className="text-sm text-muted">Zendesk isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <ConnectAccount connecting={connecting} onConnect={connectTo} />
      ) : (
        <ConnectionForm
          key={loaded.destination?.id ?? "new"}
          projectId={projectId}
          projectName={projectName}
          teamName={teamName}
          connections={loaded.connections}
          destination={loaded.destination}
          connecting={connecting}
          onConnect={connectTo}
          onChanged={changed}
        />
      )}
      {connectError && <StatusBanner className="mt-3 text-xs">{connectError}</StatusBanner>}
    </div>
  );
}

/** Zendesk signs in on the account's own address, so it is asked for first. */
function ConnectAccount({ connecting, onConnect }: { connecting: boolean; onConnect: (subdomain: string) => void }) {
  const [typed, setTyped] = useState("");
  const subdomain = zendeskSubdomain(typed);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (subdomain) onConnect(subdomain);
      }}
    >
      <p className="flex items-center gap-2 text-sm text-default">
        <ZendeskMark className="size-4 shrink-0" /> Zendesk: file every report as a ticket your support team answers.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="block min-w-0 flex-1 text-xs text-muted">
          Zendesk address
          <Input
            aria-label="Zendesk address"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="acme.zendesk.com"
            disabled={connecting}
            className="mt-1"
          />
        </label>
        <Button type="submit" variant="outline" size="sm" disabled={connecting || !subdomain}>
          <ZendeskMark className="size-4" /> {connecting ? "Connecting…" : "Connect Zendesk"}
        </Button>
      </div>
      {typed.trim() && !subdomain && (
        <StatusBanner className="text-xs">That isn't a Zendesk address. It looks like acme.zendesk.com.</StatusBanner>
      )}
    </form>
  );
}

function ConnectionForm({
  projectId,
  projectName,
  teamName,
  connections,
  destination,
  connecting,
  onConnect,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  teamName: string;
  connections: IntegrationConnection[];
  destination: ZendeskDestinationRecord | null;
  connecting: boolean;
  onConnect: (subdomain: string) => void;
  onChanged: () => void;
}) {
  const [chosen, setConnectionId] = useState(destination?.connectionId ?? connections[0]?.id ?? "");
  // after a disconnect the picked id can be gone from the list
  const connectionId = pickConnectionId(chosen, connections, destination?.connectionId);
  const connection = connections.find((c) => c.id === connectionId);
  // One action for the whole card: a disconnect and a save or test below must
  // not run at once.
  const { busy, pending, setPending, error, run } = useDestinationAction();
  const [confirmAction, setConfirmAction] = useState<"disconnect" | "stop" | null>(null);

  const rejected = connection?.status === "needs_reauth";
  const saved = destination?.connectionId === connectionId ? destination : null;
  const reconnect = () => connection && onConnect(connection.externalId);

  return (
    <div className="space-y-3">
      <OAuthConnectionHeader
        icon={<ZendeskMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Zendesk account"
        status={
          <DestinationStatusBadge
            errorLabel={rejected ? "Needs reconnecting" : null}
            active={Boolean(saved)}
            enabled={saved?.enabled}
          />
        }
        addLabel="Add account"
        showAdd={false}
        busy={busy}
        connecting={connecting}
        onConnect={reconnect}
        onDisconnect={() => setConfirmAction("disconnect")}
        disconnectArmed={confirmAction === "disconnect"}
      />

      {confirmAction === "disconnect" && connection && (
        <InlineConfirm
          message={disconnectConfirmationText({
            label: connection.label,
            teamName,
            provider: "zendesk",
            usedByProjects: connection.usedByProjects,
          })}
          confirmLabel="Disconnect from team"
          busyLabel="Disconnecting…"
          busy={pending === "disconnect"}
          onConfirm={() =>
            void run("disconnect", async () => {
              await api.deleteConnection(connectionId);
              setConfirmAction(null);
              onChanged();
            })
          }
          onCancel={() => setConfirmAction(null)}
        />
      )}

      <div
        className={confirmAction === "disconnect" ? "pointer-events-none select-none opacity-40" : undefined}
        aria-hidden={confirmAction === "disconnect" || undefined}
      >
        {rejected ? (
          <div className="space-y-3">
            <StatusBanner className="text-sm">
              Zendesk no longer accepts Tellfix for {connection.label}: its access was revoked. Reports aren't being
              sent. Connect Zendesk again; the group and tags you picked stay as they are.
            </StatusBanner>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={reconnect}>
                <ZendeskMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Zendesk"}
              </Button>
            </div>
          </div>
        ) : (
          <TicketSettings
            key={connectionId}
            projectId={projectId}
            projectName={projectName}
            teamName={teamName}
            connectionId={connectionId}
            destination={saved}
            pending={pending}
            setPending={setPending}
            confirmingStop={confirmAction === "stop"}
            onRequestStop={() => setConfirmAction("stop")}
            onCancelStop={() => setConfirmAction(null)}
            onChanged={onChanged}
          />
        )}
      </div>
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
    </div>
  );
}

function TicketSettings({
  projectId,
  projectName,
  teamName,
  connectionId: conn,
  destination,
  pending,
  setPending,
  confirmingStop,
  onRequestStop,
  onCancelStop,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  teamName: string;
  connectionId: string;
  destination: ZendeskDestinationRecord | null;
  /** The card's: shared with its Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const [groupId, setGroupId] = useState(saved?.group?.id ?? NO_GROUP);
  const [tags, setTags] = useState(saved?.tags.join(" ") ?? "");
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);

  const groups = usePick(useCallback(() => api.zendeskGroups(conn), [conn]));
  const onRejected = useEffectEvent(onChanged);
  useEffect(() => {
    if (groups.rejected) onRejected();
  }, [groups.rejected]);

  const group = groups.data?.some((g) => g.id === groupId) ? groupId : NO_GROUP;
  const picked = zendeskTags(tags);
  const draftKey = JSON.stringify([group, picked, syncStatus]);
  // Until the groups load, a saved group can't be told from none.
  const ready = !!groups.data;
  const webhookMissing = !!destination && syncsStatus(saved) && !saved?.webhook;

  function save() {
    if (!ready) return;
    const config: DestinationInputs["zendesk"] = {
      ...(group !== NO_GROUP && { groupId: group }),
      tags: picked,
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      await api.saveDestination(projectId, "zendesk", { connectionId: conn, config, enabled: true });
      onChanged();
    });
  }

  if (groups.error) return <StatusBanner className="text-xs">{groups.error}</StatusBanner>;
  if (!groups.data) return <Loading />;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-1"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-muted">
          Assign new tickets to
          <Select
            aria-label="Assign new tickets to"
            value={group}
            disabled={busy}
            className={selectClass}
            options={[
              { value: NO_GROUP, label: "No group (Zendesk's default)" },
              ...groups.data.map((g) => ({ value: g.id, label: g.name })),
            ]}
            onValueChange={setGroupId}
          />
        </label>
        <label className="block text-xs text-muted">
          Tags on every ticket, besides tellfix
          <Input
            aria-label="Tags on every ticket"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            placeholder="feedback web"
            disabled={busy}
            className="mt-1"
          />
        </label>
      </div>
      <p className="pt-1 text-xs text-muted">
        The report goes in as an internal note, with the screenshot attached. Whoever connected Zendesk is the
        requester: Tellfix can't prove who sent a report, so Zendesk never emails them.
      </p>

      <div className="pt-3">
        <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
          Solve tickets and resolve reports together, and reopen them together
        </Checkbox>
        {syncStatus && webhookMissing ? (
          <StatusBanner className="mt-2 text-xs">
            Zendesk didn't let Tellfix add the webhook and trigger that tell it when a ticket's status changes, so that
            side doesn't sync yet. It takes a Zendesk admin's sign-in. Save again to retry.
          </StatusBanner>
        ) : (
          <p className="mt-2 text-xs text-muted">
            {syncStatus
              ? "Tellfix adds a webhook and a trigger in Zendesk, so Zendesk tells Tellfix when a ticket's status changes. That takes a Zendesk admin's sign-in."
              : "Tickets and reports stay where they are on each side."}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-3">
        {destination && (
          <>
            <StopSending disabled={busy} onStop={onRequestStop} />
            <SendTest
              disabled={busy}
              pending={pending === "test"}
              onTest={() =>
                void run("test", async () => {
                  setSent(null);
                  const ticket = await api.testDestination(projectId, "zendesk");
                  setSent({ url: ticket.url, draft: draftKey });
                })
              }
            />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
          {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to Zendesk"}
        </Button>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "zendesk" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "zendesk");
                onCancelStop();
                onChanged();
              })
            }
            onCancel={onCancelStop}
          />
        </div>
      )}
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
      <TestReportLink
        sent={sent}
        draftKey={draftKey}
        prefix="Test report created:"
        linkText="see the ticket in Zendesk"
        suffix=". It's safe to delete."
      />
    </form>
  );
}
