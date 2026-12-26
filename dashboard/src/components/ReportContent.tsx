import { useState, type ReactNode, type Ref } from "react";
import { Download, ExternalLink, FileText, Lightbulb, ZoomIn } from "lucide-react";
import type { Issue, IssueAttachment, Region } from "@tellfix/shared";
import {
  SessionReplay,
  type SessionReplayHandle,
  type SessionReplayMarker,
  type SessionReplayMeta,
} from "@tellfix/replay";
import "@tellfix/replay/styles.css";

import {
  environmentMeta,
  getReportNoteDisplay,
  importanceLabel,
  importSourceName,
  isAppReport,
  openableUrl,
  pageLabel,
} from "../lib/issue";
import type { AppEventsLoad } from "../lib/use-app-events";
import { CopyButton } from "./CopyButton";
import { ErrorBoundary } from "./ErrorBoundary";
import { Eyebrow } from "./Eyebrow";
import { AppSteps, CrashBlock, VideoWithTaps } from "./IssueAppEvents";
import { ScrollRegion } from "./ScrollRegion";
import { LoadError } from "./ui/load-error";

/** Structural subset of report fields shared by authenticated `Issue` and
 *  read-only guest `SharedIssue` payloads. */
type ReportIssue = Pick<
  Issue,
  | "createdAt"
  | "kind"
  | "importance"
  | "text"
  | "screenshot"
  | "crop"
  | "video"
  | "session"
  | "crash"
  | "audio"
  | "attachments"
  | "region"
  | "metadata"
  | "imported"
>;

function renderReplayFallback(error: Error, reset: () => void) {
  return <LoadError variant="inline" message={`Session replay failed: ${error.message}`} onRetry={reset} />;
}

function Figure({ label, aside, children }: { label: string; aside?: string; children: ReactNode }) {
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

interface Size {
  width: number;
  height: number;
}

/** The size of the close-up the backend cuts out of a screenshot of the window
 *  (cropRegionSync): a marked element can reach outside it. */
function cropSize(region: Region | undefined, viewport: Size): Size | undefined {
  return (
    region && {
      width: Math.min(region.width, viewport.width - Math.max(0, region.x)),
      height: Math.min(region.height, viewport.height - Math.max(0, region.y)),
    }
  );
}

/** `size` only holds the picture's place until it loads, then its own shape
 *  counts: a full-page or cropped screenshot isn't shaped like the window. */
function Shot({ label, url, size, onZoom }: { label: string; url: string; size?: Size; onZoom: (u: string) => void }) {
  const [failed, setFailed] = useState(false);
  const hold = size && !failed && size.width > 0 && size.height > 0 ? size : undefined;
  return (
    <button
      type="button"
      onClick={() => onZoom(url)}
      aria-label={`Enlarge ${label.toLowerCase()}`}
      className="group relative block w-full overflow-hidden rounded-xl bg-elevated focus-ring focus-ring-inset"
    >
      <img
        src={url}
        alt={label}
        width={hold?.width}
        height={hold?.height}
        onError={() => setFailed(true)}
        className="h-auto w-full cursor-zoom-in group-hover:opacity-95"
      />
      <span className="pointer-events-none absolute right-3 top-3 flex items-center gap-1 rounded-md bg-elevated px-2 py-1 text-xs text-emphasis opacity-0 group-hover:opacity-100">
        <ZoomIn className="h-3.5 w-3.5" /> Enlarge
      </span>
    </button>
  );
}

function Meta({ label, value, wrap }: { label: string; value: string; wrap: boolean }) {
  if (wrap)
    return (
      <div className="px-1 py-2 text-xs">
        <dt className="text-muted">{label}</dt>
        <dd className="mt-0.5 break-all text-emphasis">{value}</dd>
      </div>
    );
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-xs">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="truncate text-default" title={value}>
        {value}
      </dd>
    </div>
  );
}

