import { useCallback, useMemo, useRef, useState } from "react";
import type { CapturedMetadata } from "@tellfix/shared";
import type { SessionReplayHandle, SessionReplayMarker, SessionReplayMeta } from "@tellfix/replay";
import { requestAddress, requestFailed } from "@tellfix/cli/src/timeline.ts";

import { trailCursor, trailTimes } from "./trail";

/** Synchronizes `SessionReplay` metadata, failure markers, quantized playback
 *  cursor, and click-to-seek navigation with `IssueTrail` for a single report. */
export function useReplayTrailSync(reportKey: string | undefined, metadata: CapturedMetadata | undefined) {
  const replayRef = useRef<SessionReplayHandle>(null);
  const [replayState, setReplayState] = useState<{
    reportKey: string | undefined;
    meta: SessionReplayMeta | null;
    time: number;
  }>({ reportKey, meta: null, time: 0 });
  const replayMeta = replayState.reportKey === reportKey ? replayState.meta : null;
  const replayTime = replayState.reportKey === reportKey ? replayState.time : 0;

  // Playback reports its clock every frame; the trail only needs to hear when
  // the clock passes one of its entries, so only that is kept in state.
  const replayTrailTimes = useMemo(() => (metadata ? trailTimes(metadata) : []), [metadata]);
  const handleReplayMeta = useCallback(
    (meta: SessionReplayMeta) => {
      setReplayState((prev) => ({
        reportKey,
        meta,
        time: trailCursor(replayTrailTimes, meta.startTime, prev.reportKey === reportKey ? prev.time : 0),
      }));
    },
    [reportKey, replayTrailTimes],
  );
  const handleReplayTime = useCallback(
    (time: number) => {
      setReplayState((prev) => {
        const meta = prev.reportKey === reportKey ? prev.meta : null;
        const next = meta ? trailCursor(replayTrailTimes, meta.startTime, time) : time;
        if (prev.reportKey === reportKey && prev.time === next) return prev;
        return { reportKey, meta, time: next };
      });
    },
    [reportKey, replayTrailTimes],
  );

  // None at all when nothing failed; an empty list until the recording says
  // when it began, so the player keeps their row from the start.
  const replayMarkers = useMemo<SessionReplayMarker[] | undefined>(() => {
    if (!metadata) return undefined;
    const failures = [
      ...(metadata.requests ?? []).filter(requestFailed).map((req) => ({
        at: req.at,
        label: `${req.method} ${requestAddress(req.url, metadata.url)} (${req.status ?? `failed: ${req.failed}`})`,
      })),
      ...(metadata.console ?? [])
        .filter((entry) => entry.level === "error")
        .map((entry) => ({ at: entry.at, label: entry.text.slice(0, 120) })),
    ];
    if (failures.length === 0) return undefined;
    if (!replayMeta) return [];
    return failures.map(({ at, label }) => ({
      at: Math.max(0, Math.min(at - replayMeta.startTime, replayMeta.totalTime)),
      label,
      tone: "error",
    }));
  }, [metadata, replayMeta]);

  const seekReplayTo = useCallback(
    (atEpochMs: number) => {
      if (!replayMeta) return;
      replayRef.current?.seek(Math.max(0, atEpochMs - replayMeta.startTime));
    },
    [replayMeta],
  );

  return {
    replayRef,
    replayMeta,
    replayTime,
    replayMarkers,
    handleReplayMeta,
    handleReplayTime,
    seekReplayTo,
  };
}
