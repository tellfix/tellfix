import { appEvents, appSteps, type Step, type StepCrash } from "@tellfix/cli/src/steps.ts";

// A native app's steps (its `events.json`), read into the steps `tellfix
// issue view` lists, for the readers on the server: tickets, webhooks and
// the MCP server.

/** The most an event log may be read from here: ingest caps the part at
 *  1 MB, so anything bigger is not one it stored. */
const MAX_EVENTS_BYTES = 2 * 1024 * 1024;

/** The steps in an app's event log, with the crash placed among them, or
 *  null when the file can't be read here. Never throws: a report without
 *  its steps is still worth sending. */
export async function eventSteps(read: () => Promise<Uint8Array>, crash?: StepCrash | null): Promise<Step[] | null> {
  try {
    const bytes = await read();
    if (bytes.byteLength > MAX_EVENTS_BYTES) return null;
    return appSteps(appEvents(new TextDecoder().decode(bytes)), crash ?? undefined);
  } catch {
    return null;
  }
}
