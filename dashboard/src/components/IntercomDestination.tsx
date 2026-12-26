import { useCallback, useState } from "react";
import type { DestinationInputs } from "@tellfix/shared";

import { api } from "../lib/api";
import { INTERCOM_INSTALL_NOTICE, intercomInstallResult, syncsStatus } from "../lib/integrations";
import { useDestinationSettings } from "../lib/use-destination-settings";
import { usePick, usePickRejection } from "../lib/use-pick";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter } from "./DestinationControls";
import { OAuthDestinationCard, type OAuthSettingsRenderProps } from "./OAuthDestinationCard";
import { IntercomMark } from "./ProviderMark";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";
import { Select } from "./ui/select";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

/** No team: conversations land unassigned. */
const NO_TEAM = "";

/** Settings → Destinations → Intercom: install our app in a workspace, then
 *  pick the team inbox new conversations go to. Saved means every new report
 *  becomes a conversation. */
export function IntercomDestination({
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
  return (
    <OAuthDestinationCard
      provider="intercom"
      projectId={projectId}
      projectName={projectName}
      teamId={teamId}
      teamName={teamName}
      result={intercomInstallResult}
      start={api.startIntercomInstall}
      resolveNotice={(notice) => INTERCOM_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.intercom?.available)}
      unavailableText="Intercom isn't set up on this deployment."
      emptyIcon={<IntercomMark className="size-4 shrink-0" />}
      emptyText="Intercom: file every report as a conversation in your inbox."
      buttonIcon={<IntercomMark className="size-4" />}
      connectLabel="Connect Intercom"
      headerIcon={<IntercomMark className="size-4 shrink-0" />}
      selectLabel="Intercom workspace"
      addLabel="Add account"
      showAdd={false}
      showStatusBadge
      reauthMessage={(label) =>
        `Intercom no longer accepts Tellfix for ${label}: the app was uninstalled. Reports aren't being sent. Connect Intercom again; the team you picked stays as it is.`
      }
      reauthLabel="Reconnect Intercom"
      renderSettings={(props) => <ConversationSettings {...props} />}
    />
  );
}

function ConversationSettings(props: OAuthSettingsRenderProps<"intercom">) {
  const { connectionId: conn, destination, onChanged } = props;
  const saved = destination?.config;
  const [inboxId, setInboxId] = useState(saved?.team?.id ?? NO_TEAM);
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));

  const teams = usePick(useCallback(() => api.intercomTeams(conn), [conn]));
  usePickRejection([teams], onChanged);

  const inbox = teams.data?.some((t) => t.id === inboxId) ? inboxId : NO_TEAM;
  const draftKey = JSON.stringify([inbox, syncStatus]);
  // Until the teams load, a saved team can't be told from none.
  const ready = !!teams.data;
  const {
    busy,
    save: saveDestination,
    footerProps,
  } = useDestinationSettings({
    ...props,
    provider: "intercom",
    ready,
    draftKey,
    createLabel: "Send reports to Intercom",
    testLinkText: "see the conversation in Intercom",
  });

  function save() {
    if (!ready) return;
    const config: DestinationInputs["intercom"] = { ...(inbox !== NO_TEAM && { teamId: inbox }), syncStatus };
    saveDestination(config);
  }

  if (teams.error) return <StatusBanner className="text-xs">{teams.error}</StatusBanner>;
  if (!teams.data) return <Loading />;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-1"
    >
      <label className="block text-xs text-muted">
        Assign new conversations to
        <Select
          aria-label="Assign new conversations to"
          value={inbox}
          disabled={busy}
          className={selectClass}
          options={[
            { value: NO_TEAM, label: "Nobody (unassigned)" },
            ...teams.data.map((t) => ({ value: t.id, label: t.name })),
          ]}
          onValueChange={setInboxId}
        />
      </label>
      <p className="pt-1 text-xs text-muted">
        Each conversation starts from a new lead with the sender's name and what they wrote; the page, console errors
        and screenshot follow as an internal note{saved ? ` from ${saved.admin.name}` : ""}. Tellfix can't prove who
        sent a report, so it never files one as a contact you already have, and the lead gets the sender's email (so
        Intercom emails them) only while this project sends reporter emails, under General → Notifications.
      </p>

      <div className="pt-3">
        <Checkbox
          checked={syncStatus}
          onChange={setSyncStatus}
          disabled={busy}
          description={
            syncStatus
              ? "Intercom tells Tellfix when a conversation is closed or reopened, or the customer replies."
              : "Conversations and reports stay where they are on each side."
          }
          descriptionClassName="mt-2 text-xs text-muted"
        >
          Close conversations and resolve reports together, and reopen them together
        </Checkbox>
      </div>

      <DestinationSettingsFooter {...footerProps} />
    </form>
  );
}
