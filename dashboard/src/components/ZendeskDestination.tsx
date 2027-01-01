import { useCallback, useRef, useState } from "react";
import type { DestinationInputs } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  ZENDESK_INSTALL_NOTICE,
  syncsStatus,
  zendeskInstallResult,
  zendeskSubdomain,
  zendeskTags,
} from "../lib/integrations";
import { useDestinationSettings } from "../lib/use-destination-settings";
import { usePick, usePickRejection } from "../lib/use-pick";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter } from "./DestinationControls";
import { OAuthDestinationCard, type OAuthSettingsRenderProps } from "./OAuthDestinationCard";
import { ZendeskMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";
import { Select } from "./ui/select";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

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

  return (
    <OAuthDestinationCard
      provider="zendesk"
      projectId={projectId}
      projectName={projectName}
      teamId={teamId}
      teamName={teamName}
      result={zendeskInstallResult}
      start={(id) => api.startZendeskInstall(id, target.current)}
      resolveNotice={(notice) => ZENDESK_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.zendesk?.available)}
      unavailableText="Zendesk isn't set up on this deployment."
      renderEmpty={({ connecting, onConnect, onDismiss }) => (
        <ConnectAccount
          connecting={connecting}
          onConnect={(subdomain) => {
            target.current = subdomain;
            onConnect();
          }}
          onDismiss={onDismiss}
        />
      )}
      headerIcon={<ZendeskMark className="size-4 shrink-0" />}
      selectLabel="Zendesk account"
      addLabel="Add account"
      // A sign-in needs the account's address first, which "Add account" doesn't ask for.
      showAdd={false}
      showStatusBadge
      reauthMessage={(label) =>
        `Zendesk no longer accepts Tellfix for ${label}: its access was revoked. Reports aren't being sent. Connect Zendesk again; the group and tags you picked stay as they are.`
      }
      reauthLabel="Reconnect Zendesk"
      reauthIcon={<ZendeskMark className="size-4" />}
      onReconnect={(connection) => {
        target.current = connection.externalId;
      }}
      renderSettings={(props) => <TicketSettings {...props} />}
    />
  );
}

/** Zendesk signs in on the account's own address, so it is asked for first. */
function ConnectAccount({
  connecting,
  onConnect,
  onDismiss,
}: {
  connecting: boolean;
  onConnect: (subdomain: string) => void;
  onDismiss?: () => void;
}) {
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
        <label className="block min-w-48 flex-1 text-xs text-muted">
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
        <div className="flex shrink-0 items-center gap-2">
          {onDismiss && (
            <Button type="button" variant="ghost" size="sm" data-dismiss-card disabled={connecting} onClick={onDismiss}>
              Cancel
            </Button>
          )}
          <Button type="submit" variant="outline" size="sm" disabled={connecting || !subdomain}>
            <ZendeskMark className="size-4" /> {connecting ? "Connecting…" : "Connect Zendesk"}
          </Button>
        </div>
      </div>
      {typed.trim() && !subdomain && (
        <p className="text-xs text-error">That isn't a Zendesk address. It looks like acme.zendesk.com.</p>
      )}
    </form>
  );
}

function TicketSettings(props: OAuthSettingsRenderProps<"zendesk">) {
  const { connectionId: conn, destination, onChanged } = props;
  const saved = destination?.config;
  const [groupId, setGroupId] = useState(saved?.group?.id ?? NO_GROUP);
  const [tags, setTags] = useState(saved?.tags.join(" ") ?? "");
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));

  const groups = usePick(useCallback(() => api.zendeskGroups(conn), [conn]));
  usePickRejection([groups], onChanged);

  const group = groups.data?.some((g) => g.id === groupId) ? groupId : NO_GROUP;
  const picked = zendeskTags(tags);
  const draftKey = JSON.stringify([group, picked, syncStatus]);
  // Until the groups load, a saved group can't be told from none.
  const ready = !!groups.data;
  const webhookMissing = !!destination && syncsStatus(saved) && !saved?.webhook;
  const {
    busy,
    save: saveDestination,
    footerProps,
  } = useDestinationSettings({
    ...props,
    provider: "zendesk",
    ready,
    draftKey,
    createLabel: "Send reports to Zendesk",
    testLinkText: "see the ticket in Zendesk",
    testLinkSuffix: ". It's safe to delete.",
  });

  function save() {
    if (!ready) return;
    const config: DestinationInputs["zendesk"] = {
      ...(group !== NO_GROUP && { groupId: group }),
      tags: picked,
      syncStatus,
    };
    saveDestination(config);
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
        <Checkbox
          checked={syncStatus}
          onChange={setSyncStatus}
          disabled={busy}
          description={
            syncStatus && webhookMissing
              ? "Zendesk didn't let Tellfix add the webhook and trigger that tell it when a ticket's status changes, so that side doesn't sync yet. It takes a Zendesk admin's sign-in. Save again to retry."
              : syncStatus
                ? "Tellfix adds a webhook and a trigger in Zendesk, so Zendesk tells Tellfix when a ticket's status changes. That takes a Zendesk admin's sign-in."
                : "Tickets and reports stay where they are on each side."
          }
          descriptionClassName={syncStatus && webhookMissing ? "mt-2 text-xs text-error" : "mt-2 text-xs text-muted"}
        >
          Solve tickets and resolve reports together, and reopen them together
        </Checkbox>
      </div>

      <DestinationSettingsFooter {...footerProps} />
    </form>
  );
}
