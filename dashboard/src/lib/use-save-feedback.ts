import { useCallback, useState } from "react";

import { isAuthRedirect } from "./api";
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

/**
 * Shared inline save feedback state built on `useFlash`: tracks in-flight
 * pending state, auto-clearing confirmation text, and scoped error text.
 */
export function useSaveFeedback(ms = DEFAULT_SAVED_MS): SaveFeedback {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [flashing, triggerFlash] = useFlash(ms);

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
    [triggerFlash],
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
