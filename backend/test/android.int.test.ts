import { it } from "vitest";
import { checkMobileUpload } from "./mobile-upload.ts";

it.runIf(process.env.TELLFIX_TEST_ANDROID === "1")(
  "reads a Kotlin upload and its crop back through the API",
  () =>
    checkMobileUpload("android", "./gradlew", [
      ":tellfix-android:testDebugUnitTest",
      "--tests",
      "app.tellfix.ContractTest.localIngest",
      "--console=plain",
    ]),
  120000,
);
