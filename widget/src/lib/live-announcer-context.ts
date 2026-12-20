import { createContext, useContext } from "react";

export type AnnouncePoliteness = "polite" | "assertive";

export interface LiveAnnouncerContextValue {
  announce: (message: string, politeness?: AnnouncePoliteness) => (() => void) | undefined;
  hasProvider: boolean;
}

const NOOP_ANNOUNCER: LiveAnnouncerContextValue = {
  announce: () => undefined,
  hasProvider: false,
};

export const LiveAnnouncerContext = createContext<LiveAnnouncerContextValue>(NOOP_ANNOUNCER);

export function useLiveAnnouncer(): LiveAnnouncerContextValue {
  return useContext(LiveAnnouncerContext);
}
