import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type {
  DestinationInputs,
  IntegrationConnection,
  NotionDestinationConfig,
  NotionProperty,
  NotionSchema,
  ProjectDestination,
} from "@tellfix/shared";

import { api } from "../lib/api";
import {
  disconnectConfirmationText,
  NOTION_INSTALL_NOTICE,
  notionInstallResult,
  notionSuggestedMapping,
  pickConnectionId,
  stopSendingConfirmationText,
  syncsStatus,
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
import { NotionMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type NotionDestinationRecord = Extract<ProjectDestination, { provider: "notion" }>;

/** No property (or option) picked. */
const NONE = "";

/** Settings → Destinations → Notion: approve our integration on Notion's
 *  screen (sharing the databases it may use there), then pick the database
 *  reports become pages in, and map its properties: the title, which
 *  status, select or checkbox says a page is done, and optionally a kind and
 *  an importance. Saved means every new report is sent. */
export function NotionDestination({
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
  const { notice, loaded, error, connecting, connectError, connect, changed } = useInstallCard({
    provider: "notion",
    projectId,
    teamId,
    result: notionInstallResult,
    start: api.startNotionInstall,
  });
  const said = notice && NOTION_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && <p className={`mb-3 text-xs ${said.error ? "text-error" : "text-default"}`}>{said.text}</p>}
      {error ? (
        <p className="text-xs text-error">{error}</p>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.notion?.available ? (
        <p className="text-sm text-muted">Notion isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <NotionMark className="size-4 shrink-0" /> Notion: file every report as a page in a database.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <NotionMark className="size-4" /> {connecting ? "Connecting…" : "Connect Notion"}
          </Button>
        </div>
      ) : (
        <ConnectionForm
          key={loaded.destination?.id ?? "new"}
          projectId={projectId}
          projectName={projectName}
          teamName={teamName}
          connections={loaded.connections}
          destination={loaded.destination}
          hearsNotion={loaded.state.notion.webhooks !== false}
          connecting={connecting}
          onConnect={connect}
          onChanged={changed}
        />
      )}
      {connectError && <p className="mt-3 text-xs text-error">{connectError}</p>}
    </div>
  );
}

function ConnectionForm({
  projectId,
  projectName,
  teamName,
  connections,
  destination,
  hearsNotion,
  connecting,
  onConnect,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  teamName: string;
  connections: IntegrationConnection[];
  destination: NotionDestinationRecord | null;
  /** Whether this deployment takes Notion's webhook events (NOTION_WEBHOOK_TOKEN). */
  hearsNotion: boolean;
  connecting: boolean;
  onConnect: () => void;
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

  return (
    <div className="space-y-3">
      <OAuthConnectionHeader
        icon={<NotionMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Notion workspace"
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
        onConnect={onConnect}
        onDisconnect={() => setConfirmAction("disconnect")}
        disconnectArmed={confirmAction === "disconnect"}
      />

      {confirmAction === "disconnect" && connection && (
        <InlineConfirm
          message={disconnectConfirmationText({
            label: connection.label,
            teamName,
            provider: "notion",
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
            <p className="text-sm text-error">
              Notion no longer accepts Tellfix for {connection.label}: the connection was removed in Notion, or its
              access lapsed. Reports aren't being sent. Connect Notion again; the database and mapping you picked stay
              as they are.
            </p>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
                <NotionMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Notion"}
              </Button>
            </div>
          </div>
        ) : (
          <PageSettings
            key={connectionId}
            projectId={projectId}
            projectName={projectName}
            teamName={teamName}
            connectionId={connectionId}
            destination={saved}
            hearsNotion={hearsNotion}
            pending={pending}
            setPending={setPending}
            confirmingStop={confirmAction === "stop"}
            onRequestStop={() => setConfirmAction("stop")}
            onCancelStop={() => setConfirmAction(null)}
            onChanged={onChanged}
          />
        )}
      </div>
      {error && <p className="text-xs text-error">{error}</p>}
    </div>
  );
}

interface Mapping {
  titleId: string;
  statusId: string;
  doneId: string;
  openId: string;
  kindId: string;
  importanceId: string;
}

/** The mapping a saved destination holds. */
function savedMapping(config: NotionDestinationConfig): Mapping {
  const status = config.status;
  return {
    titleId: config.title.id,
    statusId: status?.property.id ?? NONE,
    doneId: status && "done" in status ? status.done.id : NONE,
    openId: status && "open" in status ? (status.open?.id ?? NONE) : NONE,
    kindId: config.kind?.id ?? NONE,
    importanceId: config.importance?.id ?? NONE,
  };
}

/** The mapping with every pick that isn't in the schema (any more) left out. */
function fitted(m: Mapping, schema: NotionSchema): Mapping & { status?: NotionProperty } {
  const has = (id: string, types: readonly string[]) =>
    id !== NONE && schema.properties.some((p) => p.id === id && types.includes(p.type)) ? id : NONE;
  const statusId = has(m.statusId, ["status", "select", "checkbox"]);
  const status = schema.properties.find((p) => p.id === statusId);
  const option = (id: string) => (status?.options?.some((o) => o.id === id) ? id : NONE);
  return {
    titleId: has(m.titleId, ["title"]),
    statusId,
    doneId: option(m.doneId),
    openId: option(m.openId),
    kindId: has(m.kindId, ["select", "multi_select"]),
    importanceId: has(m.importanceId, ["select", "multi_select"]),
    ...(status && { status }),
  };
}

function PageSettings({
  projectId,
  projectName,
  teamName,
  connectionId: conn,
  destination,
  hearsNotion,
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
  destination: NotionDestinationRecord | null;
  hearsNotion: boolean;
  /** The card's: shared with its Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const [dataSourceId, setDataSourceId] = useState(saved?.dataSource.id ?? "");
  // Null until someone changes a pick: then the saved mapping, or one suggested from the schema.
  const [picked, setPicked] = useState<Mapping | null>(null);
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);

  const sources = usePick(useCallback(() => api.notionDataSources(conn), [conn]));
  // Only one database shared: nothing to choose.
  const source = dataSourceId || (sources.data?.length === 1 ? (sources.data[0]?.id ?? "") : "");
  const schema = usePick(
    useCallback(() => api.notionSchema(conn, source), [conn, source]),
    !!source,
  );

  // Notion turned the token down just now: the card has more to say about
  // that than these lists do.
  const onRejected = useEffectEvent(onChanged);
  const rejected = [sources, schema].some((l) => l.rejected);
  useEffect(() => {
    if (rejected) onRejected();
  }, [rejected]);

  const base =
    picked ??
    (saved && saved.dataSource.id === source
      ? savedMapping(saved)
      : schema.data
        ? notionSuggestedMapping(schema.data)
        : null);
  const mapping = base && schema.data ? fitted(base, schema.data) : null;
  const statusType = mapping?.status?.type;
  const options = mapping?.status?.options ?? [];
  const ready =
    !!mapping &&
    mapping.titleId !== NONE &&
    (mapping.statusId === NONE ||
      statusType === "checkbox" ||
      (mapping.doneId !== NONE &&
        (statusType === "select" || mapping.openId !== NONE) &&
        mapping.doneId !== mapping.openId));
  const draftKey = JSON.stringify([source, mapping, syncStatus]);
  const loadError = sources.error ?? schema.error;

  function change(patch: Partial<Mapping>) {
    if (mapping) setPicked({ ...mapping, ...patch });
  }

  function save() {
    if (!ready || !mapping) return;
    const config: DestinationInputs["notion"] = {
      dataSourceId: source,
      titlePropertyId: mapping.titleId,
      ...(mapping.statusId !== NONE && {
        status: {
          propertyId: mapping.statusId,
          ...(statusType !== "checkbox" && mapping.doneId !== NONE && { doneOptionId: mapping.doneId }),
          ...(statusType !== "checkbox" && mapping.openId !== NONE && { openOptionId: mapping.openId }),
        },
      }),
      ...(mapping.kindId !== NONE && { kindPropertyId: mapping.kindId }),
      ...(mapping.importanceId !== NONE && { importancePropertyId: mapping.importanceId }),
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      // Every new report is sent once saved: there's no paused state here.
      await api.saveDestination(projectId, "notion", { connectionId: conn, config, enabled: true });
      onChanged();
    });
  }

  if (sources.error) return <p className="text-xs text-error">{sources.error}</p>;
  if (!sources.data) return <Loading />;
  if (sources.data.length === 0) {
    return (
      <p className="text-sm text-muted">
        No databases are shared with Tellfix. Reconnect Notion and pick a database on Notion's screen, or add the
        Tellfix connection to one from the database's ••• menu in Notion.
      </p>
    );
  }

  const fields = schema.data?.properties ?? [];
  const of = (...types: string[]) =>
    fields.filter((p) => types.includes(p.type)).map((p) => ({ value: p.id, label: p.name }));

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
          Database
          <Select
            aria-label="Database"
            value={source}
            disabled={busy}
            className={selectClass}
            placeholder="Choose a database…"
            options={sources.data.map((s) => ({ value: s.id, label: s.name }))}
            onValueChange={(id) => {
              setDataSourceId(id);
              setPicked(null);
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          Title goes in
          <Select
            aria-label="Title goes in"
            value={mapping?.titleId ?? NONE}
            disabled={busy || !mapping}
            className={selectClass}
            placeholder={source ? "Loading…" : "Pick a database first"}
            options={of("title")}
            onValueChange={(id) => change({ titleId: id })}
          />
        </label>
        <label className="block text-xs text-muted">
          Status
          <Select
            aria-label="Status"
            value={mapping?.statusId ?? NONE}
            disabled={busy || !mapping}
            className={selectClass}
            options={[{ value: NONE, label: "None: don't track status" }, ...of("status", "select", "checkbox")]}
            onValueChange={(id) =>
              change({ statusId: id, doneId: NONE, openId: NONE, ...(id !== NONE && suggestedOptions(fields, id)) })
            }
          />
        </label>
        {mapping && statusType && statusType !== "checkbox" ? (
          <>
            <label className="block text-xs text-muted">
              Done means
              <Select
                aria-label="Done means"
                value={mapping.doneId}
                disabled={busy}
                className={selectClass}
                placeholder="Choose a value…"
                options={options.map((o) => ({ value: o.id, label: o.name }))}
                // The start value can't be done too: it asks again rather than show a value it no longer offers.
                onValueChange={(id) => change({ doneId: id, ...(id === mapping.openId && { openId: NONE }) })}
              />
            </label>
            <label className="block text-xs text-muted">
              New pages start as
              <Select
                aria-label="New pages start as"
                value={mapping.openId}
                disabled={busy}
                className={selectClass}
                placeholder="Choose a value…"
                options={[
                  ...(statusType === "select" ? [{ value: NONE, label: "Leave empty" }] : []),
                  ...options.filter((o) => o.id !== mapping.doneId).map((o) => ({ value: o.id, label: o.name })),
                ]}
                onValueChange={(id) => change({ openId: id })}
              />
            </label>
          </>
        ) : statusType === "checkbox" ? (
          <p className="self-end pb-2 text-xs text-muted">Checked means done.</p>
        ) : null}
        <label className="block text-xs text-muted">
          Bug or feature request goes in
          <Select
            aria-label="Kind goes in"
            value={mapping?.kindId ?? NONE}
            disabled={busy || !mapping}
            className={selectClass}
            options={[{ value: NONE, label: "None" }, ...of("select", "multi_select")]}
            onValueChange={(id) => change({ kindId: id })}
          />
        </label>
        <label className="block text-xs text-muted">
          Importance goes in
          <Select
            aria-label="Importance goes in"
            value={mapping?.importanceId ?? NONE}
            disabled={busy || !mapping}
            className={selectClass}
            options={[{ value: NONE, label: "None" }, ...of("select", "multi_select")]}
            onValueChange={(id) => change({ importanceId: id })}
          />
        </label>
      </div>

      {mapping && mapping.statusId !== NONE && (
        <div className="pt-3">
          <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
            Mark pages and reports done, and not done, on both sides
          </Checkbox>
          {syncStatus && !hearsNotion ? (
            <p className="mt-2 text-xs text-error">
              This deployment has no Notion webhook set up (NOTION_WEBHOOK_TOKEN), so a page changed in Notion doesn't
              move its report yet. Reports still move their pages.
            </p>
          ) : (
            <p className="mt-2 text-xs text-muted">
              {syncStatus
                ? "When the page's status changes in Notion, Tellfix hears within a few minutes: Notion gathers edits for about a minute before it says."
                : "Pages and reports stay as they are on each side."}
            </p>
          )}
        </div>
      )}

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
                  const page = await api.testDestination(projectId, "notion");
                  setSent({ url: page.url, draft: draftKey });
                })
              }
            />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
          {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to Notion"}
        </Button>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "notion" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "notion");
                onCancelStop();
                onChanged();
              })
            }
            onCancel={onCancelStop}
          />
        </div>
      )}
      {(error ?? loadError) && <p className="text-xs text-error">{error ?? loadError}</p>}
      <TestReportLink
        sent={sent}
        draftKey={draftKey}
        prefix="Test report created:"
        linkText="see the page in Notion"
        suffix=". It's safe to delete."
      />
    </form>
  );
}

/** Done and open values suggested for a status property just picked. */
function suggestedOptions(fields: readonly NotionProperty[], id: string): Partial<Mapping> {
  const p = fields.find((x) => x.id === id);
  if (!p || p.type === "checkbox") return {};
  const s = notionSuggestedMapping({ id: "", name: "", properties: [{ ...p, type: "status" }] });
  return { doneId: s.doneId, openId: p.type === "select" ? NONE : s.openId };
}
