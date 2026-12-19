import { useState } from "react";

import { isAuthRedirect } from "./api";

/** Which async action is running inside a destination card, so only its own button says so. */
export type DestinationAction = "save" | "stop" | "disconnect" | "test" | "reveal" | "roll" | "resume";

/** Wraps destination mutations with pending/error state, an optional shared pending action, and auth-redirect guards. */
export function useDestinationAction(shared?: {
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
}) {
  const [localPending, setLocalPending] = useState<DestinationAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = shared ? shared.pending : localPending;
  const setPending = shared ? shared.setPending : setLocalPending;

  async function run(kind: DestinationAction, action: () => Promise<unknown>) {
    setPending(kind);
    setError(null);
    let redirected = false;
    try {
      await action();
    } catch (e) {
      if (isAuthRedirect(e)) {
        redirected = true;
        return;
      }
      setError((e as Error).message);
    } finally {
      if (!redirected) setPending(null);
    }
  }

  return { busy: pending !== null, pending, setPending, error, run };
}
