import { useMemo, useState } from "react";
import { toast } from "sonner";
import type { CapturedMetadata } from "@tellfix/shared";
import { logsLabel } from "@tellfix/cli/src/environment.ts";
import { hasTrail } from "@tellfix/cli/src/timeline.ts";

import { useFlash } from "../lib/flash";
import {
  actionRows,
  buildCurl,
  consoleRows,
  formatPayload,
  relativeClock,
  requestRows,
  slowInteractionRows,
  type ActionRow,
  type ConsoleRow,
  type RequestRow,
  type SlowInteractionRow,
} from "../lib/trail";
import { cn } from "../lib/utils";
import { EmptyFilteredState } from "./EmptyFilteredState";
import { Eyebrow } from "./Eyebrow";
import { ScrollRegion } from "./ScrollRegion";
import { useLiveAnnouncer } from "./ui/live-announcer-context";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";

type FilterTab = "all" | "errors" | "failed" | "actions" | "slow";
type InspectTab = "headers" | "request" | "response";

type TrailItem =
  | { kind: "console"; key: string; at?: number; row: ConsoleRow }
  | { kind: "request"; key: string; at: number; row: RequestRow }
  | { kind: "action"; key: string; at: number; row: ActionRow }
  | { kind: "slow"; key: string; at: number; row: SlowInteractionRow };

export interface IssueTrailProps {
  metadata: CapturedMetadata;
  /** The report's ISO time: how long before it each slow interaction was,
   *  for a report without a replay to set the clock. */
  reportedAt?: string;
  /** Recording start epoch ms from SessionReplay, when a replay is present. */
  replayStart?: number;
  /** Current playback offset in ms from recording start. */
  replayTime?: number;
  /** Called with the entry's epoch ms when a timestamped row is clicked. */
  onSeek?: (at: number) => void;
}

/** `×3` after a line the page logged three times in a row. */
function Repeats({ row }: { row: ConsoleRow }) {
  if (row.repeats < 2) return null;
  return <span className="text-muted"> ×{row.repeats}</span>;
}

function defaultInspectTab(row: RequestRow): InspectTab {
  if (row.responseBody) return "response";
  if (row.requestHeaders || row.responseHeaders) return "headers";
  if (row.requestBody) return "request";
  return "headers";
}

function matchesQuery(item: TrailItem, needle: string): boolean {
  if (!needle) return true;
  if (item.kind === "console") {
    return item.row.text.toLowerCase().includes(needle) || item.row.level.toLowerCase().includes(needle);
  }
  if (item.kind === "slow") {
    return (
      "slow".includes(needle) ||
      item.row.kind.toLowerCase().includes(needle) ||
      Boolean(item.row.target?.toLowerCase().includes(needle))
    );
  }
  if (item.kind === "action") {
    return (
      item.row.type.toLowerCase().includes(needle) ||
      item.row.kind.toLowerCase().includes(needle) ||
      Boolean(item.row.target?.toLowerCase().includes(needle)) ||
      Boolean(item.row.label?.toLowerCase().includes(needle)) ||
      Boolean(item.row.address?.toLowerCase().includes(needle)) ||
      Boolean(item.row.url?.toLowerCase().includes(needle))
    );
  }
  const { row } = item;
  if (
    row.method.toLowerCase().includes(needle) ||
    row.address.toLowerCase().includes(needle) ||
    row.url.toLowerCase().includes(needle) ||
    row.outcome.toLowerCase().includes(needle)
  ) {
    return true;
  }
  if (row.requestBody?.toLowerCase().includes(needle)) return true;
  if (row.responseBody?.toLowerCase().includes(needle)) return true;
  if (
    row.requestHeaders &&
    Object.entries(row.requestHeaders).some(
      ([k, v]) => k.toLowerCase().includes(needle) || v.toLowerCase().includes(needle),
    )
  ) {
    return true;
  }
  if (
    row.responseHeaders &&
    Object.entries(row.responseHeaders).some(
      ([k, v]) => k.toLowerCase().includes(needle) || v.toLowerCase().includes(needle),
    )
  ) {
    return true;
  }
  return false;
}

