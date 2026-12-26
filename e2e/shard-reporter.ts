import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

import { filesNotRun, shardFiles } from "./shards.ts";

/** Fails the run when a file this shard was given ran no test, so a green
 *  shard means its files ran, not only that nothing in them failed. */
export default class ShardReporter implements Reporter {
  private readonly ran = new Set<string>();

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status !== "skipped") this.ran.add(test.location.file);
  }

  onEnd(): Promise<{ status: "failed" } | undefined> {
    const files = shardFiles(process.env.E2E_SHARD);
    const missed = filesNotRun(files, this.ran);
    console.log(`Shard ${process.env.E2E_SHARD}: ran ${files.length - missed.length} of ${files.length} files`);
    if (missed.length === 0) return Promise.resolve(undefined);
    console.error(`No test ran in: ${missed.join(", ")}`);
    return Promise.resolve({ status: "failed" });
  }
}
