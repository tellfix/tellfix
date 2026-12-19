import { beforeEach } from "vitest";

import { resetStore } from "./harness.ts";

// Clean slate before every test: files share their worker's store.
beforeEach(async () => {
  await resetStore();
});
