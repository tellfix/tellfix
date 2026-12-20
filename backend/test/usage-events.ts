import type { ReportUsage } from "../src/deps.ts";

/** The usage events the app sent to Dodo's meter during the current test:
 *  test/setup.ts swaps Dodo's events API for this recorder, so no test can
 *  reach Dodo, and reset before each test. */
export const usageEvents: Parameters<ReportUsage>[1][] = [];
