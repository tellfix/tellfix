import { cpSync, rmSync } from "node:fs";

// Snapshot the two native SDKs from the same revision as the wrapper.
// Keep the optional Timber adapter out of hosts that don't use Timber.
for (const [source, destination] of [
  ["../ios/Sources/Tellfix", "ios/Tellfix"],
  ["../android/tellfix-android/src/main", "android/src/main/sdk"],
]) {
  rmSync(destination, { recursive: true, force: true });
  cpSync(source, destination, { recursive: true, filter: (file) => !file.endsWith("TellfixTree.kt") });
}
