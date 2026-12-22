import { useEffect, useState } from "react";
import { useParams } from "react-router";
import type { SharedIssue } from "@tellfix/shared";

import { ReporterCard } from "../components/IssueReporter";
import { IssueSentry } from "../components/IssueSentry";
import { IssueTrail } from "../components/IssueTrail";
import { Lightbox } from "../components/Lightbox";
import { ReportEnvironment, ReportHeaderMeta, ReportMediaColumn, ReportTranscript } from "../components/ReportContent";
import { Loading } from "../components/ui/loading";
import { api } from "../lib/api";
import { getReportNoteDisplay, issueTitle } from "../lib/issue";
import { useAppEvents } from "../lib/use-app-events";
import { usePageTitle } from "../lib/page-title";
import { cn } from "../lib/utils";

function GuestBrand({ projectName }: { projectName?: string }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <img src="/assets/tellfix-logo.png" alt="" className="h-5 w-5 object-contain" width={20} height={20} />
        <span className="text-sm font-bold tracking-tight text-emphasis">tellfix</span>
        {projectName && <span className="text-xs text-muted">· {projectName}</span>}
      </div>
      <span className="text-xs text-muted">Shared report</span>
    </div>
  );
}

/** Keeps search engines out and the token-bearing URL out of any Referer.
 *  React hoists these into <head> while the page is shown. */
function GuestHead() {
  return (
    <>
      <meta name="robots" content="noindex, nofollow" />
      <meta name="referrer" content="no-referrer" />
    </>
  );
}

/**
 * Public read-only report page mounted at `/share/:token` outside
 * `ProtectedRoute`. Loads from `GET /api/shared/:token` with `redirects: false`
 * and `credentials: "omit"` so unauthenticated guests never redirect to
 * `/login` or `/billing`. Its files load from `/api/shared/:token/files/*`,
 * which stop working the moment the link is revoked or expires.
 */
export function SharedReport() {
  const { token } = useParams<{ token: string }>();
  const [result, setResult] = useState<{ token: string; issue: SharedIssue | null; unavailable: boolean } | null>(null);
  const [zoomUrl, setZoomUrl] = useState<string | null>(null);

  const current = token && result?.token === token ? result : null;
  const issue = current?.issue ?? null;
  const unavailable = !token || (current?.unavailable ?? false);

  usePageTitle(issue ? issueTitle(issue) : unavailable ? "Report unavailable" : null);

  const appEvents = useAppEvents(issue?.events, "omit");

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    api
      .getSharedIssue(token)
      .then((loaded) => {
        if (!cancelled) setResult({ token, issue: loaded, unavailable: false });
      })
      .catch(() => {
        if (!cancelled) setResult({ token, issue: null, unavailable: true });
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  if (unavailable) {
    return (
      <main id="main-content" tabIndex={-1} className="min-h-screen bg-background px-4 py-12 sm:px-6 focus-ring-none">
        <GuestHead />
        <div className="mx-auto max-w-lg rounded-xl bg-elevated p-6">
          <GuestBrand />
          <h1 className="text-lg font-bold tracking-tight text-emphasis">Report unavailable</h1>
          <p className="mt-2 text-sm text-default">
            This share link is invalid, expired, or has been revoked by the team.
          </p>
        </div>
      </main>
    );
  }

  if (!issue) {
    return (
      <main id="main-content" tabIndex={-1} className="min-h-screen bg-background px-4 py-6 sm:px-6 focus-ring-none">
        <GuestHead />
        <div className="mx-auto max-w-6xl">
          <GuestBrand />
          <Loading />
        </div>
      </main>
    );
  }

  const m = issue.metadata;
  const { noteIsTitle } = getReportNoteDisplay(issue.text);

  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen bg-background focus-ring-none">
      <GuestHead />
      <article className="mx-auto w-full max-w-6xl">
        <header className="px-4 pt-6 sm:px-6">
          <GuestBrand projectName={issue.projectName} />
          <h1
            className={cn(
              "text-lg font-bold tracking-tight text-emphasis wrap-anywhere",
              !noteIsTitle && "line-clamp-2",
            )}
          >
            {issueTitle(issue)}
          </h1>
          <ReportHeaderMeta issue={issue} />
        </header>

        <div className="mt-6 grid gap-8 p-4 pt-6 sm:p-6 lg:grid-cols-[minmax(0,1.75fr)_minmax(260px,1fr)]">
          <ReportMediaColumn issue={issue} appEvents={appEvents} onZoom={setZoomUrl} replayCredentials="omit" />

          <aside className="min-w-0">
            <ReporterCard identity={m.identity} fields={m.fields} reviewLink={m.reviewLink} />

            <ReportTranscript issue={issue} />

            <IssueSentry issue={issue} />

            <ReportEnvironment issue={issue} />

            <IssueTrail metadata={m} />
          </aside>
        </div>

        {zoomUrl && <Lightbox src={zoomUrl} onClose={() => setZoomUrl(null)} />}
      </article>
    </main>
  );
}
