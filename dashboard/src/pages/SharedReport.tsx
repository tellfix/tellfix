import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router";
import { ExternalLink, Lightbulb, MessageSquare, ZoomIn } from "lucide-react";
import type { SharedComment, SharedIssue } from "@tellfix/shared";
import { SessionReplay } from "@tellfix/replay";
import "@tellfix/replay/styles.css";

import { CopyButton } from "../components/CopyButton";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { Eyebrow } from "../components/Eyebrow";
import { AppSteps, CrashBlock, VideoWithTaps } from "../components/IssueAppEvents";
import { ReporterCard } from "../components/IssueReporter";
import { IssueSentry } from "../components/IssueSentry";
import { IssueTrail } from "../components/IssueTrail";
import { Lightbox } from "../components/Lightbox";
import { Button } from "../components/ui/button";
import { LoadError } from "../components/ui/load-error";
import { Loading } from "../components/ui/loading";
import { api, ApiError } from "../lib/api";
import {
  environmentMeta,
  importanceLabel,
  importSourceName,
  isAppReport,
  issueTitle,
  openableUrl,
  pageLabel,
} from "../lib/issue";
import { useAppEvents } from "../lib/use-app-events";
import { usePageTitle } from "../lib/page-title";
import { cn, timeAgo } from "../lib/utils";

type LoadResult =
  | { token: string; attempt: number; status: "ready"; issue: SharedIssue }
  | { token: string; attempt: number; status: "unavailable" }
  | { token: string; attempt: number; status: "error"; message: string };

function renderReplayFallback(error: Error, reset: () => void) {
  return <LoadError variant="inline" message={`Session replay failed: ${error.message}`} onRetry={reset} />;
}

function Figure({ label, aside, children }: { label: string; aside?: string; children: React.ReactNode }) {
  return (
    <figure>
      <div className="flex items-baseline justify-between px-1 pb-2">
        <Eyebrow as="h2">{label}</Eyebrow>
        {aside && <span className="text-xs text-muted">{aside}</span>}
      </div>
      {children}
    </figure>
  );
}

function Shot({ label, url, onZoom }: { label: string; url: string; onZoom: (u: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onZoom(url)}
      aria-label={`Enlarge ${label.toLowerCase()}`}
      className="group relative block w-full overflow-hidden rounded-xl"
    >
      <img src={url} alt={label} className="w-full cursor-zoom-in group-hover:opacity-95" />
      <span className="pointer-events-none absolute right-3 top-3 flex items-center gap-1 rounded-md bg-elevated px-2 py-1 text-xs text-emphasis opacity-0 group-hover:opacity-100">
        <ZoomIn className="h-3.5 w-3.5" /> Enlarge
      </span>
    </button>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-1 py-2 text-xs">
      <dt className="text-muted">{label}</dt>
      <dd className="mt-0.5 break-all text-emphasis">{value}</dd>
    </div>
  );
}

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

