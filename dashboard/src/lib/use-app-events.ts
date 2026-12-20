import { useEffect, useRef, useState } from "react";
import type { StoredFile } from "@tellfix/shared";
import { appEvents } from "@tellfix/cli/src/steps.ts";

import { fileText } from "./api";

export type AppEventsLoad = { state: "loading" } | { state: "failed" } | { state: "ready"; events: unknown[] };

/** An app's events (`events.json`), fetched from the report's file link.
 *  Fetched again only for another file: a poll that brings a fresh link to
 *  the same one changes nothing. Null when the report has none. */
export function useAppEvents(
  file: StoredFile | undefined,
  credentials: RequestCredentials = "include",
): AppEventsLoad | null {
  const key = file?.url ? file.key : undefined;
  const url = useRef(file?.url);
  // Before the fetch below, which runs after it: effects run in order.
  useEffect(() => {
    url.current = file?.url;
  });
  const [loaded, setLoaded] = useState<AppEventsLoad | null>(key ? { state: "loading" } : null);
  useEffect(() => {
    const link = url.current;
    if (!key || !link) {
      setLoaded(null);
      return;
    }
    const abort = new AbortController();
    setLoaded({ state: "loading" });
    fileText(link, abort.signal, credentials)
      .then((text) => setLoaded({ state: "ready", events: appEvents(text) }))
      .catch(() => {
        if (!abort.signal.aborted) setLoaded({ state: "failed" });
      });
    return () => abort.abort();
  }, [key, credentials]);
  return loaded;
}