export function ReportHeaderMeta({
  issue,
}: {
  issue: Pick<ReportIssue, "kind" | "importance" | "createdAt" | "metadata">;
}) {
  const m = issue.metadata;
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
      {/* truncate-ok: the link has the title */}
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
  );
}

interface ReportMediaColumnProps {
  issue: ReportIssue;
  appEvents: AppEventsLoad | null;
  onZoom: (url: string) => void;
  /** Explicit credentials mode for `SessionReplay`: never defaults so guest
   *  share pages must always opt into `"omit"` and never leak session cookies. */
  replayCredentials: "include" | "omit";
  replayRef?: Ref<SessionReplayHandle>;
  onReplayMeta?: (meta: SessionReplayMeta) => void;
  onReplayTimeChange?: (ms: number) => void;
  replayMarkers?: readonly SessionReplayMarker[];
  children?: ReactNode;
}

export function ReportMediaColumn({
  issue,
  appEvents,
  onZoom,
  replayCredentials,
  replayRef,
  onReplayMeta,
  onReplayTimeChange,
  replayMarkers,
  children,
}: ReportMediaColumnProps) {
  const m = issue.metadata;
  const { showNoteFigure } = getReportNoteDisplay(issue.text);

  return (
    <div className="min-w-0 space-y-6">
      {issue.session?.url && (
        <Figure label="Session replay" aside={issue.audio ? "with voice" : undefined}>
          <ErrorBoundary resetKey={issue.session.url} fallback={renderReplayFallback}>
            <SessionReplay
              ref={replayRef}
              url={issue.session.url}
              audioUrl={issue.audio?.url}
              vw={m.viewport.width}
              vh={m.viewport.height}
              credentials={replayCredentials}
              onMeta={onReplayMeta}
              onTimeChange={onReplayTimeChange}
              markers={replayMarkers}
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
          <Shot
            label="Highlighted region"
            url={issue.crop.url}
            size={cropSize(issue.region, m.viewport)}
            onZoom={onZoom}
          />
        </Figure>
      )}
      {issue.screenshot?.url && (
        <Figure label={issue.session ? "Last frame" : "Full screenshot"}>
          <Shot
            label={issue.session ? "Last frame" : "Full screenshot"}
            url={issue.screenshot.url}
            size={m.viewport}
            onZoom={onZoom}
          />
        </Figure>
      )}
      {/* single-line notes up to 140 chars already read in full as the header title */}
      {showNoteFigure && (
        <Figure label="Note">
          {/* a pasted URL or stack trace has nowhere to break; break it anyway */}
          <p className="whitespace-pre-wrap rounded-xl bg-elevated p-4 text-sm leading-relaxed text-default wrap-anywhere">
            {issue.text}
          </p>
        </Figure>
      )}
      {appEvents && <AppSteps loaded={appEvents} crash={issue.crash} />}
      {/* with a session, the voice plays inside the replay instead */}
      {issue.audio && !issue.session && (
        <Figure label="Voice note">
          <audio controls src={issue.audio.url} className="w-full">
            <track kind="captions" />
          </audio>
        </Figure>
      )}
      {issue.attachments && issue.attachments.length > 0 && (
        <AttachmentsFigure attachments={issue.attachments} onZoom={onZoom} />
      )}
      {children}
    </div>
  );
}

