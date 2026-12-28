import { useEffect, useMemo, useRef, useState } from "react";
import type { CapturedMetadata, Issue } from "@tellfix/shared";
import { agoText, crashFields, crashHeadline, crashKindLabel, stackNote } from "@tellfix/cli/src/crash.ts";
import { appSteps, crashStepText } from "@tellfix/cli/src/steps.ts";
import { signedClock } from "@tellfix/cli/src/timeline.ts";

import { screenAt, tapMarks, tapsIn } from "../lib/app-events";
import type { AppEventsLoad } from "../lib/use-app-events";
import { CopyButton } from "./CopyButton";
import { Eyebrow } from "./Eyebrow";
import { ScrollRegion } from "./ScrollRegion";

// What a native app sends besides its screenshot: the steps the user took
// (events.json), and after a crash, what the system recorded about it.

type Loaded = AppEventsLoad;

/** The steps an app recorded before the report, oldest first. */
export function AppSteps({ loaded, crash }: { loaded: Loaded; crash: Issue["crash"] }) {
  const steps = useMemo(() => (loaded.state === "ready" ? appSteps(loaded.events, crash) : []), [loaded, crash]);
  const crashed = crash ? crashStepText(crash.kind) : undefined;
  const text = steps.map((step) => `${signedClock(step.at)}  ${step.text}`).join("\n");
  return (
    <figure>
      <div className="flex items-baseline justify-between px-1 pb-2">
        <Eyebrow as="h2">Steps{steps.length > 0 && ` · ${steps.length}`}</Eyebrow>
        {steps.length > 0 && <CopyButton text={text} />}
      </div>
      {loaded.state === "loading" && <p className="px-1 text-xs text-muted">Loading the steps…</p>}
      {loaded.state === "failed" && <p className="px-1 text-xs text-muted">The steps couldn't be loaded.</p>}
      {loaded.state === "ready" && steps.length === 0 && (
        <p className="px-1 text-xs text-muted">The app recorded no steps.</p>
      )}
      {steps.length > 0 && (
        <ScrollRegion
          label="App steps"
          className="max-h-96 overflow-y-auto overscroll-contain rounded-xl bg-elevated p-4"
        >
          <ol className="space-y-1.5">
            {steps.map((step, i) => (
              <li key={i} className="flex gap-3 text-xs leading-relaxed">
                <span className="w-10 shrink-0 text-right tabular-nums text-muted">{signedClock(step.at)}</span>
                <span className={`min-w-0 wrap-anywhere ${crashed === step.text ? "text-error" : "text-default"}`}>
                  {step.text}
                </span>
              </li>
            ))}
          </ol>
        </ScrollRegion>
      )}
      <p className="px-1 pt-2 text-xs text-muted">Typed text is never recorded, only which field.</p>
    </figure>
  );
}

/** The app's last exit, as the system recorded it. */
export function CrashBlock({ crash }: { crash: NonNullable<Issue["crash"]> }) {
  const kind = crashKindLabel(crash.kind).split(" ")[0] ?? "Crash";
  // Kind and When are in the heading; the headline already says the
  // exception, or the reason when there is none.
  const shown = new Set(["Kind", "When", crash.exception ? "Exception" : "Reason"]);
  const rows = crashFields(crash).filter(
    (row): row is readonly [string, string] => Boolean(row[1]) && !shown.has(row[0]),
  );
  return (
    <figure>
      <div className="flex items-baseline justify-between px-1 pb-2">
        <Eyebrow as="h2" className="text-error">
          {kind}
        </Eyebrow>
        <span className="text-xs text-muted">{agoText(crash.at)} before the report</span>
      </div>
      <div className="space-y-3 rounded-xl bg-error p-4">
        <p className="text-sm text-error wrap-anywhere">{crashHeadline(crash)}</p>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted">{label}</dt>
              <dd className="wrap-anywhere text-default">{value}</dd>
            </div>
          ))}
        </dl>
        {crash.stackHead && (
          <div>
            <div className="flex items-baseline justify-between pb-1">
              <span className="text-xs text-muted">Stack · {stackNote(crash)}</span>
              <CopyButton text={crash.stackHead} />
            </div>
            <ScrollRegion
              as="pre"
              label="Crash stack trace"
              className="max-h-80 overflow-auto overscroll-contain rounded-lg bg-elevated p-3 text-xs leading-relaxed text-default"
            >
              {crash.stackHead}
            </ScrollRegion>
          </div>
        )}
        {crash.url && (
          <a href={crash.url} target="_blank" rel="noreferrer" className="text-xs text-emphasis underline">
            The whole crash (JSON)
          </a>
        )}
      </div>
    </figure>
  );
}

const EMPTY_EVENTS: readonly unknown[] = [];

/** An app's screen recording, with each tap marked where and when it was. */
export function VideoWithTaps({
  url,
  events = EMPTY_EVENTS,
  viewport,
}: {
  url: string;
  events?: readonly unknown[];
  viewport: CapturedMetadata["viewport"];
}) {
  const video = useRef<HTMLVideoElement>(null);
  const taps = useMemo(() => tapsIn(events), [events]);
  const [clock, setClock] = useState({ time: 0, duration: Number.NaN });
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const failed = failedUrl === url;
  const hasEvents = events.length > 0;
  const hold =
    !failed &&
    Number.isFinite(viewport.width) &&
    Number.isFinite(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0
      ? viewport
      : undefined;

  useEffect(() => {
    const el = video.current;
    if (!el || !hasEvents) return;
    let frame = 0;
    const tick = () => {
      setClock({ time: el.currentTime, duration: el.duration });
      if (!el.paused && !el.ended) frame = requestAnimationFrame(tick);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(tick);
    };
    tick();
    el.addEventListener("play", start);
    el.addEventListener("seeked", start);
    el.addEventListener("loadedmetadata", start);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("play", start);
      el.removeEventListener("seeked", start);
      el.removeEventListener("loadedmetadata", start);
    };
  }, [url, hasEvents]);

  const screen = screenAt(events, clock.duration, clock.time);
  const marks = tapMarks(taps, clock.duration, clock.time, viewport);
  return (
    <div className="relative">
      <video
        ref={video}
        controls
        src={url}
        width={hold?.width}
        height={hold?.height}
        onError={() => setFailedUrl(url)}
        className="block h-auto w-full rounded-xl bg-elevated"
      />
      {screen && (
        // truncate-ok: it lies over the video and lets the pointer through, so a title would never show
        <span className="pointer-events-none absolute top-2 left-2 max-w-[90%] truncate rounded bg-elevated px-2 py-1 text-sm text-emphasis shadow">
          {screen}
        </span>
      )}
      {marks.map((mark) => (
        <span
          key={mark.key}
          aria-hidden
          className="pointer-events-none absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-background/40 shadow"
          style={{ left: `${mark.left * 100}%`, top: `${mark.top * 100}%` }}
        />
      ))}
    </div>
  );
}