function RequestDetails({ row }: { row: RequestRow }) {
  const [tab, setTab] = useState<InspectTab>(() => defaultInspectTab(row));
  const [copied, flashCopied] = useFlash(1500);
  const { announce } = useLiveAnnouncer();
  const curl = useMemo(() => buildCurl(row), [row]);

  const copyCurl = () => {
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard?.writeText) return;
    clipboard.writeText(curl).then(
      () => {
        flashCopied();
        announce("Copied as cURL to clipboard", "polite");
      },
      () => toast.error("Couldn't copy to the clipboard"),
    );
  };

  const hasHeaders = Boolean(row.requestHeaders || row.responseHeaders);

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => setTab(next as InspectTab)}
      className="mt-1 rounded-lg bg-background p-3"
    >
      {/* mb-3, not space-y-3: the hidden panels would give the shown one a bottom margin */}
      <div className="mb-3 flex items-center justify-between gap-2">
        <TabsList aria-label="Request details" className="flex-nowrap gap-4">
          {(["headers", "request", "response"] as const).map((key) => {
            const label = key === "headers" ? "Headers" : key === "request" ? "Request" : "Response";
            return (
              <TabsTrigger
                key={key}
                value={key}
                className="relative h-auto rounded-none border-b-2 border-transparent px-0 pb-1 text-xs text-muted before:absolute before:-inset-y-0.5 before:inset-x-0 before:content-[''] hover:bg-transparent hover:text-emphasis data-[state=active]:border-current data-[state=active]:bg-transparent data-[state=active]:font-bold data-[state=active]:text-emphasis"
              >
                {label}
              </TabsTrigger>
            );
          })}
        </TabsList>
        <button
          type="button"
          onClick={copyCurl}
          className="shrink-0 rounded-lg bg-elevated px-2.5 py-1 text-xs text-emphasis focus-ring hover:bg-interactive-hover"
        >
          {copied ? "Copied" : "Copy as cURL"}
        </button>
      </div>

      <TabsContent value="headers" className="space-y-2">
        {hasHeaders ? (
          <>
            {row.requestHeaders && (
              <div>
                <span className="mb-1 block text-xs text-muted">Request headers</span>
                <ScrollRegion
                  as="pre"
                  label="Request headers"
                  className="max-h-52 overflow-auto rounded-lg bg-elevated p-3 text-xs leading-relaxed text-default tabular-nums"
                >
                  <code>{JSON.stringify(row.requestHeaders, null, 2)}</code>
                </ScrollRegion>
              </div>
            )}
            {row.responseHeaders && (
              <div>
                <span className="mb-1 block text-xs text-muted">Response headers</span>
                <ScrollRegion
                  as="pre"
                  label="Response headers"
                  className="max-h-52 overflow-auto rounded-lg bg-elevated p-3 text-xs leading-relaxed text-default tabular-nums"
                >
                  <code>{JSON.stringify(row.responseHeaders, null, 2)}</code>
                </ScrollRegion>
              </div>
            )}
          </>
        ) : (
          <p className="rounded-lg bg-elevated p-3 text-xs text-muted">No headers captured</p>
        )}
      </TabsContent>

      <TabsContent value="request">
        {row.requestBody ? (
          <ScrollRegion
            as="pre"
            label="Request body"
            className="max-h-60 overflow-auto rounded-lg bg-elevated p-3 text-xs leading-relaxed text-default tabular-nums"
          >
            <code>{formatPayload(row.requestBody)}</code>
          </ScrollRegion>
        ) : (
          <p className="rounded-lg bg-elevated p-3 text-xs text-muted">No request body</p>
        )}
      </TabsContent>

      <TabsContent value="response">
        {row.responseBody ? (
          <ScrollRegion
            as="pre"
            label="Response body"
            className="max-h-60 overflow-auto rounded-lg bg-elevated p-3 text-xs leading-relaxed text-default tabular-nums"
          >
            <code>{formatPayload(row.responseBody)}</code>
          </ScrollRegion>
        ) : (
          <p className="rounded-lg bg-elevated p-3 text-xs text-muted">No response body</p>
        )}
      </TabsContent>
    </Tabs>
  );
}

