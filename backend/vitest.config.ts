import { defineConfig } from "vitest/config";

import { TEST_STORE, testEnv } from "./test/env.ts";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // Injected into process.env in the worker BEFORE app/env.ts/db import.
    env: testEnv,
    // Files run side by side, each worker on its own copy of the migrated
    // test DB (test/worker-db.ts), in a random order so a file that leans on
    // another's leftovers fails. Modules are isolated per file, not processes.
    // A local Convex deployment is one store for every worker, so it runs
    // files one at a time.
    pool: "threads",
    fileParallelism: TEST_STORE !== "convex",
    sequence: { shuffle: true },
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/worker-db.ts", "./test/setup.ts"],
  },
});
