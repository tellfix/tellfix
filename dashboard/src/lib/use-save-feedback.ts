import { useCallback, useState } from "react";

import { isAuthRedirect } from "./api";
import { useLiveAnnouncer } from "../components/ui/live-announcer-context";
import { useFlash } from "./flash";

const DEFAULT_SAVED_MS = 2500;

export interface SaveFeedback {
  pending: boolean;
  saved: string | null;
  error: string | null;
  run: <T>(task: () => Promise<T>, savedMessage?: string) => Promise<T | undefined>;
  fail: (message: string) => void;
  clear: () => void;
}

/** A Save button's words: they say it is saving, then for a moment that it did. */
export function saveLabel(feedback: SaveFeedback, idle = "Save"): string {
  return feedback.pending ? "Saving…" : (feedback.saved ?? idle);
}

/**
 * One form's save: whether it is in flight, a confirmation that clears itself,
 * and its error. The confirmation is announced from here, so show `saved` as
 * plain text, not in a live region of its own.
 *
 * While `pending`, refuse input with `readOnly` or `aria-disabled`: a browser
 * drops focus from a control that becomes `disabled`.
 */
export function useSaveFeedback(ms = DEFAULT_SAVED_MS): SaveFeedback {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [flashing, triggerFlash] = useFlash(ms);
  const { announce } = useLiveAnnouncer();

  const clear = useCallback(() => {
    setError(null);
    setSavedMessage(null);
  }, []);

  const fail = useCallback((message: string) => {
    setSavedMessage(null);
    setError(message);
  }, []);

  const run = useCallback(
    async <T>(task: () => Promise<T>, savedMessageText = "Saved"): Promise<T | undefined> => {
      setPending(true);
      setError(null);
      setSavedMessage(null);
      try {
        const result = await task();
        setSavedMessage(savedMessageText);
        triggerFlash();
        announce(savedMessageText);
        return result;
      } catch (err) {
        if (!isAuthRedirect(err)) {
          setError(err instanceof Error ? err.message : String(err));
        }
        return undefined;
      } finally {
        setPending(false);
      }
    },
    [announce, triggerFlash],
  );

  return {
    pending,
    saved: flashing ? savedMessage : null,
    error,
    run,
    fail,
    clear,
  };
}
