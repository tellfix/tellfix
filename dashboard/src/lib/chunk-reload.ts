/** A page's code that couldn't be fetched: after a deploy the old build's
 *  chunks are gone, so the open tab asks for files that now 404, or that the
 *  app's own page answers for (Safari then complains of its type). Vite words
 *  it per browser, and per JS or CSS. */
const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|Importing a module script failed|is not a valid JavaScript MIME type|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return CHUNK_ERROR.test(`${error.name} ${error.message}`);
}

const KEY = "tellfix:chunk-reload";
/** A second failure this soon after reloading for one is not a stale tab:
 *  reloading again would only loop, so the error screen stays up instead. */
const AGAIN_AFTER_MS = 60_000;

/** Whether to reload the page by itself for a chunk that failed: once, and
 *  only online, where a reload fetches the new build. Offline it would trade
 *  the page for the browser's own error page. */
export function shouldReloadForChunk(
  storage: Pick<Storage, "getItem"> = sessionStorage,
  now = Date.now(),
  online = navigator.onLine,
): boolean {
  if (!online) return false;
  let last: number;
  try {
    last = Number(storage.getItem(KEY));
  } catch {
    // storage blocked: no way to know this isn't the second time
    return false;
  }
  return !(last > 0 && now - last < AGAIN_AFTER_MS);
}

export function noteChunkReload(storage: Pick<Storage, "setItem"> = sessionStorage, now = Date.now()) {
  try {
    storage.setItem(KEY, String(now));
  } catch {
    // shouldReloadForChunk said no to blocked storage already
  }
}