const RASTER_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb >= 100 ? Math.round(kb) : Number(kb.toFixed(1))} KB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${mb >= 100 ? Math.round(mb) : Number(mb.toFixed(1))} MB`;
}

function attachmentBadge(filename: string, mime: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot > 0 && dot < filename.length - 1) {
    return filename.slice(dot + 1).toUpperCase();
  }
  const sub = mime.split("/")[1]?.split(";")[0]?.trim();
  return (sub || "FILE").toUpperCase();
}

function AttachmentsFigure({
  attachments,
  onZoom,
}: {
  attachments: readonly IssueAttachment[];
  onZoom: (url: string) => void;
}) {
  const count = attachments.length;
  return (
    <Figure label="Attachments" aside={`${count} ${count === 1 ? "file" : "files"}`}>
      <ul className="space-y-2 rounded-xl bg-elevated p-3">
        {attachments.map((att) => {
          const isImage = RASTER_IMAGE_MIMES.has(att.mime.toLowerCase());
          const badge = attachmentBadge(att.filename, att.mime);
          const sizeLabel = formatAttachmentSize(att.sizeBytes);
          return (
            <li key={att.id} className="flex items-center justify-between gap-3 rounded-lg bg-background px-3 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                {isImage && att.url ? (
                  <button
                    type="button"
                    onClick={() => onZoom(att.url as string)}
                    aria-label={`Preview ${att.filename}`}
                    className="group relative flex min-w-0 flex-1 items-center gap-3 rounded-md text-left focus-ring"
                  >
                    <img
                      src={att.url}
                      alt={att.filename}
                      className="h-10 w-10 shrink-0 rounded-md bg-elevated object-cover"
                    />
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-emphasis group-hover:underline" title={att.filename}>
                        {att.filename}
                      </span>
                      <span className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                        <span className="rounded-md bg-elevated px-1.5 py-0.5 text-xs text-default">{badge}</span>
                        <span>{sizeLabel}</span>
                      </span>
                    </div>
                  </button>
                ) : (
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-elevated text-muted">
                      <FileText className="h-4 w-4" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-emphasis" title={att.filename}>
                        {att.filename}
                      </span>
                      <span className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                        <span className="rounded-md bg-elevated px-1.5 py-0.5 text-xs text-default">{badge}</span>
                        <span>{sizeLabel}</span>
                      </span>
                    </div>
                  </div>
                )}
              </div>
              {att.url && (
                <a
                  href={att.url}
                  download={att.filename}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Download ${att.filename}`}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-elevated px-2.5 py-1.5 text-xs text-emphasis focus-ring hover:bg-interactive-hover"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden />
                  <span>Download</span>
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </Figure>
  );
}

export function ReportTranscript({ issue }: { issue: Pick<ReportIssue, "audio" | "video"> }) {
  // one transcript panel beside the media: a report has voice OR a recording
  const transcript = issue.audio?.transcriptStatus
    ? { label: "Voice transcript", text: issue.audio.transcript, status: issue.audio.transcriptStatus }
    : issue.video?.transcriptStatus
      ? { label: "Recording transcript", text: issue.video.transcript, status: issue.video.transcriptStatus }
      : null;

  if (!transcript) return null;

  return (
    <div className="mb-6">
      <div className="flex items-center justify-between px-1 pb-2">
        <Eyebrow as="h2">{transcript.label}</Eyebrow>
        {transcript.text && <CopyButton text={transcript.text} />}
      </div>
      {transcript.text ? (
        <ScrollRegion
          label={transcript.label}
          className="max-h-80 overflow-y-auto overscroll-contain rounded-xl bg-elevated p-4"
        >
          <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-default">{transcript.text}</p>
        </ScrollRegion>
      ) : (
        <p className="px-1 text-xs text-muted">
          {transcript.status === "pending" ? "Transcribing…" : "Transcription failed."}
        </p>
      )}
    </div>
  );
}

export function ReportEnvironment({
  issue,
  wrap = false,
}: {
  issue: Pick<ReportIssue, "imported" | "metadata">;
  /** Show each value in full under its label, not cut to one line. */
  wrap?: boolean;
}) {
  return (
    <>
      <Eyebrow as="h2" className="block px-1 pb-1">
        Environment
      </Eyebrow>
      <dl>
        {issue.imported && (
          <Meta
            wrap={wrap}
            label="Imported from"
            value={`${importSourceName(issue.imported.source)} · ${issue.imported.originalId}`}
          />
        )}
        {/* an imported report knows only what the tool it came from kept */}
        {environmentMeta(issue.metadata).map((row) => (
          <Meta key={row.label} wrap={wrap} label={row.label} value={row.value} />
        ))}
      </dl>
    </>
  );
}
