import type { Issue } from "@tellfix/shared";
import { frameLine, sentryRows } from "@tellfix/cli/src/sentry.ts";
import { ExternalLink } from "lucide-react";

import { Eyebrow } from "./Eyebrow";

/** The Sentry error, replay and trace the page had when the user reported,
 *  linked into sentry.io once the project knows its Sentry organization, and
 *  the event itself once the Team's Sentry connection has read it. */
export function IssueSentry({ issue }: { issue: Pick<Issue, "sentry" | "metadata"> }) {
  const sentry = issue.sentry ?? issue.metadata.sentry;
  if (!sentry) return null;
  const rows = sentryRows(sentry);
  const event = issue.sentry?.event;
  const linked = rows.some((row) => row.url);

  return (
    <div className="mb-6">
      <Eyebrow as="h2" className="block px-1 pb-2">
        Sentry
      </Eyebrow>
      <div className="space-y-2 rounded-xl bg-elevated p-4">
        {event && (
          <div className="pb-2">
            <p className="break-words text-sm font-bold text-emphasis">{event.title}</p>
            {(event.culprit || event.release || event.environment) && (
              <p className="mt-0.5 break-words text-xs text-muted">
                {[event.culprit, event.release && `release ${event.release}`, event.environment]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
            {event.frames.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs text-default">
                {event.frames.map((frame, i) => (
                  <li key={i} className="break-all">
                    {frameLine(frame)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {rows.map((row) => (
          <div key={row.label} className="flex items-baseline justify-between gap-4 text-xs">
            <span className="shrink-0 text-muted">{row.label.replace("Sentry ", "")}</span>
            {row.url ? (
              <a
                href={row.url}
                target="_blank"
                rel="noreferrer"
                title={row.id}
                className="inline-flex min-w-0 items-center gap-1 text-default hover:text-emphasis"
              >
                {/* truncate-ok: the link has the title */}
                <span className="truncate">{row.id}</span>
                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
              </a>
            ) : (
              <span className="truncate text-default" title={row.id}>
                {row.id}
              </span>
            )}
          </div>
        ))}
        {!linked && rows.length > 0 && (
          <p className="pt-1 text-xs text-muted">
            Add your Sentry organization in this project's settings to open these in Sentry.
          </p>
        )}
      </div>
    </div>
  );
}
