import { copyFileSync, cpSync, rmSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;

// Snapshot the two native SDKs from the same revision as the wrapper.
// Keep the optional Timber adapter out of hosts that don't use Timber.
for (const [source, destination] of [
  ["../ios/Sources/Tellfix", "ios/Tellfix"],
  ["../android/tellfix-android/src/main", "android/src/main/sdk"],
]) {
  const target = join(here, destination);
  rmSync(target, { recursive: true, force: true });
  cpSync(join(here, source), target, { recursive: true, filter: (file) => !file.endsWith("TellfixTree.kt") });
}
copyFileSync(join(here, "../android/tellfix-android/consumer-rules.pro"), join(here, "android/consumer-rules.pro"));
