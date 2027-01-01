import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { MessageSquare } from "lucide-react";
import type { SharedComment, SharedIssue } from "@tellfix/shared";
import { Eyebrow } from "../components/Eyebrow";
import { ReporterCard } from "../components/IssueReporter";
import { IssueSentry } from "../components/IssueSentry";
import { IssueTrail } from "../components/IssueTrail";
import { Lightbox } from "../components/Lightbox";
import { ReportEnvironment, ReportHeaderMeta, ReportMediaColumn, ReportTranscript } from "../components/ReportContent";
import { Button } from "../components/ui/button";
import { FormField } from "../components/ui/form-field";
import { InlineRetryError } from "../components/ui/inline-retry-error";
import { Input } from "../components/ui/input";
import { useLiveAnnouncer } from "../components/ui/live-announcer-context";
import { LoadError } from "../components/ui/load-error";
import { Loading } from "../components/ui/loading";
import { StatusBanner } from "../components/ui/status-banner";
import { api, ApiError } from "../lib/api";
import { getReportNoteDisplay, issueTitle } from "../lib/issue";
import { useAppEvents } from "../lib/use-app-events";
import { useReplayTrailSync } from "../lib/use-replay-trail-sync";
import { usePageTitle } from "../lib/page-title";
import { cn, timeAgo } from "../lib/utils";

type LoadResult =
  | { token: string; attempt: number; status: "ready"; issue: SharedIssue }
  | { token: string; attempt: number; status: "unavailable" }
  | { token: string; attempt: number; status: "error"; message: string };

