import { beforeEach, vi } from "vitest";

import { resetStore } from "./harness.ts";
import { usageEvents } from "./usage-events.ts";

// Every report a subscriber sends goes to Dodo's meter in the background
// (lib/billing.ts recordBillableReport). Recorded here instead, so no test
// calls Dodo, and tests that stub fetch never see the call.
vi.mock("../src/lib/dodo.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/dodo.ts")>();
  const { usageEvents: events } = await import("./usage-events.ts");
  return {
    ...real,
    ingestUsageEvent: async (_dodo: unknown, event: (typeof events)[number]) => {
      events.push(event);
    },
  };
});

// Work a request left running after its response (usage metering,
// transcription, delivery). The next test's reset truncates the tables it
// reads, so it settles first: otherwise the two can deadlock in Postgres.
const background = new Set<Promise<unknown>>();
vi.mock("../src/runtime/background.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/runtime/background.ts")>();
  return {
    ...real,
    runInBackground: (c: Parameters<typeof real.runInBackground>[0], task: Promise<unknown>) => {
      const tracked: Promise<unknown> = task
        .then(
          () => undefined,
          () => undefined,
        )
        .finally(() => background.delete(tracked));
      background.add(tracked);
      real.runInBackground(c, task);
    },
  };
});

// Clean slate before every test: files share their worker's store.
beforeEach(async () => {
  // Bounded, so a task stuck on a stubbed network call can't hang the suite.
  await Promise.race([Promise.allSettled(background), new Promise((done) => setTimeout(done, 2000))]);
  background.clear();
  usageEvents.length = 0;
  await resetStore();
});
