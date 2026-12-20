import { useCallback, useMemo, useState, type ReactNode } from "react";

import {
  LiveAnnouncerContext,
  type AnnouncePoliteness,
  type LiveAnnouncerContextValue,
} from "./live-announcer-context";

interface AnnouncementState {
  text: string;
  count: number;
}

const EMPTY_ANNOUNCEMENT: AnnouncementState = { text: "", count: 0 };

/** Formats an announcement so consecutive identical messages still change DOM text. */
function formatAnnouncement(state: AnnouncementState): string {
  if (!state.text) return "";
  return state.count % 2 === 0 ? state.text : `${state.text}\u00a0`;
}

/**
 * Mounts persistent empty polite and assertive live regions at application
 * startup so screen readers reliably announce transient messages without
 * moving keyboard focus.
 */
export function LiveAnnouncerProvider({ children }: { children: ReactNode }) {
  const [polite, setPolite] = useState<AnnouncementState>(EMPTY_ANNOUNCEMENT);
  const [assertive, setAssertive] = useState<AnnouncementState>(EMPTY_ANNOUNCEMENT);

  const announce = useCallback((message: string, politeness: AnnouncePoliteness = "polite") => {
    const trimmed = message.trim();
    if (!trimmed) return;
    if (politeness === "assertive") {
      setAssertive((prev) => ({ text: trimmed, count: prev.count + 1 }));
    } else {
      setPolite((prev) => ({ text: trimmed, count: prev.count + 1 }));
    }
  }, []);

  const value = useMemo<LiveAnnouncerContextValue>(() => ({ announce }), [announce]);

  return (
    <LiveAnnouncerContext.Provider value={value}>
      {children}
      <div role="status" aria-live="polite" aria-atomic="true" data-live-announcer="polite" className="sr-only">
        {formatAnnouncement(polite)}
      </div>
      <div role="alert" aria-live="assertive" aria-atomic="true" data-live-announcer="assertive" className="sr-only">
        {formatAnnouncement(assertive)}
      </div>
    </LiveAnnouncerContext.Provider>
  );
}
