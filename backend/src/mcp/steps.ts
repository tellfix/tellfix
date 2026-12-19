import type { CapturedMetadata } from "@tellfix/shared";
import { sessionEvents, sessionStart, sessionSteps, sessionText, type Step } from "@tellfix/cli/src/steps.ts";
import { withTrail } from "@tellfix/cli/src/timeline.ts";

export { clock, type Step } from "@tellfix/cli/src/steps.ts";
export {
  failedRequests,
  hasTrail,
  requestsSummary,
  shownTimeline,
  timelineLines,
  trailTimeline,
  untrailedErrors,
} from "@tellfix/cli/src/timeline.ts";

// A remote MCP client (Claude.ai, ChatGPT) can't open a gzipped rrweb log, so
// the server reads the replay into the steps the user took, with the same
// module `tellfix issue view` uses.

/** The most a session log may unpack to here. A Worker has 128 MB, and the
 *  parsed log takes a few times its text; the widget's 60-second cap keeps
 *  real logs well under this. The CLI reads larger ones on the user's machine. */
const MAX_SESSION_BYTES = 16 * 1024 * 1024;

/** The steps a session log holds, with the report's requests and console
 *  messages merged in on the replay's clock, or null when it can't be read
 *  here (too large, not a session log, or the file is gone). Never throws: a
 *  report without its steps is still worth reading. */
export async function replaySteps(read: () => Promise<Uint8Array>, metadata: CapturedMetadata): Promise<Step[] | null> {
  try {
    const events = sessionEvents(await sessionText(await read(), MAX_SESSION_BYTES));
    const steps = sessionSteps(events);
    return steps.length > 0 ? withTrail(steps, metadata, sessionStart(events)) : steps;
  } catch {
    return null;
  }
}
