import type { CapturedMetadata } from "@tellfix/shared";
import { logsLabel } from "@tellfix/cli/src/environment.ts";

import { consoleRows, othersLabel, requestRows, slowInteractionRows, type ConsoleRow } from "../lib/trail";
import { cn } from "../lib/utils";
import { Eyebrow } from "./Eyebrow";

/** `×3` after a line the page logged three times in a row. */
function Repeats({ row }: { row: ConsoleRow }) {
  if (row.repeats < 2) return null;
  return <span className="text-muted"> ×{row.repeats}</span>;
}

/** The page's console messages, requests and slow interactions from just
 *  before the report: errors in red as they always were, the rest in quiet
 *  lists. `reportedAt` (the report's ISO time) says how long before it each
 *  slow interaction was. */
export function IssueTrail({ metadata, reportedAt }: { metadata: CapturedMetadata; reportedAt?: string }) {
  const { errors, others } = consoleRows(metadata);
  const requests = requestRows(metadata);
  const slow = slowInteractionRows(metadata, reportedAt);
  const failed = requests.filter((row) => row.failed).length;
  const othersTitle = othersLabel(others);
  // A list of warnings says so once, in its label; a mixed one names each line's level.
  const mixed = othersTitle !== "Console warnings";

  return (
    <>
      {errors.length > 0 && (
        <div className="mt-6">
          <Eyebrow className="block px-1 pb-2 text-error">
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
      )}

      {others.length > 0 && (
        <div className="mt-6">
          <Eyebrow className="block px-1 pb-2">
            {othersTitle} · {others.length}
          </Eyebrow>
          <ul className="max-h-80 space-y-2 overflow-y-auto overscroll-contain rounded-lg bg-elevated p-3">
            {others.map((row, i) => (
              <li key={i} className="break-words text-xs leading-relaxed text-default">
                {mixed && <span className="text-muted">{row.level} </span>}
                {row.text}
                <Repeats row={row} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {requests.length > 0 && (
        <div className="mt-6">
          <Eyebrow className="block px-1 pb-2">
            Requests · {requests.length}
            {failed > 0 && <span className="text-error"> · {failed} failed</span>}
          </Eyebrow>
          <ul className="max-h-80 space-y-2 overflow-y-auto overscroll-contain rounded-lg bg-elevated p-3">
            {requests.map((row, i) => (
              <li key={i} className="flex items-baseline gap-2 text-xs leading-relaxed" title={row.url}>
                <span className="min-w-8 shrink-0 text-muted">{row.method}</span>
                <span className="min-w-0 flex-1 truncate text-default">{row.address}</span>
                <span className={cn("shrink-0 tabular-nums", row.failed ? "text-error" : "text-muted")}>
                  {row.outcome}
                  {row.took && <span className="text-muted"> · {row.took}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {slow.length > 0 && (
        <div className="mt-6">
          <Eyebrow className="block px-1 pb-2">Slow interactions · {slow.length}</Eyebrow>
          <ul className="max-h-80 space-y-2 overflow-y-auto overscroll-contain rounded-lg bg-elevated p-3">
            {slow.map((row, i) => (
              <li key={i} className="flex items-baseline gap-2 text-xs leading-relaxed" title={row.target}>
                <span className="shrink-0 text-muted">{row.kind}</span>
                <span className="min-w-0 flex-1 truncate text-default">{row.target ?? "–"}</span>
                <span className="shrink-0 tabular-nums text-default">
                  {row.took}
                  {row.before && <span className="text-muted"> · {row.before}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
