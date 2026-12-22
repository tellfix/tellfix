import { it } from "vitest";
import { checkMobileUpload } from "./mobile-upload.ts";

it.runIf(process.env.TELLFIX_TEST_IOS === "1")(
  "reads a Swift upload and its crop back through the API",
  () => checkMobileUpload("ios", "swift", ["test", "--filter", "localIngest"]),
  120000,
);