/** Without `branded` the project's name stands where Tellfix's would. */
function GuestBrand({ projectName, branded }: { projectName?: string; branded: boolean }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <div className="flex min-h-5 items-center gap-2">
        {branded ? (
          <>
            <img src="/assets/tellfix-logo.png" alt="" className="h-5 w-5 object-contain" width={20} height={20} />
            <span className="text-sm font-bold tracking-tight text-emphasis">tellfix</span>
            {projectName && <span className="text-xs text-muted">· {projectName}</span>}
          </>
        ) : (
          projectName && <span className="text-sm font-bold tracking-tight text-emphasis">{projectName}</span>
        )}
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
  const { announce } = useLiveAnnouncer();
  const [comments, setComments] = useState<SharedComment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const sectionRef = useRef<HTMLElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [guestName, setGuestName] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [body, setBody] = useState("");
  const [replyState, setReplyState] = useState<{ token: string; id: string; authorName: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const replyTarget = replyState?.token === token ? replyState : null;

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
  }, [token, attempt]);

  /** Retry goes away as it is pressed; keep focus on the comments section. */
  function retryComments() {
    sectionRef.current?.focus();
    setLoadError(null);
    setLoaded(false);
    setAttempt((n) => n + 1);
  }

  function startReply(root: SharedComment) {
    setReplyState({ token, id: root.id, authorName: root.authorName });
    setSubmitError(null);
    bodyRef.current?.focus();
  }

  function cancelReply() {
    setReplyState(null);
    setSubmitError(null);
    bodyRef.current?.focus();
  }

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
    const targetId = replyTarget?.id ?? null;
    // While busy the fields are read-only and the button aria-disabled, not
    // disabled: that would drop the guest's focus.
    setBusy(true);
    setSubmitError(null);
    try {
      const created = await api.createSharedComment(token, {
        guestName: trimmedName,
        ...(trimmedEmail && { guestEmail: trimmedEmail }),
        body: trimmedBody,
        ...(targetId && { parentCommentId: targetId }),
      });
      setComments((prev) => [...prev, created]);
      // Emptying the box disables the submit button, which would drop its focus.
      // A guest who has moved on to the rest of the page stays there.
      if (formRef.current?.contains(document.activeElement)) bodyRef.current?.focus();
      setBody("");
      setReplyState(null);
      announce(targetId ? "Reply posted." : "Comment posted.", "polite");
    } catch (err) {
      setSubmitError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section ref={sectionRef} tabIndex={-1} aria-label="Comments" className="space-y-4 focus-ring-none">
      <div className="flex items-baseline justify-between px-1">
        <Eyebrow as="h2">Comments</Eyebrow>
        {loaded && !loadError && <span className="text-xs text-muted tabular-nums">{comments.length}</span>}
      </div>

      {!loaded ? (
        <Loading label="Loading comments…" className="block px-1 text-xs" />
      ) : loadError ? (
        <InlineRetryError className="px-1" message={loadError} onRetry={retryComments} />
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
              <div className="flex items-center">
                <button
                  type="button"
                  onClick={() => startReply(root)}
                  disabled={busy}
                  aria-label={`Reply to ${root.authorName}`}
                  className="-ml-2 min-h-6 rounded-md px-2 py-1 text-xs font-bold text-muted focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis enabled:active:bg-interactive-hover disabled:cursor-not-allowed disabled:text-muted disabled:opacity-60"
                >
                  Reply
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <form
        ref={formRef}
        onSubmit={(e) => void handleSubmit(e)}
        onKeyDown={(e) => {
          // Escape while composing closes the input method's suggestions, not the reply.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape" && replyTarget && !busy) {
            e.preventDefault();
            cancelReply();
          }
        }}
        className="rounded-xl bg-elevated p-4 space-y-3"
      >
        {replyTarget && (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-background px-3 py-2">
            <span className="min-w-0 truncate text-xs text-default" title={replyTarget.authorName}>
              Replying to <span className="font-bold text-emphasis">{replyTarget.authorName}</span>
            </span>
            <button
              type="button"
              onClick={cancelReply}
              disabled={busy}
              className="-mr-1 min-h-6 shrink-0 rounded-md px-2 py-1 text-xs font-bold text-muted focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis enabled:active:bg-interactive-hover disabled:cursor-not-allowed disabled:text-muted disabled:opacity-60"
            >
              Cancel
            </button>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField
            id="guest-comment-name"
            label="Your name"
            className="space-y-1"
            labelClassName="text-xs text-muted"
          >
            {(control) => (
              <Input
                {...control}
                type="text"
                required
                autoComplete="name"
                maxLength={80}
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                readOnly={busy}
                placeholder="Jane Doe"
                className="h-8 rounded-md bg-background px-2.5 text-xs"
              />
            )}
          </FormField>
          <FormField
            id="guest-comment-email"
            label="Email (optional)"
            className="space-y-1"
            labelClassName="text-xs text-muted"
          >
            {(control) => (
              <Input
                {...control}
                type="email"
                autoComplete="email"
                maxLength={254}
                value={guestEmail}
                onChange={(e) => setGuestEmail(e.target.value)}
                readOnly={busy}
                placeholder="jane@example.com"
                className="h-8 rounded-md bg-background px-2.5 text-xs"
              />
            )}
          </FormField>
        </div>
        <div className="space-y-1">
          <label htmlFor="guest-comment-body" className="block text-xs text-muted">
            Comment
          </label>
          <textarea
            ref={bodyRef}
            id="guest-comment-body"
            required
            maxLength={4000}
            rows={3}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            readOnly={busy}
            placeholder={replyTarget ? "Write a reply…" : "Add a comment or extra details…"}
            className="w-full resize-y rounded-lg border border-interactive bg-background p-2.5 text-sm text-emphasis focus-ring placeholder:text-muted"
          />
        </div>
        {submitError && <StatusBanner className="text-xs">{submitError}</StatusBanner>}
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted">Visible to anyone with this share link</span>
          <Button type="submit" size="sm" aria-disabled={busy} disabled={!guestName.trim() || !body.trim()}>
            {busy ? "Posting…" : replyTarget ? "Post reply" : "Post comment"}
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

  // Until the report answers, nothing says whether it may carry Tellfix's
  // name, so it doesn't. A link that leads nowhere belongs to no plan.
  const branded = issue ? !issue.whiteLabel : unavailable;

  usePageTitle(issue ? issueTitle(issue) : unavailable ? "Report unavailable" : "Shared report", { branded });

  const appEvents = useAppEvents(issue?.events, "omit");
  const { replayRef, replayMeta, replayTime, replayMarkers, handleReplayMeta, handleReplayTime, seekReplayTo } =
    useReplayTrailSync(token && issue ? `${token}:${issue.id}` : token, issue?.metadata);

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
          <GuestBrand branded={branded} />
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
          <GuestBrand branded={branded} />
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
          <GuestBrand branded={branded} />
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
          <GuestBrand projectName={issue.projectName} branded={branded} />
          <h1
            title={!noteIsTitle ? issueTitle(issue) : undefined}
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
          <ReportMediaColumn
            issue={issue}
            appEvents={appEvents}
            onZoom={setZoomUrl}
            replayCredentials="omit"
            replayRef={replayRef}
            onReplayMeta={handleReplayMeta}
            onReplayTimeChange={handleReplayTime}
            replayMarkers={replayMarkers}
          >
            {issue.allowGuestComments && token && <GuestCommentsSection token={token} />}
          </ReportMediaColumn>

          <aside className="min-w-0">
            <ReporterCard identity={m.identity} fields={m.fields} reviewLink={m.reviewLink} />

            <ReportTranscript issue={issue} />

            <IssueSentry issue={issue} />

            <ReportEnvironment issue={issue} wrap />

            <IssueTrail
              metadata={m}
              reportedAt={issue.createdAt}
              replayStart={replayMeta?.startTime}
              replayTime={replayMeta ? replayTime : undefined}
              onSeek={replayMeta ? seekReplayTo : undefined}
            />
          </aside>
        </div>

        {zoomUrl && <Lightbox src={zoomUrl} onClose={() => setZoomUrl(null)} />}
      </article>
    </main>
  );
}
