// Preloaded by every `bun test` run in the workspace (see each package's
// "test" script). Files run with --isolate=modules: each gets its modules
// afresh but shares the worker's global object, so whatever a file leaves on
// that global is put back here once the file is done. A file that leans on
// another's leftovers then fails, and --randomize makes sure it eventually does.
import { afterAll, vi } from "vitest";

afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  if (typeof document !== "undefined") {
    document.head.replaceChildren();
    document.body.replaceChildren();
  }
  if (typeof localStorage !== "undefined") localStorage.clear();
  if (typeof sessionStorage !== "undefined") sessionStorage.clear();
});
