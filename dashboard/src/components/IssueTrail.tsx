import type { CapturedMetadata } from "@tellfix/shared";
import { logsLabel } from "@tellfix/cli/src/environment.ts";

import { consoleRows, othersLabel, requestRows, type ConsoleRow } from "../lib/trail";
import { cn } from "../lib/utils";
import { Eyebrow } from "./Eyebrow";

/** `×3` after a line the page logged three times in a row. */
function Repeats({ row }: { row: ConsoleRow }) {
  if (row.repeats < 2) return null;
  return <span className="text-muted"> ×{row.repeats}</span>;
}

/** The page's console messages and requests from just before the report:
 *  errors in red as they always were, the rest in a quiet list. */
export function IssueTrail({ metadata }: { metadata: CapturedMetadata }) {
  const { errors, others } = consoleRows(metadata);
  const requests = requestRows(metadata);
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
    </>
  );
}