function GuestCommentsSection({ token }: { token: string }) {
  const [comments, setComments] = useState<SharedComment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [guestName, setGuestName] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getSharedComments(token)
      .then((rows) => {
        if (cancelled) return;
        setComments(rows);
        setLoaded(true);
        setLoadError(null);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setLoadError(err.message);
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const threads = useMemo(() => {
    const roots = comments.filter((c) => !c.parentCommentId);
    const repliesByParent = new Map<string, SharedComment[]>();
    for (const c of comments) {
      if (!c.parentCommentId) continue;
      const list = repliesByParent.get(c.parentCommentId) ?? [];
      list.push(c);
      repliesByParent.set(c.parentCommentId, list);
    }
    return roots.map((root) => ({ root, replies: repliesByParent.get(root.id) ?? [] }));
  }, [comments]);

  async function handleSubmit(e: React.SubmitEvent) {
    e.preventDefault();
    const trimmedName = guestName.trim();
    const trimmedBody = body.trim();
    const trimmedEmail = guestEmail.trim();
    if (!trimmedName || !trimmedBody || busy) return;
    setBusy(true);
    setSubmitError(null);
    try {
      const created = await api.createSharedComment(token, {
        guestName: trimmedName,
        ...(trimmedEmail && { guestEmail: trimmedEmail }),
        body: trimmedBody,
      });
      setComments((prev) => [...prev, created]);
      setBody("");
    } catch (err) {
      setSubmitError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Comments" className="space-y-4">
      <div className="flex items-baseline justify-between px-1">
        <Eyebrow as="h2">Comments</Eyebrow>
        {loaded && !loadError && <span className="text-xs text-muted tabular-nums">{comments.length}</span>}
      </div>

      {!loaded ? (
        <p className="px-1 text-xs text-muted">Loading comments…</p>
      ) : loadError ? (
        <p role="alert" className="px-1 text-xs text-error">
          {loadError}
        </p>
      ) : threads.length === 0 ? (
        <div className="rounded-xl bg-elevated px-4 py-5 text-center">
          <MessageSquare className="mx-auto mb-1.5 size-4 text-muted" aria-hidden />
          <p className="text-xs text-muted">No public comments yet. Add a comment below to share more context.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {threads.map(({ root, replies }) => (
            <div key={root.id} className="rounded-xl bg-elevated p-4 space-y-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="truncate text-xs font-bold text-emphasis" title={root.authorName}>
                    {root.authorName}
                  </span>
                  <span className="rounded-sm bg-background px-1.5 py-0.5 text-xs text-muted">
                    {root.authorKind === "team" ? "Team" : "Guest"}
                  </span>
                </div>
                <time dateTime={root.createdAt} className="shrink-0 text-xs text-muted">
                  {timeAgo(root.createdAt)}
                </time>
              </div>
              <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-default">{root.body}</p>
              {replies.length > 0 && (
                <div className="space-y-2 pl-3">
                  {replies.map((reply) => (
                    <div key={reply.id} className="rounded-lg bg-background p-3 space-y-1.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-bold text-emphasis" title={reply.authorName}>
                            {reply.authorName}
                          </span>
                          <span className="rounded-sm bg-elevated px-1.5 py-0.5 text-xs text-muted">
                            {reply.authorKind === "team" ? "Team" : "Guest"}
                          </span>
                        </div>
                        <time dateTime={reply.createdAt} className="shrink-0 text-xs text-muted">
                          {timeAgo(reply.createdAt)}
                        </time>
                      </div>
                      <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-default">
                        {reply.body}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} className="rounded-xl bg-elevated p-4 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="guest-comment-name" className="block text-xs text-muted">
              Your name
            </label>
            <input
              id="guest-comment-name"
              type="text"
              required
              maxLength={80}
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              disabled={busy}
              placeholder="Jane Doe"
              className="h-8 w-full rounded-md border border-interactive bg-background px-2.5 text-xs text-emphasis focus-ring placeholder:text-muted"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="guest-comment-email" className="block text-xs text-muted">
              Email (optional)
            </label>
            <input
              id="guest-comment-email"
              type="email"
              maxLength={254}
              value={guestEmail}
              onChange={(e) => setGuestEmail(e.target.value)}
              disabled={busy}
              placeholder="jane@example.com"
              className="h-8 w-full rounded-md border border-interactive bg-background px-2.5 text-xs text-emphasis focus-ring placeholder:text-muted"
            />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="guest-comment-body" className="block text-xs text-muted">
            Comment
          </label>
          <textarea
            id="guest-comment-body"
            required
            maxLength={4000}
            rows={3}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            disabled={busy}
            placeholder="Add a reply or extra details…"
            className="w-full resize-y rounded-lg border border-interactive bg-background p-2.5 text-sm text-emphasis focus-ring placeholder:text-muted"
          />
        </div>
        {submitError && (
          <p role="alert" className="text-xs text-error">
            {submitError}
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted">Visible to anyone with this share link</span>
          <Button type="submit" size="sm" disabled={busy || !guestName.trim() || !body.trim()}>
            {busy ? "Posting…" : "Post comment"}
          </Button>
        </div>
      </form>
    </section>
  );
}

/**
 * Public report page mounted at `/share/:token` outside `ProtectedRoute`.
 * Loads from `GET /api/shared/:token` with `redirects: false` and
 * `credentials: "omit"` so unauthenticated guests never redirect to
 * `/login` or `/billing`. Its files load from `/api/shared/:token/files/*`,
 * which stop working the moment the link is revoked or expires.
 * When `allowGuestComments` is enabled on the link, guests can also read
 * public comments and post new replies.
 */
export function SharedReport() {
  const { token } = useParams<{ token: string }>();
  const [result, setResult] = useState<LoadResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [zoomUrl, setZoomUrl] = useState<string | null>(null);

  const current = token && result?.token === token && result.attempt === attempt ? result : null;
  const issue = current?.status === "ready" ? current.issue : null;
  const unavailable = !token || current?.status === "unavailable";
  const loadError = current?.status === "error" ? current.message : null;

  usePageTitle(issue ? issueTitle(issue) : unavailable ? "Report unavailable" : null);

  const appEvents = useAppEvents(issue?.events, "omit");

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    api
      .getSharedIssue(token)
      .then((loaded) => {
        // Something between here and Tellfix can answer 200 with no report in it.
        if (!loaded?.metadata) throw new Error("No report in the answer");
        if (!cancelled) setResult({ token, attempt, status: "ready", issue: loaded });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
          setResult({ token, attempt, status: "unavailable" });
          return;
        }
        const message =
          err instanceof ApiError && err.status === 429
            ? "Too many requests. Wait a moment and try again."
            : "Couldn't load this shared report. Check your connection and try again.";
        setResult({ token, attempt, status: "error", message });
      });
    return () => {
      cancelled = true;
    };
  }, [token, attempt]);

  /** The button goes away with the error: focus moves to the page, not nowhere. */
  const retry = () => {
    document.querySelector<HTMLElement>("#main-content")?.focus();
    setAttempt((n) => n + 1);
  };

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

  if (loadError) {
    return (
      <main id="main-content" tabIndex={-1} className="min-h-screen bg-background px-4 py-12 sm:px-6 focus-ring-none">
        <GuestHead />
        <div className="mx-auto max-w-lg rounded-xl bg-elevated p-6">
          <GuestBrand />
          <LoadError variant="section" message={loadError} onRetry={retry} />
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
  const trimmedNote = issue.text?.trim() ?? "";
  const showNoteFigure = trimmedNote.length > 140 || /[\r\n]/.test(trimmedNote);
  const noteIsTitle = trimmedNote !== "" && !showNoteFigure;
  const transcript = issue.audio?.transcriptStatus
    ? { label: "Voice transcript", text: issue.audio.transcript, status: issue.audio.transcriptStatus }
    : issue.video?.transcriptStatus
      ? { label: "Recording transcript", text: issue.video.transcript, status: issue.video.transcriptStatus }
      : null;

  // Link the page or screen only when its URL is a valid http(s) address:
  // deep links, custom schemes, relative paths, and unparseable values stay plain text.
  const pageHref = openableUrl(m);
  const pageText = isAppReport(m) ? m.title.trim() || m.url : pageLabel(m.url);
  const pageLink = pageHref ? (
    <a
      href={pageHref}
      target="_blank"
      rel="noreferrer"
      title={pageText}
      className="flex min-w-0 max-w-full items-center gap-1 text-emphasis underline underline-offset-4"
    >
      <span className="truncate">{pageText}</span>
      <ExternalLink className="h-3 w-3 shrink-0" />
    </a>
  ) : (
    pageText && (
      <span className="min-w-0 max-w-full truncate text-emphasis" title={pageText}>
        {pageText}
      </span>
    )
  );

  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen bg-background focus-ring-none">
      <GuestHead />
      <article className="mx-auto w-full max-w-6xl">
        <header className="px-4 pt-6 sm:px-6">
          <GuestBrand projectName={issue.projectName} />
          <h1
            title={!noteIsTitle ? issueTitle(issue) : undefined}
            className={cn(
              "text-lg font-bold tracking-tight text-emphasis wrap-anywhere",
              !noteIsTitle && "line-clamp-2",
            )}
          >
            {issueTitle(issue)}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            {issue.kind === "feature" && (
              <span className="flex items-center gap-1 text-emphasis">
                <Lightbulb className="h-3.5 w-3.5" aria-hidden />
                Feature request
                {issue.importance && ` · ${importanceLabel(issue.importance)}`}
              </span>
            )}
            <span>{new Date(issue.createdAt).toLocaleString()}</span>
            {pageLink}
          </div>
        </header>

        <div className="mt-6 grid gap-8 p-4 pt-6 sm:p-6 lg:grid-cols-[minmax(0,1.75fr)_minmax(260px,1fr)]">
          <div className="min-w-0 space-y-6">
            {issue.session?.url && (
              <Figure label="Session replay" aside={issue.audio ? "with voice" : undefined}>
                <ErrorBoundary resetKey={issue.session.url} fallback={renderReplayFallback}>
                  <SessionReplay
                    url={issue.session.url}
                    audioUrl={issue.audio?.url}
                    vw={m.viewport.width}
                    vh={m.viewport.height}
                    credentials="omit"
                  />
                </ErrorBoundary>
              </Figure>
            )}
            {issue.crash && <CrashBlock crash={issue.crash} />}
            {issue.video?.url && (
              <Figure label="Screen recording" aside={appEvents?.state === "ready" ? "taps marked" : undefined}>
                {appEvents?.state === "ready" ? (
                  <VideoWithTaps url={issue.video.url} events={appEvents.events} viewport={m.viewport} />
                ) : (
                  <video controls src={issue.video.url} className="w-full rounded-xl" />
                )}
              </Figure>
            )}
            {issue.crop?.url && (
              <Figure
                label="Highlighted region"
                aside={
                  issue.region
                    ? `${issue.region.width}×${issue.region.height} · (${issue.region.x}, ${issue.region.y})`
                    : undefined
                }
              >
                <Shot label="Highlighted region" url={issue.crop.url} onZoom={setZoomUrl} />
              </Figure>
            )}
            {issue.screenshot?.url && (
              <Figure label={issue.session ? "Last frame" : "Full screenshot"}>
                <Shot
                  label={issue.session ? "Last frame" : "Full screenshot"}
                  url={issue.screenshot.url}
                  onZoom={setZoomUrl}
                />
              </Figure>
            )}
            {showNoteFigure && (
              <Figure label="Note">
                <p className="whitespace-pre-wrap rounded-xl bg-elevated p-4 text-sm leading-relaxed text-default wrap-anywhere">
                  {issue.text}
                </p>
              </Figure>
            )}
            {appEvents && <AppSteps loaded={appEvents} crash={issue.crash} />}
            {issue.audio && !issue.session && (
              <Figure label="Voice note">
                <audio controls src={issue.audio.url} className="w-full">
                  <track kind="captions" />
                </audio>
              </Figure>
            )}
            {issue.allowGuestComments && token && <GuestCommentsSection token={token} />}
          </div>

          <aside className="min-w-0">
            <ReporterCard identity={m.identity} fields={m.fields} reviewLink={m.reviewLink} />

            {transcript && (
              <div className="mb-6">
                <div className="flex items-center justify-between px-1 pb-2">
                  <Eyebrow as="h2">{transcript.label}</Eyebrow>
                  {transcript.text && <CopyButton text={transcript.text} />}
                </div>
                {transcript.text ? (
                  <p className="max-h-80 overflow-y-auto overscroll-contain whitespace-pre-wrap wrap-anywhere rounded-xl bg-elevated p-4 text-sm leading-relaxed text-default">
                    {transcript.text}
                  </p>
                ) : (
                  <p className="px-1 text-xs text-muted">
                    {transcript.status === "pending" ? "Transcribing…" : "Transcription failed."}
                  </p>
                )}
              </div>
            )}

            <IssueSentry issue={issue} />

            <Eyebrow as="h2" className="block px-1 pb-1">
              Environment
            </Eyebrow>
            <dl>
              {issue.imported && (
                <Meta
                  label="Imported from"
                  value={`${importSourceName(issue.imported.source)} · ${issue.imported.originalId}`}
                />
              )}
              {environmentMeta(m).map((row) => (
                <Meta key={row.label} label={row.label} value={row.value} />
              ))}
            </dl>

            <IssueTrail metadata={m} />
          </aside>
        </div>

        {zoomUrl && <Lightbox src={zoomUrl} onClose={() => setZoomUrl(null)} />}
      </article>
    </main>
  );
}
