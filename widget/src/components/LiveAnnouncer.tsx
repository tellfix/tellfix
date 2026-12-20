import { useCallback, useMemo, useState, type CSSProperties, type ReactNode } from "react";

import {
  LiveAnnouncerContext,
  type AnnouncePoliteness,
  type LiveAnnouncerContextValue,
} from "../lib/live-announcer-context.ts";

interface AnnouncementState {
  text: string;
  count: number;
  id?: symbol;
}

const EMPTY_ANNOUNCEMENT: AnnouncementState = { text: "", count: 0 };

/** Inline visually-hidden styles so the live regions stay hidden even before the
 *  full Tailwind stylesheet chunk loads into the Shadow DOM root. */
const SR_ONLY_STYLE: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
};

function formatAnnouncement(state: AnnouncementState): string {
  if (!state.text) return "";
  return state.count % 2 === 0 ? state.text : `${state.text}\u00a0`;
}

/**
 * Persistent empty live regions mounted inside the widget Shadow DOM root.
 * Keeping the containers mounted before text arrives avoids Safari VoiceOver
 * and Shadow DOM timing failures when announcing capture, voice, and recording
 * state changes.
 */
export function LiveAnnouncerProvider({ children }: { children: ReactNode }) {
  const [polite, setPolite] = useState<AnnouncementState>(EMPTY_ANNOUNCEMENT);
  const [assertive, setAssertive] = useState<AnnouncementState>(EMPTY_ANNOUNCEMENT);

  const announce = useCallback((message: string, politeness: AnnouncePoliteness = "polite") => {
    const trimmed = message.trim();
    if (!trimmed) return;
    const setMessage = politeness === "assertive" ? setAssertive : setPolite;
    const id = Symbol("announcement");
    setMessage((prev) => ({ id, text: trimmed, count: prev.count + 1 }));
    // Unmounting an older source must leave any newer announcement intact.
    return () => setMessage((prev) => (prev.id === id ? EMPTY_ANNOUNCEMENT : prev));
  }, []);

  const value = useMemo<LiveAnnouncerContextValue>(() => ({ announce, hasProvider: true }), [announce]);

  return (
    <LiveAnnouncerContext.Provider value={value}>
      {children}
      <div aria-live="polite" aria-atomic="true" data-tellfix-live="polite" className="sr-only" style={SR_ONLY_STYLE}>
        {formatAnnouncement(polite)}
      </div>
      <div
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        data-tellfix-live="assertive"
        className="sr-only"
        style={SR_ONLY_STYLE}
      >
        {formatAnnouncement(assertive)}
      </div>
    </LiveAnnouncerContext.Provider>
  );
}