/** The page's console messages, requests and slow interactions from just
 *  before the report: searchable, filterable, synced with SessionReplay, and
 *  expandable inline when opt-in redacted request payloads are present. */
export function IssueTrail({ metadata, reportedAt, replayStart, replayTime, onSeek }: IssueTrailProps) {
  const { errors, others } = useMemo(() => consoleRows(metadata), [metadata]);
  const requests = useMemo(() => requestRows(metadata), [metadata]);
  const actions = useMemo(() => actionRows(metadata, reportedAt), [metadata, reportedAt]);
  const slow = useMemo(() => slowInteractionRows(metadata, reportedAt), [metadata, reportedAt]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterTab>("all");
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const trailPresent = hasTrail(metadata);

  const items = useMemo<TrailItem[]>(() => {
    const allConsole: TrailItem[] = [...errors, ...others].map((row, i) => ({
      kind: "console",
      key: `c-${i}-${row.at ?? "none"}`,
      at: row.at,
      row,
    }));
    const allRequests: TrailItem[] = requests.map((row, i) => ({
      kind: "request",
      key: `r-${i}-${row.at}`,
      at: row.at,
      row,
    }));
    const allActions: TrailItem[] = actions.map((row, i) => ({
      kind: "action",
      key: `a-${i}-${row.at}`,
      at: row.at,
      row,
    }));
    const allSlow: TrailItem[] = slow.map((row, i) => ({
      kind: "slow",
      key: `s-${i}-${row.at}`,
      at: row.at,
      row,
    }));
    return [...allConsole, ...allRequests, ...allActions, ...allSlow].sort(
      (a, b) => (a.at ?? Number.NEGATIVE_INFINITY) - (b.at ?? Number.NEGATIVE_INFINITY),
    );
  }, [errors, others, requests, actions, slow]);

  const needle = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      items.filter((item) => {
        if (filter === "errors" && !(item.kind === "console" && item.row.level === "error")) return false;
        if (filter === "failed" && !(item.kind === "request" && item.row.failed)) return false;
        if (filter === "actions" && item.kind !== "action") return false;
        if (filter === "slow" && item.kind !== "slow") return false;
        return matchesQuery(item, needle);
      }),
    [items, filter, needle],
  );

  // Legacy reports (before trail existed): show console errors as before, or nothing.
  if (!trailPresent) {
    if (errors.length === 0) return null;
    return (
      <div className="mt-6">
        <Eyebrow as="h2" className="block px-1 pb-2 text-error">
          {logsLabel(metadata)} · {errors.length}
        </Eyebrow>
        <ul className="space-y-2 rounded-lg bg-error p-3">
          {errors.map((row, i) => (
            <li key={i} className="break-words text-xs leading-relaxed text-error">
              {row.text}
              <Repeats row={row} />
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (items.length === 0) return null;

  const failedCount = requests.filter((row) => row.failed).length;

  // Highlight the latest timestamped event at or before the current replay clock.
  let activeKey: string | null = null;
  if (replayStart !== undefined && replayTime !== undefined) {
    const currentEpoch = replayStart + replayTime;
    for (const item of visible) {
      if (item.at !== undefined && item.at <= currentEpoch) {
        activeKey = item.key;
      }
    }
  }

  const filterTabs: ReadonlyArray<{ key: FilterTab; label: string }> = [
    { key: "all", label: "All" },
    { key: "errors", label: `Errors · ${errors.length}` },
    { key: "failed", label: `Failed · ${failedCount}` },
    ...(actions.length > 0 ? [{ key: "actions", label: `Actions · ${actions.length}` } as const] : []),
    // Only reports that carry them; most pages have none.
    ...(slow.length > 0 ? [{ key: "slow", label: `Slow · ${slow.length}` } as const] : []),
  ];

  const trailList =
    visible.length === 0 ? (
      <EmptyFilteredState
        variant="compact"
        message="No matching events"
        onReset={() => {
          setQuery("");
          setFilter("all");
        }}
      />
    ) : (
      <ScrollRegion label="Trail events" className="max-h-96 overflow-y-auto overscroll-contain rounded-lg">
        <ul className="space-y-1">
          {visible.map((item) => {
            const clock = relativeClock(item.at, replayStart);
            const isActive = item.key === activeKey;

            if (item.kind === "console") {
              const isError = item.row.level === "error";
              const clickable = onSeek !== undefined && item.at !== undefined;
              const content = (
                <>
                  {clock !== undefined && (
                    <span className={cn("shrink-0 tabular-nums", isError ? "text-error" : "text-muted")}>{clock}</span>
                  )}
                  <span className={cn("shrink-0 font-bold", isError ? "text-error" : "text-muted")}>
                    {item.row.level}
                  </span>
                  <span className={cn("min-w-0 flex-1 break-words", isError ? "text-error" : "text-default")}>
                    {item.row.text}
                    <Repeats row={item.row} />
                  </span>
                </>
              );

              return (
                <li key={item.key} data-active={isActive ? "true" : undefined}>
                  {clickable ? (
                    <button
                      type="button"
                      onClick={() => item.at !== undefined && onSeek(item.at)}
                      className={cn(
                        "flex w-full items-baseline gap-2 rounded-lg px-2.5 py-2 text-left text-xs leading-relaxed focus-ring focus-ring-inset hover:bg-interactive-hover",
                        isActive && "bg-interactive-hover",
                      )}
                    >
                      {content}
                    </button>
                  ) : (
                    <div
                      className={cn(
                        "flex items-baseline gap-2 rounded-lg px-2.5 py-2 text-xs leading-relaxed",
                        isActive && "bg-interactive-hover",
                      )}
                    >
                      {content}
                    </div>
                  )}
                </li>
              );
            }

            if (item.kind === "action") {
              const { row } = item;
              const tooltip = row.url ?? row.target ?? row.label;
              const content = (
                <>
                  {clock !== undefined && <span className="shrink-0 tabular-nums text-muted">{clock}</span>}
                  <span className="shrink-0 font-bold text-muted">{row.type}</span>
                  <span className="min-w-0 flex-1 truncate text-default" title={tooltip}>
                    {row.type === "navigate" ? (
                      (row.address ?? row.url)
                    ) : row.type === "click" ? (
                      <>
                        {row.label && `"${row.label}"`}
                        {row.label && row.target && <span className="text-muted"> {row.target}</span>}
                        {!row.label && row.target}
                      </>
                    ) : (
                      row.target
                    )}
                    {row.repeats > 1 && <span className="text-muted"> ×{row.repeats}</span>}
                  </span>
                  {clock === undefined && row.before && (
                    <span className="shrink-0 tabular-nums text-muted">{row.before}</span>
                  )}
                </>
              );
              const rowClass = cn(
                "flex w-full items-baseline gap-2 rounded-lg px-2.5 py-2 text-left text-xs leading-relaxed",
                isActive && "bg-interactive-hover",
              );
              return (
                <li key={item.key} data-active={isActive ? "true" : undefined}>
                  {onSeek ? (
                    <button
                      type="button"
                      onClick={() => onSeek(row.at)}
                      className={cn(rowClass, "focus-ring focus-ring-inset hover:bg-interactive-hover")}
                    >
                      {content}
                    </button>
                  ) : (
                    <div className={rowClass}>{content}</div>
                  )}
                </li>
              );
            }

            if (item.kind === "slow") {
              const { row } = item;
              const content = (
                <>
                  {clock !== undefined && <span className="shrink-0 tabular-nums text-muted">{clock}</span>}
                  <span className="shrink-0 font-bold text-muted">slow</span>
                  <span className="min-w-0 flex-1 truncate text-default" title={row.target}>
                    {row.kind}
                    {row.target && <span className="text-muted"> on {row.target}</span>}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted">
                    {row.took}
                    {clock === undefined && row.before && <> · {row.before}</>}
                  </span>
                </>
              );
              const rowClass = cn(
                "flex w-full items-baseline gap-2 rounded-lg px-2.5 py-2 text-left text-xs leading-relaxed",
                isActive && "bg-interactive-hover",
              );
              return (
                <li key={item.key} data-active={isActive ? "true" : undefined}>
                  {onSeek ? (
                    <button
                      type="button"
                      onClick={() => onSeek(row.at)}
                      className={cn(rowClass, "focus-ring focus-ring-inset hover:bg-interactive-hover")}
                    >
                      {content}
                    </button>
                  ) : (
                    <div className={rowClass}>{content}</div>
                  )}
                </li>
              );
            }

            const { row } = item;
            const expanded = expandedKey === item.key;

            return (
              <li key={item.key} title={row.url} data-active={isActive ? "true" : undefined}>
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => {
                    setExpandedKey((prev) => (prev === item.key ? null : item.key));
                    onSeek?.(row.at);
                  }}
                  className={cn(
                    "flex w-full items-baseline justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs leading-relaxed focus-ring focus-ring-inset hover:bg-interactive-hover",
                    (isActive || expanded) && "bg-interactive-hover",
                  )}
                >
                  <span className="flex min-w-0 items-baseline gap-2">
                    {clock !== undefined && (
                      <span className={cn("shrink-0 tabular-nums", row.failed ? "text-error" : "text-muted")}>
                        {clock}
                      </span>
                    )}
                    {/* truncate-ok: the row's title is the full URL */}
                    <span className={cn("truncate", row.failed ? "text-error" : "text-default")}>
                      {row.method} {row.address}
                    </span>
                  </span>
                  <span className={cn("shrink-0 tabular-nums", row.failed ? "font-bold text-error" : "text-muted")}>
                    {row.outcome}
                    {row.took && <span className={row.failed ? "text-error" : "text-muted"}> · {row.took}</span>}
                  </span>
                </button>
                {expanded && <RequestDetails row={row} />}
              </li>
            );
          })}
        </ul>
      </ScrollRegion>
    );

  return (
    <section className="mt-6 space-y-3 rounded-xl bg-elevated p-4" aria-label="Trail">
      <h3 className="text-sm font-bold text-emphasis">Trail</h3>

      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search logs and requests"
        aria-label="Search logs and requests"
        className="w-full rounded-lg bg-background px-3 py-2 text-xs text-emphasis focus-ring [--focus-ring-width:1px]"
      />

      <Tabs value={filter} onValueChange={(next) => setFilter(next as FilterTab)} className="space-y-3">
        <TabsList aria-label="Trail filters" className="flex-nowrap gap-5">
          {filterTabs.map((tab) => (
            <TabsTrigger
              key={tab.key}
              value={tab.key}
              className="h-auto rounded-none border-b-2 border-transparent px-0 pb-1.5 text-xs text-muted hover:bg-transparent hover:text-emphasis data-[state=active]:border-current data-[state=active]:bg-transparent data-[state=active]:font-bold data-[state=active]:text-emphasis"
            >
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>

        {/* One panel for every filter, so the list keeps its scroll and its open request. */}
        <TabsContent value={filter}>{trailList}</TabsContent>
      </Tabs>
    </section>
  );
}
